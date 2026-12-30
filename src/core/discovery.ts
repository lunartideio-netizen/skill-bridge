import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiToolId,
  ManagedSkillEntry,
  ScanDiagnostics,
  ScanResult,
  ShadowInfo,
  SkillCopyVariant,
  SkillFormat,
  SkillKind,
  SkillRecord,
  SourceRef,
  WorkspaceRecommendation,
} from './types.js';
import { sha256Text } from './diff.js';
import {
  isPathInside,
  isSamePath,
  resolveGeminiHome,
  resolveSymlinkChain,
  sha256,
} from './fs-safe.js';
import { parseSkillFile } from './parser.js';
import { expandSearchTerms } from './synonyms.js';
import { probeEvalEnvironment } from './evaluator.js';
import {
  getKnownSourceRoots,
  SKIP_DIR_NAMES,
  type SourceRootSpec,
} from './sources.js';

export interface DiscoverOptions {
  homeDir?: string;
  workspacePath?: string | null;
  customRoots?: string[];
  includeHeuristic?: boolean;
  includeWsl?: boolean;
  activeGlobalIds?: Set<string>;
  activeWorkspaceIds?: Set<string>;
  mountedGlobalEntries?: Record<string, ManagedSkillEntry>;
  mountedWorkspaceEntries?: Record<string, ManagedSkillEntry>;
  excludePaths?: string[];
  env?: NodeJS.ProcessEnv;
}

const CATEGORY_KEYWORDS: Array<[string, RegExp]> = [
  ['video', /\b(video|premiere|ffmpeg|caption|subtitle|remotion|davinci|audio|storyboard|camera|motion)\b/i],
  ['frontend', /\b(react|vue|next\.?js|tailwind|css|html|frontend|ui|ux|figma|shadcn|swiftui|expo|vite|gsap|three\.?js)\b/i],
  ['backend', /\b(backend|postgres|sql|database|supabase|neon|api|graphql|redis|worker|cloudflare|vercel|netlify|stripe|auth|oauth)\b/i],
  ['devops', /\b(docker|kubernetes|k8s|ci\/cd|github|git|deploy|ssh|droplet|terraform|render|sentry|monitor|telemetry|wrangler)\b/i],
  ['testing', /\b(test|tdd|qa|playwright|debug|diagnos|security|audit|vulnerability|lint|review|benchmark)\b/i],
  ['finance', /\b(dcf|earnings|comps|financial|valuation|fund|etf|morningstar|moody|hubspot|capital|economics)\b/i],
  ['science', /\b(ngs|rnaseq|gwas|uniprot|pdb|chembl|clinvar|gnomad|ensembl|biolog|protein|metabol|bio|microbiome)\b/i],
  ['productivity', /\b(notion|slack|teams|calendar|gmail|outlook|obsidian|slides|pdf|docx|excel|spreadsheet|meeting|note|writing)\b/i],
];

export function classifyCategory(name: string, description: string, headings: string[]): string {
  const hay = `${name} ${description} ${headings.join(' ')}`;
  for (const [cat, re] of CATEGORY_KEYWORDS) {
    if (re.test(hay)) return cat;
  }
  return 'general';
}

function findSkillMdInDir(dirPath: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    if ((e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase() === 'skill.md') {
      return path.join(dirPath, e.name);
    }
  }
  return null;
}

let cachedDisabledPlugins: { at: number; set: Set<string> } | null = null;

export function invalidateDisabledPluginsCache(): void {
  cachedDisabledPlugins = null;
}

function getDisabledAntigravityPlugins(
  homeDir: string,
  pluginsRootDir: string,
  env?: NodeJS.ProcessEnv,
): Set<string> {
  const disabled = new Set<string>();
  // Baseline fallback: check plugin.json `"disabled": true` declarations
  if (fs.existsSync(pluginsRootDir)) {
    try {
      for (const entry of fs.readdirSync(pluginsRootDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifestPath = path.join(pluginsRootDir, entry.name, 'plugin.json');
        if (!fs.existsSync(manifestPath)) continue;
        try {
          const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { disabled?: boolean };
          if (mf?.disabled === true) disabled.add(entry.name.toLowerCase());
        } catch {
          // ignore malformed manifest
        }
      }
    } catch {
      // ignore
    }
  }

  // Skip shelling out to `agy` during isolated/custom-home tests
  const customGemini = env?.['GEMINI_HOME']?.trim();
  if (!isSamePath(homeDir, os.homedir()) || customGemini) {
    return disabled;
  }
  const now = Date.now();
  if (cachedDisabledPlugins && now - cachedDisabledPlugins.at < 15_000) {
    return cachedDisabledPlugins.set;
  }

  const agyEnv = probeEvalEnvironment();
  const agyBin = agyEnv.agyPath ?? 'agy';
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(agyBin);
  try {
    const out = execFileSync(
      isWinCmd ? 'cmd.exe' : agyBin,
      isWinCmd ? ['/d', '/s', '/c', `${agyBin} plugin list`] : ['plugin', 'list'],
      {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const cliDisabled = new Set<string>();
    for (const line of out.split(/\r?\n/)) {
      const m = /^-\s+([^\s(]+)\s+\(disabled\b/i.exec(line.trim());
      if (m && m[1]) cliDisabled.add(m[1].toLowerCase());
    }
    cachedDisabledPlugins = { at: now, set: cliDisabled };
    return cliDisabled;
  } catch {
    // Stale-while-error fallback: keep last known-good snapshot instead of flipping disabled plugins ON
    if (cachedDisabledPlugins) {
      return cachedDisabledPlugins.set;
    }
    return disabled;
  }
}

export function discoverSkills(options: DiscoverOptions = {}): ScanResult {
  const startedAt = Date.now();
  const homeDir = options.homeDir ?? os.homedir();
  const workspacePath = options.workspacePath ?? null;
  const excludeCanonical = new Set(
    (options.excludePaths ?? []).map((p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    }),
  );

  const diagnostics: ScanDiagnostics = {
    scannedRoots: [],
    skippedPaths: [],
    brokenSymlinks: [],
    parseErrors: [],
    durationMs: 0,
    cached: false,
  };

  const roots = getKnownSourceRoots({
    homeDir,
    workspacePath,
    customRoots: options.customRoots,
    includeHeuristic: options.includeHeuristic,
    includeWsl: options.includeWsl,
    env: options.env,
  });

  const recordsByCanonicalId = new Map<string, SkillRecord>();
  const nativeWorkspaceIds = new Set<string>();
  const nativeGlobalIds = new Set<string>();

  const registerCandidate = (
    entryFilePath: string,
    format: SkillFormat,
    spec: SourceRootSpec,
    entryContainerPath?: string,
  ): void => {
    const resolved = resolveSymlinkChain(entryContainerPath ?? entryFilePath);
    if (resolved.error || !resolved.canonicalPath) {
      if (resolved.error === 'eloop') {
        diagnostics.skippedPaths.push({ path: entryContainerPath ?? entryFilePath, reason: 'eloop' });
      } else if (resolved.error === 'eacces') {
        diagnostics.skippedPaths.push({ path: entryContainerPath ?? entryFilePath, reason: 'eacces' });
      } else if (resolved.isSymlink) {
        diagnostics.brokenSymlinks.push(entryContainerPath ?? entryFilePath);
      }
      return;
    }

    let finalFileCanonical = resolved.canonicalPath;
    if (entryContainerPath && entryContainerPath !== entryFilePath) {
      const fileRes = resolveSymlinkChain(entryFilePath);
      if (fileRes.error || !fileRes.canonicalPath) {
        if (fileRes.isSymlink) diagnostics.brokenSymlinks.push(entryFilePath);
        return;
      }
      finalFileCanonical = fileRes.canonicalPath;
    }

    // Must resolve to a regular file (never directories/FIFOs)
    try {
      if (!fs.statSync(finalFileCanonical).isFile()) return;
    } catch {
      return;
    }

    // Security: workspace roots cannot escape repo boundary via symlinks (prevents ~/.aws/credentials exfiltration)
    if (spec.boundaryDir) {
      let realBoundary = spec.boundaryDir;
      try {
        realBoundary = fs.realpathSync(spec.boundaryDir);
      } catch {
        // fallback to path.resolve
      }
      if (!isPathInside(finalFileCanonical, realBoundary)) {
        diagnostics.skippedPaths.push({ path: entryFilePath, reason: 'eacces' });
        return;
      }
    }

    for (const ex of excludeCanonical) {
      if (isPathInside(finalFileCanonical, ex)) {
        return;
      }
    }

    const canonicalId = sha256(finalFileCanonical).slice(0, 16);
    if (spec.isNativeDir && spec.scope === 'workspace') {
      nativeWorkspaceIds.add(canonicalId);
    }
    if (spec.isNativeDir && spec.scope === 'global') {
      nativeGlobalIds.add(canonicalId);
    }

    const ref: SourceRef = {
      tool: spec.tool,
      scope: spec.scope,
      entryPath: entryContainerPath ?? entryFilePath,
      isSymlink: resolved.isSymlink,
      symlinkChain: resolved.chain,
    };

    const existing = recordsByCanonicalId.get(canonicalId);
    if (existing) {
      const dupRef = existing.sourceRefs.some(
        (r) => r.tool === ref.tool && r.scope === ref.scope && r.entryPath === ref.entryPath,
      );
      if (!dupRef) {
        existing.sourceRefs.push(ref);
      }
      // Track earliest installation timestamp across all symlink/entry refs
      try {
        const refStat = fs.lstatSync(ref.entryPath);
        const cand =
          refStat.birthtimeMs && refStat.birthtimeMs > 0
            ? Math.min(refStat.birthtimeMs, refStat.mtimeMs)
            : refStat.mtimeMs;
        if (cand > 0 && (existing.installedAtMs === 0 || cand < existing.installedAtMs)) {
          existing.installedAtMs = cand;
        }
      } catch {
        // ignore
      }
      return;
    }

    const parsed = parseSkillFile(finalFileCanonical, format);
    if (parsed.parseError) {
      diagnostics.parseErrors.push({ path: finalFileCanonical, error: parsed.parseError });
    }

    const dirPath = path.dirname(finalFileCanonical);
    const dirName = format === 'skill-md' ? path.basename(dirPath) : parsed.name;
    let mtimeMs = 0;
    let installedAtMs = 0;
    try {
      const fStat = fs.statSync(finalFileCanonical);
      mtimeMs = fStat.mtimeMs;
      const candidates = [fStat.birthtimeMs, fStat.ctimeMs, fStat.mtimeMs].filter(
        (v) => typeof v === 'number' && v > 0,
      );
      try {
        const eStat = fs.lstatSync(ref.entryPath);
        if (eStat.birthtimeMs > 0) candidates.push(eStat.birthtimeMs);
        if (eStat.mtimeMs > 0) candidates.push(eStat.mtimeMs);
      } catch {
        // ignore
      }
      installedAtMs = candidates.length > 0 ? Math.min(...candidates) : mtimeMs;
    } catch {
      // ignore
    }

    const hasScripts = format === 'skill-md' && fs.existsSync(path.join(dirPath, 'scripts'));
    const hasReferences = format === 'skill-md' && fs.existsSync(path.join(dirPath, 'references'));

    const kind: SkillKind =
      format === 'cursor-mdc'
        ? 'rule'
        : format === 'claude-command' || format === 'codex-prompt' || format === 'gemini-toml' || format === 'windsurf-workflow'
          ? 'command'
          : 'skill';

    const record: SkillRecord = {
      canonicalId,
      canonicalPath: finalFileCanonical,
      dirPath,
      dirName,
      name: parsed.name,
      description: parsed.description,
      headings: parsed.headings,
      format,
      sourceRefs: [ref],
      hasScripts,
      hasReferences,
      byteSize: parsed.byteSize,
      estimatedTokens: parsed.estimatedTokens,
      mountMode: 'unmounted',
      enabledGlobal: false,
      enabledWorkspace: false,
      shadowedBy: null,
      parseError: parsed.parseError,
      isBroken: false,
      installedAtMs,
      mtimeMs,
      category: classifyCategory(parsed.name, parsed.description, parsed.headings),
      contentHash: parsed.rawContent ? sha256Text(parsed.rawContent) : undefined,
      kind,
    };

    recordsByCanonicalId.set(canonicalId, record);
  };

  const scanDirRecursive = (
    dir: string,
    spec: SourceRootSpec,
    depth: number,
    visitedDirs: Set<string>,
  ): void => {
    if (depth > spec.maxDepth) {
      diagnostics.skippedPaths.push({ path: dir, reason: 'max-depth' });
      return;
    }

    let realDir: string;
    let st: fs.Stats;
    try {
      realDir = fs.realpathSync(dir);
      st = fs.statSync(realDir);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      diagnostics.skippedPaths.push({
        path: dir,
        reason: code === 'ELOOP' ? 'eloop' : code === 'EACCES' || code === 'EPERM' ? 'eacces' : 'enoent',
      });
      return;
    }

    if (spec.boundaryDir) {
      let realBoundary = spec.boundaryDir;
      try { realBoundary = fs.realpathSync(spec.boundaryDir); } catch { /* ignore */ }
      if (!isPathInside(realDir, realBoundary)) {
        diagnostics.skippedPaths.push({ path: dir, reason: 'eacces' });
        return;
      }
    }

    for (const ex of excludeCanonical) {
      if (isPathInside(realDir, ex)) return;
    }

    // Handle filesystems (FAT32/SMB/some Windows mounts) where st.ino === 0
    const visitKey = st.ino !== 0 ? `${st.dev}:${st.ino}` : realDir;
    if (visitedDirs.has(visitKey)) {
      return;
    }
    visitedDirs.add(visitKey);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      diagnostics.skippedPaths.push({
        path: dir,
        reason: code === 'EACCES' || code === 'EPERM' ? 'eacces' : 'enoent',
      });
      return;
    }

    // In nested-scan mode, check whether THIS directory itself is a skill folder first (independent of entry order)
    if (spec.mode === 'nested-scan') {
      const directSkill = findSkillMdInDir(dir);
      if (directSkill) {
        registerCandidate(directSkill, 'skill-md', spec, dir);
        return;
      }
    }

    for (const entry of entries) {
      const childPath = path.join(dir, entry.name);
      if (SKIP_DIR_NAMES.has(entry.name)) {
        diagnostics.skippedPaths.push({ path: childPath, reason: 'blacklist' });
        continue;
      }

      if (spec.mode === 'single-files') {
        const exts = spec.fileExtensions ?? ['.md'];
        const chainRes = entry.isSymbolicLink() ? resolveSymlinkChain(childPath) : null;
        if (chainRes?.error) {
          if (chainRes.error === 'eloop') diagnostics.skippedPaths.push({ path: childPath, reason: 'eloop' });
          else diagnostics.brokenSymlinks.push(childPath);
          continue;
        }
        const targetPath = chainRes?.canonicalPath ?? childPath;
        let childStat: fs.Stats;
        try {
          childStat = fs.statSync(targetPath);
        } catch {
          continue;
        }
        if (childStat.isDirectory()) {
          scanDirRecursive(childPath, spec, depth + 1, visitedDirs);
        } else if (childStat.isFile() && exts.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
          registerCandidate(childPath, spec.format ?? 'claude-command', spec);
        }
        continue;
      }

      if (spec.mode === 'skills-tree') {
        if (entry.isSymbolicLink()) {
          const chainRes = resolveSymlinkChain(childPath);
          if (chainRes.error || !chainRes.canonicalPath) {
            if (chainRes.error === 'eloop') {
              diagnostics.skippedPaths.push({ path: childPath, reason: 'eloop' });
            } else {
              diagnostics.brokenSymlinks.push(childPath);
            }
            continue;
          }
          try {
            if (fs.statSync(chainRes.canonicalPath).isDirectory()) {
              const skillFile = findSkillMdInDir(chainRes.canonicalPath);
              if (skillFile) {
                registerCandidate(skillFile, 'skill-md', spec, childPath);
              }
            }
          } catch {
            diagnostics.brokenSymlinks.push(childPath);
          }
        } else if (entry.isDirectory()) {
          const skillFile = findSkillMdInDir(childPath);
          if (skillFile) {
            registerCandidate(skillFile, 'skill-md', spec, childPath);
          }
        }
        continue;
      }

      // nested-scan: recurse into child directories (including symlinked dirs)
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        const res = resolveSymlinkChain(childPath);
        if (res.error || !res.canonicalPath) {
          if (res.error === 'eloop') {
            diagnostics.skippedPaths.push({ path: childPath, reason: 'eloop' });
          } else if (res.isSymlink) {
            diagnostics.brokenSymlinks.push(childPath);
          }
          continue;
        }
        try {
          if (fs.statSync(res.canonicalPath).isDirectory()) {
            const skillFile = findSkillMdInDir(res.canonicalPath);
            if (skillFile) {
              registerCandidate(skillFile, 'skill-md', spec, childPath);
            } else {
              scanDirRecursive(childPath, spec, depth + 1, visitedDirs);
            }
          }
        } catch {
          // ignore
        }
      }
    }
  };

  for (const spec of roots) {
    if (!fs.existsSync(spec.rootPath)) continue;
    diagnostics.scannedRoots.push(spec.rootPath);
    scanDirRecursive(spec.rootPath, spec, 0, new Set<string>());
  }

  const geminiHome = resolveGeminiHome(homeDir, options.env);
  const nativeGlobalDir = path.join(geminiHome, 'config', 'skills');
  const pluginsRootDir = path.join(geminiHome, 'config', 'plugins');
  const disabledPlugins = getDisabledAntigravityPlugins(homeDir, pluginsRootDir, options.env);
  const activeGlobalIds = options.activeGlobalIds ?? new Set<string>();
  const activeWorkspaceIds = options.activeWorkspaceIds ?? new Set<string>();
  const mountedGlobalEntries = options.mountedGlobalEntries ?? {};
  const mountedWorkspaceEntries = options.mountedWorkspaceEntries ?? {};

  const skills = Array.from(recordsByCanonicalId.values());
  const priorityWinnerByName = new Map<string, { level: number; canonicalId: string; path: string; name: string }>();

  for (const s of skills) {
    const isNativeWs = nativeWorkspaceIds.has(s.canonicalId);
    const isNativeGlobal =
      nativeGlobalIds.has(s.canonicalId) ||
      s.sourceRefs.some(
        (r) =>
          r.tool === 'antigravity' &&
          r.scope === 'global' &&
          isSamePath(path.dirname(r.entryPath), nativeGlobalDir),
      );
    let detectedPluginName: string | undefined;
    for (const r of s.sourceRefs) {
      if (r.tool !== 'antigravity' || r.scope !== 'plugin-inner') continue;
      if (!isPathInside(r.entryPath, pluginsRootDir)) continue;
      const rel = path.relative(pluginsRootDir, r.entryPath);
      const pluginDirName = rel.split(path.sep)[0] ?? '';
      if (pluginDirName) {
        detectedPluginName = pluginDirName;
        break;
      }
    }
    if (detectedPluginName) {
      s.pluginName = detectedPluginName;
    }
    const isPluginActive = Boolean(
      detectedPluginName && !disabledPlugins.has(detectedPluginName.toLowerCase()),
    );

    const wsMountedEntry = mountedWorkspaceEntries[s.canonicalId];
    const glMountedEntry = mountedGlobalEntries[s.canonicalId];

    if (isNativeWs) {
      s.enabledWorkspace = true;
    } else if (activeWorkspaceIds.has(s.canonicalId)) {
      s.enabledWorkspace = true;
    }

    if (isNativeGlobal || isPluginActive) {
      s.enabledGlobal = true;
    } else if (activeGlobalIds.has(s.canonicalId)) {
      s.enabledGlobal = true;
    }

    // Set mountMode accurately without misclassifying adapted or plugin skills
    if (isNativeWs) s.mountMode = 'native-workspace';
    else if (isNativeGlobal) s.mountMode = 'native-global';
    else if (isPluginActive) s.mountMode = 'plugin';
    else if (wsMountedEntry) s.mountMode = wsMountedEntry.mode;
    else if (glMountedEntry) s.mountMode = glMountedEntry.mode;
    else if (activeWorkspaceIds.has(s.canonicalId) || activeGlobalIds.has(s.canonicalId)) {
      s.mountMode = s.format === 'skill-md' ? 'direct' : 'adapted';
    }

    const effectiveName = (wsMountedEntry?.alias ?? glMountedEntry?.alias ?? s.name).toLowerCase();
    let level = 99;
    if (isNativeWs) level = 1;
    else if (activeWorkspaceIds.has(s.canonicalId)) level = 2;
    else if (isNativeGlobal) level = 3;
    else if (isPluginActive) level = 4;
    else if (activeGlobalIds.has(s.canonicalId)) level = 5;

    if (level < 99) {
      const prev = priorityWinnerByName.get(effectiveName);
      if (!prev || level < prev.level) {
        priorityWinnerByName.set(effectiveName, {
          level,
          canonicalId: s.canonicalId,
          path: s.canonicalPath,
          name: s.name,
        });
      }
    }
  }

  for (const s of skills) {
    const aliased =
      mountedWorkspaceEntries[s.canonicalId]?.alias ?? mountedGlobalEntries[s.canonicalId]?.alias;
    const effectiveName = (aliased ?? s.name).toLowerCase();
    const winner = priorityWinnerByName.get(effectiveName);
    if (winner && winner.canonicalId !== s.canonicalId) {
      const shadowInfo: ShadowInfo = {
        level: winner.level,
        path: winner.path,
        name: winner.name,
      };
      s.shadowedBy = shadowInfo;
    }
  }

  // Detect same-name physical copies (diverged or duplicate copies across tools)
  const byLowerName = new Map<string, SkillRecord[]>();
  for (const s of skills) {
    const key = s.name.toLowerCase();
    const list = byLowerName.get(key) ?? [];
    list.push(s);
    byLowerName.set(key, list);
  }
  for (const group of byLowerName.values()) {
    if (group.length < 2) continue;
    const variants: SkillCopyVariant[] = group.map((g) => ({
      tool: g.sourceRefs[0]?.tool ?? 'custom',
      path: g.canonicalPath,
      contentHash: g.contentHash ?? '',
      mtimeMs: g.mtimeMs,
      byteSize: g.byteSize,
    }));
    for (const g of group) {
      g.divergentCopies = variants.filter((v) => v.path !== g.canonicalPath);
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name));
  diagnostics.durationMs = Date.now() - startedAt;

  return {
    skills,
    diagnostics,
    workspacePath,
  };
}

export interface SearchOptions {
  tool?: AiToolId | 'all';
  category?: string;
  onlyActive?: boolean;
  onlyExternal?: boolean;
  limit?: number;
  usageCounts?: Record<string, number>;
}

function bigramSimilarity(a: string, b: string): number {
  if (a.length < 3 || b.length < 3) return 0;
  const bg = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const sa = bg(a);
  const sb = bg(b);
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return (2 * inter) / (sa.size + sb.size);
}

export function searchSkills(
  skills: SkillRecord[],
  query: string,
  options: SearchOptions = {},
): SkillRecord[] {
  let pool = skills;
  if (options.tool && options.tool !== 'all') {
    pool = pool.filter((s) => s.sourceRefs.some((r) => r.tool === options.tool));
  }
  if (options.category && options.category !== 'all') {
    pool = pool.filter((s) => s.category === options.category);
  }
  if (options.onlyActive) {
    pool = pool.filter((s) => s.enabledGlobal || s.enabledWorkspace);
  }
  if (options.onlyExternal) {
    pool = pool.filter((s) => !s.enabledGlobal && !s.enabledWorkspace);
  }

  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return options.limit ? pool.slice(0, options.limit) : pool;
  }

  const { rawTerms, expandedTerms } = expandSearchTerms(trimmed);
  const allTerms = [...new Set([...rawTerms, ...expandedTerms])];
  const N = Math.max(1, pool.length);

  const df = new Map<string, number>();
  for (const s of pool) {
    const hay = `${s.name} ${s.description} ${s.headings.join(' ')} ${s.category}`.toLowerCase();
    for (const t of allTerms) {
      if (hay.includes(t)) df.set(t, (df.get(t) ?? 0) + 1);
    }
  }

  const scored: Array<{ skill: SkillRecord; score: number }> = [];

  for (const s of pool) {
    const nameL = s.name.toLowerCase();
    const descL = s.description.toLowerCase();
    const headL = s.headings.join(' ').toLowerCase();
    const catL = s.category.toLowerCase();
    const toolsL = s.sourceRefs.map((r) => r.tool).join(' ').toLowerCase();

    let score = 0;
    if (nameL === trimmed) score += 120;
    else if (nameL.includes(trimmed)) score += 60;

    for (const t of rawTerms) {
      const idf = Math.log((N + 1) / ((df.get(t) ?? 0) + 1)) + 1;
      if (nameL.includes(t)) score += 22 * idf;
      if (descL.includes(t)) score += 11 * idf;
      if (headL.includes(t)) score += 8 * idf;
      if (catL.includes(t)) score += 6 * idf;
      if (toolsL.includes(t)) score += 4;
    }

    for (const syn of expandedTerms) {
      const idf = Math.log((N + 1) / ((df.get(syn) ?? 0) + 1)) + 1;
      if (nameL.includes(syn)) score += 14 * idf;
      if (descL.includes(syn)) score += 7 * idf;
      if (headL.includes(syn)) score += 5 * idf;
      if (catL.includes(syn)) score += 4 * idf;
    }

    if (score === 0 && trimmed.length >= 4) {
      const sim = bigramSimilarity(trimmed, nameL);
      if (sim >= 0.55) score += sim * 25;
    }

    if (score > 0) {
      const uses = options.usageCounts?.[s.canonicalId] ?? 0;
      if (uses > 0) score += Math.min(18, Math.log2(uses + 1) * 5);
      scored.push({ skill: s, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name));
  const limit = options.limit ?? 20;
  return scored.slice(0, limit).map((x) => x.skill);
}

export function recommendForWorkspace(
  skills: SkillRecord[],
  workspacePath: string | null,
  maxRecommendations = 8,
): WorkspaceRecommendation {
  const signals: string[] = [];
  if (workspacePath && fs.existsSync(workspacePath)) {
    const pkgPath = path.join(workspacePath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
        for (const key of ['react', 'next', 'vue', 'tailwindcss', 'vite', 'playwright', 'typescript', 'expo', 'remotion', 'three', 'drizzle-orm', 'supabase']) {
          if (deps.some((d) => d.includes(key))) signals.push(key);
        }
      } catch {
        // ignore
      }
    }
    try {
      const topFiles = fs.readdirSync(workspacePath);
      if (topFiles.some((f) => f.endsWith('.py') || f === 'pyproject.toml')) signals.push('python');
      if (topFiles.some((f) => f === 'Package.swift' || f.endsWith('.xcodeproj'))) signals.push('swift');
      if (topFiles.some((f) => f === 'Cargo.toml')) signals.push('rust');
      if (topFiles.some((f) => f === 'go.mod')) signals.push('golang');
      if (topFiles.some((f) => f === 'Dockerfile')) signals.push('docker');
      if (topFiles.some((f) => f.endsWith('.prproj') || f.endsWith('.mp4'))) signals.push('video');
    } catch {
      // ignore
    }
  }

  const candidates = skills.filter(
    (s) => !s.enabledGlobal && !s.enabledWorkspace && !s.parseError && !s.shadowedBy,
  );
  const reasons: Record<string, string> = {};
  const scored: Array<{ skill: SkillRecord; score: number }> = [];

  for (const s of candidates) {
    let score = 0;
    const matchedSignals: string[] = [];
    const hay = `${s.name} ${s.description} ${s.headings.join(' ')}`.toLowerCase();

    for (const sig of signals) {
      if (hay.includes(sig.toLowerCase())) {
        score += 15;
        matchedSignals.push(sig);
      }
    }
    if (s.sourceRefs.some((r) => r.tool === 'claude' || r.tool === 'codex' || r.tool === 'cursor')) {
      score += 5;
    }
    if (s.hasScripts) score += 3;

    if (score > 0) {
      scored.push({ skill: s, score });
      reasons[s.canonicalId] =
        matchedSignals.length > 0
          ? `Matches workspace stack: ${matchedSignals.join(', ')}`
          : `Unique skill from ${s.sourceRefs.map((r) => r.tool).join(', ')}`;
    }
  }

  scored.sort((a, b) => b.score - a.score || b.skill.mtimeMs - a.skill.mtimeMs);
  const picked = scored.slice(0, maxRecommendations).map((x) => x.skill.canonicalId);
  const filteredReasons: Record<string, string> = {};
  for (const id of picked) {
    if (reasons[id]) filteredReasons[id] = reasons[id]!;
  }

  return {
    workspaceSignals: signals,
    recommendedSkillIds: picked,
    reasons: filteredReasons,
  };
}
