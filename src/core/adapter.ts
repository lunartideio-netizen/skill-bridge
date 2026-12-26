import fs from 'node:fs';
import path from 'node:path';
import type { ManagedSkillEntry, SkillRecord } from './types.js';
import {
  copyDirRecursiveSafe,
  safeAtomicWrite,
  safeLinkOrCopy,
  safeReadText,
  sha256,
} from './fs-safe.js';
import { parseSkillFile } from './parser.js';

const FOREIGN_TOOL_MAP: Array<[RegExp, string]> = [
  [/\bBash\b/g, '`Bash` → `run_command`'],
  [/\bMultiEdit\b/g, '`MultiEdit` → `edit_file` (with `Edits` array)'],
  [/\bWebFetch\b|\bWebSearch\b/g, '`WebSearch`/`WebFetch` → `search_web`'],
  [/\bRead\s+tool\b|\bGlob\s+tool\b|\bGrep\s+tool\b/i, '`Read`/`Glob`/`Grep` → `read_file` / `run_command`'],
  [/~\/\.claude\b/g, '`~/.claude` → external Claude config (read-only reference)'],
];

export function detectForeignToolHints(body: string): string[] {
  const hints: string[] = [];
  for (const [re, hint] of FOREIGN_TOOL_MAP) {
    re.lastIndex = 0;
    if (re.test(body)) {
      hints.push(hint);
    }
  }
  return hints;
}

/**
 * Produces a collision-free, Antigravity-safe kebab-case directory/skill name.
 * Non-ASCII or lossy names append a short canonicalId suffix to prevent collisions.
 */
export function sanitizeSkillName(name: string, canonicalId?: string): string {
  const single = name.replace(/[\r\n]+/g, ' ').trim();
  const cleaned = single
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const lossy = cleaned !== single.toLowerCase();
  if (!cleaned) {
    return canonicalId ? `skill-${canonicalId.slice(0, 8)}` : 'imported-skill';
  }
  if (lossy && canonicalId) {
    return `${cleaned}-${canonicalId.slice(0, 6)}`;
  }
  return cleaned;
}

export function needsAdaptation(
  skill: SkillRecord,
  options: { forceAlias?: string; descriptionOverride?: string } = {},
): boolean {
  if (options.forceAlias) return true;
  if (options.descriptionOverride && options.descriptionOverride.trim()) return true;
  if (skill.format !== 'skill-md') return true;
  if (skill.parseError) return true;
  const parsed = parseSkillFile(skill.canonicalPath, skill.format);
  if (parsed.missingFrontmatter) return true;
  if (parsed.name !== skill.dirName) return true;
  if (path.basename(skill.canonicalPath) !== 'SKILL.md') return true;
  return false;
}

function yamlEscapeScalar(value: string): string {
  const singleLine = value.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  const escaped = singleLine.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function buildAdaptedSkillMarkdown(
  skill: SkillRecord,
  targetName: string,
  descriptionOverride?: string,
): { markdown: string; foreignHints: string[] } {
  const parsed = parseSkillFile(skill.canonicalPath, skill.format);
  const safeName = sanitizeSkillName(targetName, skill.canonicalId);
  const rewriteArgs = (s: string) =>
    s
      .replace(/\$ARGUMENTS\b/g, 'the user request arguments')
      .replace(/\{\{args\}\}/g, 'the user request arguments')
      .replace(/\$1\b/g, 'the primary user argument');

  const body = rewriteArgs(parsed.body);
  const cleanDescription = rewriteArgs(
    descriptionOverride?.trim() ||
      parsed.description ||
      `Adapted from ${skill.sourceRefs.map((r) => r.tool).join(', ')}`,
  );

  const foreignHints = detectForeignToolHints(body);
  const sourcesLabel = skill.sourceRefs.map((r) => r.tool).join(', ');

  const adapterNote =
    foreignHints.length > 0
      ? `\n\n> **Skill Bridge Compatibility Note** (adapted from ${sourcesLabel}):\n` +
        foreignHints.map((h) => `> - ${h}`).join('\n') +
        `\n`
      : '';

  const markdown =
    `---\n` +
    `name: ${safeName}\n` +
    `description: ${yamlEscapeScalar(cleanDescription)}\n` +
    `---\n\n` +
    body.trim() +
    adapterNote +
    `\n`;

  return { markdown, foreignHints };
}

const SIBLING_ASSET_DIRS = ['scripts', 'references', 'resources', 'examples'] as const;

export function prepareSkillMount(
  skill: SkillRecord,
  adaptedRoot: string,
  options: { forceAlias?: string; descriptionOverride?: string } = {},
): ManagedSkillEntry {
  const mustAdapt = needsAdaptation(skill, options);

  if (!mustAdapt) {
    return {
      canonicalId: skill.canonicalId,
      name: skill.name,
      mountPath: skill.dirPath,
      mode: 'direct',
    };
  }

  const alias = sanitizeSkillName(options.forceAlias ?? skill.name, skill.canonicalId);
  const targetDir = path.join(adaptedRoot, alias);
  const targetSkillMd = path.join(targetDir, 'SKILL.md');
  const hashFile = path.join(targetDir, '.source-hash');

  const rawRead = safeReadText(skill.canonicalPath);
  const sourceHash = sha256(
    `${skill.canonicalPath}|${skill.mtimeMs}|${alias}|${options.descriptionOverride ?? ''}|${rawRead.content}`,
  );

  let upToDate = false;
  if (fs.existsSync(hashFile) && fs.existsSync(targetSkillMd)) {
    try {
      upToDate = fs.readFileSync(hashFile, 'utf8').trim() === sourceHash;
    } catch {
      upToDate = false;
    }
  }

  if (!upToDate) {
    fs.mkdirSync(targetDir, { recursive: true });
    const { markdown } = buildAdaptedSkillMarkdown(skill, alias, options.descriptionOverride);
    safeAtomicWrite(targetSkillMd, markdown);

    // Sync sibling asset directories AND remove stale links if removed from source
    for (const sub of SIBLING_ASSET_DIRS) {
      const destSub = path.join(targetDir, sub);
      const srcSub = skill.format === 'skill-md' ? path.join(skill.dirPath, sub) : null;
      if (srcSub && fs.existsSync(srcSub)) {
        safeLinkOrCopy(srcSub, destSub);
      } else {
        try {
          const lst = fs.lstatSync(destSub);
          if (lst.isSymbolicLink() || lst.isFile()) fs.unlinkSync(destSub);
          else if (lst.isDirectory()) fs.rmSync(destSub, { recursive: true, force: true });
        } catch {
          // does not exist
        }
      }
    }

    safeAtomicWrite(hashFile, sourceHash);
  }

  return {
    canonicalId: skill.canonicalId,
    name: alias,
    mountPath: targetDir,
    mode: 'adapted',
    alias,
  };
}

/**
 * Prepares a self-contained copy INSIDE a workspace boundary (e.g. `<ws>/.agents/.skill-bridge-cache/<alias>`)
 * so Antigravity's workspace realpath sandbox accepts external skills mounted in workspace scope or L3 evals.
 */
export function prepareWorkspaceLocalCopy(
  skill: SkillRecord,
  wsCacheRoot: string,
  options: { forceAlias?: string; descriptionOverride?: string } = {},
): ManagedSkillEntry {
  const alias = sanitizeSkillName(options.forceAlias ?? skill.name, skill.canonicalId);
  const targetDir = path.join(wsCacheRoot, alias);
  const targetSkillMd = path.join(targetDir, 'SKILL.md');
  const hashFile = path.join(targetDir, '.source-hash');

  fs.mkdirSync(wsCacheRoot, { recursive: true });
  const gitignorePath = path.join(wsCacheRoot, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    safeAtomicWrite(gitignorePath, '*\n');
  }

  const rawRead = safeReadText(skill.canonicalPath);
  const sourceHash = sha256(
    `ws-copy|${skill.canonicalPath}|${skill.mtimeMs}|${alias}|${options.descriptionOverride ?? ''}|${rawRead.content}`,
  );

  let upToDate = false;
  if (fs.existsSync(hashFile) && fs.existsSync(targetSkillMd)) {
    try {
      upToDate = fs.readFileSync(hashFile, 'utf8').trim() === sourceHash;
    } catch {
      upToDate = false;
    }
  }

  if (!upToDate) {
    fs.mkdirSync(targetDir, { recursive: true });
    if (needsAdaptation(skill, options)) {
      const { markdown } = buildAdaptedSkillMarkdown(skill, alias, options.descriptionOverride);
      safeAtomicWrite(targetSkillMd, markdown);
    } else {
      safeAtomicWrite(targetSkillMd, rawRead.content);
    }

    // Copy sibling assets inside workspace using cycle/dangling-symlink-safe copier
    for (const sub of SIBLING_ASSET_DIRS) {
      const destSub = path.join(targetDir, sub);
      const srcSub = skill.format === 'skill-md' ? path.join(skill.dirPath, sub) : null;
      if (srcSub && fs.existsSync(srcSub)) {
        fs.rmSync(destSub, { recursive: true, force: true });
        copyDirRecursiveSafe(srcSub, destSub, new Set(), 0, false);
      } else {
        fs.rmSync(destSub, { recursive: true, force: true });
      }
    }
    safeAtomicWrite(hashFile, sourceHash);
  }

  return {
    canonicalId: skill.canonicalId,
    name: alias,
    mountPath: targetDir,
    mode: 'adapted',
    alias,
  };
}

export function buildOnDemandLoadPayload(skill: SkillRecord): {
  skillId: string;
  name: string;
  sources: string[];
  canonicalPath: string;
  foreignHints: string[];
  content: string;
  truncated: boolean;
} {
  const readRes = safeReadText(skill.canonicalPath);
  const { markdown, foreignHints } = buildAdaptedSkillMarkdown(skill, skill.name);
  return {
    skillId: skill.canonicalId,
    name: skill.name,
    sources: skill.sourceRefs.map((r) => r.tool),
    canonicalPath: skill.canonicalPath,
    foreignHints,
    content: markdown,
    truncated: readRes.truncated,
  };
}
