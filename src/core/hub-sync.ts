import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  HubInstallPreview,
  HubState,
  HubSyncRecord,
  SkillRecord,
  SyncTargetTool,
} from './types.js';
import { auditRawContent, detectSkillPermissions } from './auditor.js';
import { sha256Text } from './diff.js';
import {
  copyDirRecursiveSafe,
  expandHome,
  isPathInside,
  resolveGeminiHome,
  safeAtomicWrite,
  safeReadJsonWithBackup,
} from './fs-safe.js';
import { estimateTokens, parseSkillFile } from './parser.js';
import { buildAdaptedSkillMarkdown, sanitizeSkillName } from './adapter.js';

export function resolveSyncTargetDir(
  tool: SyncTargetTool,
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  switch (tool) {
    case 'claude': {
      const base = env['CLAUDE_CONFIG_DIR']
        ? path.resolve(expandHome(env['CLAUDE_CONFIG_DIR'], homeDir))
        : path.join(homeDir, '.claude');
      return path.join(base, 'skills');
    }
    case 'codex': {
      const base = env['CODEX_HOME']
        ? path.resolve(expandHome(env['CODEX_HOME'], homeDir))
        : path.join(homeDir, '.codex');
      return path.join(base, 'skills');
    }
    case 'cursor':
      return path.join(homeDir, '.cursor', 'skills');
    case 'windsurf':
      return path.join(homeDir, '.codeium', 'windsurf', 'skills');
    case 'opencode': {
      const xdg = env['XDG_CONFIG_HOME']
        ? path.resolve(expandHome(env['XDG_CONFIG_HOME'], homeDir))
        : path.join(homeDir, '.config');
      return path.join(xdg, 'opencode', 'skills');
    }
    case 'gemini-cli':
      return path.join(resolveGeminiHome(homeDir, env), 'skills');
  }
}

const MAX_REMOTE_BYTES = 256 * 1024;

/**
 * Converts GitHub blob/tree URLs or `owner/repo/path` shorthand into a raw HTTPS URL.
 * Rejects non-HTTPS or localhost/private-IP URLs to prevent SSRF.
 */
export function resolveRawSkillUrl(input: string): { rawUrl: string; suggestedName: string } {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Empty URL');

  let urlStr = trimmed;
  // Shorthand: owner/repo/path/to/skill
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/.+/.test(trimmed) && !trimmed.includes('://')) {
    const parts = trimmed.split('/');
    const owner = parts[0]!;
    const repo = parts[1]!;
    const rest = parts.slice(2).join('/');
    const filePath = rest.endsWith('.md') ? rest : `${rest.replace(/\/+$/, '')}/SKILL.md`;
    urlStr = `https://raw.githubusercontent.com/${owner}/${repo}/main/${filePath}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error('Invalid URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS URLs are allowed');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('Private/local network URLs are blocked');
  }

  // Convert github.com/owner/repo/blob/<branch>/<path> or /tree/<branch>/<dir>
  if (host === 'github.com') {
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length >= 5 && (segs[2] === 'blob' || segs[2] === 'tree')) {
      const owner = segs[0]!;
      const repo = segs[1]!;
      const branch = segs[3]!;
      const rest = segs.slice(4).join('/');
      const filePath = segs[2] === 'tree' && !rest.endsWith('.md') ? `${rest}/SKILL.md` : rest;
      urlStr = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
      parsed = new URL(urlStr);
    } else if (segs.length === 2) {
      urlStr = `https://raw.githubusercontent.com/${segs[0]}/${segs[1]}/main/SKILL.md`;
      parsed = new URL(urlStr);
    }
  }

  const pathSegs = parsed.pathname.split('/').filter(Boolean);
  const last = pathSegs[pathSegs.length - 1] ?? 'remote-skill';
  const parent = pathSegs.length >= 2 ? pathSegs[pathSegs.length - 2]! : 'remote-skill';
  const rawName = last.toLowerCase() === 'skill.md' ? parent : last.replace(/\.md$/i, '');
  return { rawUrl: urlStr, suggestedName: sanitizeSkillName(rawName) };
}

export class SkillHubSync {
  private readonly homeDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly hubRoot: string;
  private readonly statePath: string;
  private readonly backupDir: string;

  constructor(homeDir = os.homedir(), env: NodeJS.ProcessEnv = process.env, vaultRoot?: string) {
    this.homeDir = homeDir;
    this.env = env;
    const base = vaultRoot ?? path.join(resolveGeminiHome(homeDir, env), 'skill-bridge-vault');
    this.hubRoot = path.join(base, 'hub');
    this.statePath = path.join(base, 'hub-state.json');
    this.backupDir = path.join(base, '.backups');
  }

  getHubRoot(): string {
    return this.hubRoot;
  }

  loadState(): HubState {
    const parsed = safeReadJsonWithBackup<Partial<HubState>>(this.statePath, {
      backupDir: this.backupDir,
      fallback: () => ({ version: 1, installedFromUrl: [], syncRecords: [] }),
      validate: (v): v is Partial<HubState> => Boolean(v && typeof v === 'object' && !Array.isArray(v)),
    });
    const rawInstalled = Array.isArray(parsed.installedFromUrl) ? parsed.installedFromUrl : [];
    const rawRecords = Array.isArray(parsed.syncRecords) ? parsed.syncRecords : [];

    // Auto-heal dangling records whose disk folders were manually removed by the user
    const aliveInstalled = rawInstalled.filter((x) => {
      try {
        return Boolean(x?.localDir && fs.existsSync(x.localDir));
      } catch {
        return false;
      }
    });
    const aliveRecords = rawRecords.filter((r) => {
      try {
        fs.lstatSync(r.targetPath);
        return true;
      } catch {
        return false;
      }
    });

    const state: HubState = {
      version: 1,
      installedFromUrl: aliveInstalled,
      syncRecords: aliveRecords,
    };
    if (
      (aliveInstalled.length !== rawInstalled.length || aliveRecords.length !== rawRecords.length) &&
      fs.existsSync(this.statePath)
    ) {
      this.saveState(state);
    }
    return state;
  }

  saveState(state: HubState): void {
    safeAtomicWrite(this.statePath, JSON.stringify(state, null, 2) + '\n', {
      backupDir: this.backupDir,
      maxBackups: 5,
    });
  }

  async previewRemoteSkill(urlInput: string): Promise<HubInstallPreview> {
    let { rawUrl, suggestedName } = resolveRawSkillUrl(urlInput);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let text = '';
    try {
      let currentUrl = rawUrl;
      let res: Response | null = null;
      // Follow at most 3 redirects manually, re-validating each hop against SSRF rules!
      for (let hop = 0; hop <= 3; hop++) {
        res = await fetch(currentUrl, {
          signal: controller.signal,
          redirect: 'manual',
          headers: { 'User-Agent': 'skill-bridge/2.2' },
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc || hop === 3) {
            throw new Error(`Too many or invalid redirects fetching ${rawUrl}`);
          }
          const resolvedHop = new URL(loc, currentUrl).toString();
          currentUrl = resolveRawSkillUrl(resolvedHop).rawUrl;
          continue;
        }
        break;
      }
      if (!res || !res.ok) {
        throw new Error(`HTTP ${res?.status ?? 0} fetching ${currentUrl}`);
      }
      rawUrl = currentUrl;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > MAX_REMOTE_BYTES) {
        throw new Error(`File exceeds 256 KiB limit (${Math.round(buf.byteLength / 1024)} KiB)`);
      }
      text = buf.toString('utf8');
      if (!text.trim()) {
        throw new Error('Remote file is empty');
      }
      if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(text)) {
        throw new Error('Remote URL returned an HTML webpage instead of a Markdown skill file');
      }
    } finally {
      clearTimeout(timer);
    }

    const contentHash = sha256Text(text);
    const issues = auditRawContent(`remote:${suggestedName}`, suggestedName, text);
    const blockedHighRisk = issues.some((i) => i.code === 'SECURITY_HIGH');
    const permissions = detectSkillPermissions(text, false);

    // Extract description from frontmatter or first paragraph
    const descMatch = /^description:\s*(.+)$/m.exec(text);
    const description = descMatch
      ? descMatch[1]!.replace(/^["']|["']$/g, '').trim()
      : text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#') && !l.startsWith('---'))?.trim().slice(0, 160) ?? '';

    return {
      sourceUrl: rawUrl,
      suggestedName,
      description,
      content: text,
      contentHash,
      estimatedTokens: estimateTokens(`${suggestedName}: ${description}`),
      permissions,
      issues,
      blockedHighRisk,
    };
  }

  installPreviewedSkill(
    preview: HubInstallPreview,
    customName?: string,
    allowHighRisk = false,
  ): { localDir: string; skillFile: string; name: string } {
    if (preview.blockedHighRisk && !allowHighRisk) {
      throw new Error('Blocked by SECURITY_HIGH audit');
    }
    const name = sanitizeSkillName(customName || preview.suggestedName);
    const localDir = path.join(this.hubRoot, name);
    if (!isPathInside(localDir, this.hubRoot)) {
      throw new Error('Invalid skill name');
    }
    fs.mkdirSync(localDir, { recursive: true });

    let contentToWrite = preview.content;
    if (!contentToWrite.trimStart().startsWith('---')) {
      const desc = preview.description || name;
      contentToWrite = `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n${contentToWrite}`;
    }

    const skillFile = path.join(localDir, 'SKILL.md');
    safeAtomicWrite(skillFile, contentToWrite);

    const state = this.loadState();
    state.installedFromUrl = state.installedFromUrl.filter((x) => x.name !== name);
    state.installedFromUrl.unshift({
      name,
      sourceUrl: preview.sourceUrl,
      localDir,
      contentHash: preview.contentHash,
      installedAt: new Date().toISOString(),
    });
    this.saveState(state);

    return { localDir, skillFile, name };
  }

  /**
   * Syncs a skill to one or more external AI tool directories via symlink (default) or copy.
   * Refuses to overwrite an existing non-bridge directory unless it was synced by Skill Bridge.
   */
  syncSkillToTools(
    skill: SkillRecord,
    targets: SyncTargetTool[],
    mode: 'symlink' | 'copy' = 'symlink',
  ): { synced: HubSyncRecord[]; skipped: Array<{ tool: SyncTargetTool; reason: string }> } {
    const state = this.loadState();
    const synced: HubSyncRecord[] = [];
    const skipped: Array<{ tool: SyncTargetTool; reason: string }> = [];
    const safeName = sanitizeSkillName(skill.name);

    // Ensure source directory has a standard SKILL.md if adapting non-skill-md format
    let sourceDir = skill.dirPath;
    if (skill.format !== 'skill-md') {
      const adaptedDir = path.join(this.hubRoot, '.adapted-sync', safeName);
      fs.mkdirSync(adaptedDir, { recursive: true });
      const { markdown } = buildAdaptedSkillMarkdown(skill, safeName);
      safeAtomicWrite(path.join(adaptedDir, 'SKILL.md'), markdown);
      sourceDir = adaptedDir;
    } else {
      // Touch parse to ensure readable
      parseSkillFile(skill.canonicalPath, skill.format);
    }

    for (const tool of targets) {
      const targetRoot = resolveSyncTargetDir(tool, this.homeDir, this.env);
      const targetPath = path.join(targetRoot, safeName);
      if (!isPathInside(targetPath, targetRoot)) {
        skipped.push({ tool, reason: 'Invalid target path' });
        continue;
      }

      try {
        fs.mkdirSync(targetRoot, { recursive: true });
        let exists = false;
        try {
          fs.lstatSync(targetPath);
          exists = true;
        } catch {
          exists = false;
        }

        const prevRecord = state.syncRecords.find(
          (r) => r.targetTool === tool && r.targetPath === targetPath,
        );
        if (exists && !prevRecord) {
          skipped.push({ tool, reason: 'Already exists (non-bridge)' });
          continue;
        }
        if (exists && prevRecord) {
          fs.rmSync(targetPath, { recursive: true, force: true });
        }

        let actualMode: 'symlink' | 'copy' = mode;
        if (mode === 'symlink') {
          try {
            const linkType = process.platform === 'win32' ? 'junction' : 'dir';
            fs.symlinkSync(sourceDir, targetPath, linkType);
          } catch {
            // Windows cross-drive / restricted symlink fallback -> copy
            copyDirRecursiveSafe(sourceDir, targetPath);
            actualMode = 'copy';
          }
        } else {
          copyDirRecursiveSafe(sourceDir, targetPath);
        }

        const record: HubSyncRecord = {
          id: `${tool}:${safeName}`,
          skillId: skill.canonicalId,
          skillName: skill.name,
          sourceDir,
          targetTool: tool,
          targetPath,
          mode: actualMode,
          syncedAt: new Date().toISOString(),
        };
        state.syncRecords = state.syncRecords.filter((r) => r.id !== record.id);
        state.syncRecords.unshift(record);
        synced.push(record);
      } catch (err) {
        skipped.push({ tool, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    this.saveState(state);
    return { synced, skipped };
  }

  unsyncRecord(recordId: string): { removed: boolean; targetPath?: string } {
    const state = this.loadState();
    const rec = state.syncRecords.find((r) => r.id === recordId);
    if (!rec) return { removed: false };

    const expectedRoot = resolveSyncTargetDir(rec.targetTool, this.homeDir, this.env);
    if (isPathInside(rec.targetPath, expectedRoot)) {
      try {
        fs.rmSync(rec.targetPath, { recursive: true, force: true });
      } catch {
        // ignore if already deleted
      }
    }
    state.syncRecords = state.syncRecords.filter((r) => r.id !== recordId);
    this.saveState(state);
    return { removed: true, targetPath: rec.targetPath };
  }
}
