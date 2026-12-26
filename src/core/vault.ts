import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  VaultDirectoryPlan,
  VaultItemPlan,
  VaultPlan,
  VaultRollbackManifest,
} from './types.js';
import {
  inferSymlinkType,
  isPathInside,
  isSamePath,
  resolveGeminiHome,
  safeAtomicWrite,
  safeMoveEntry,
  withFileLock,
} from './fs-safe.js';
import { parseSkillFile } from './parser.js';

export interface VaultOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  vaultRoot?: string;
  lockPath?: string;
}

export function getAntigravityNativeGlobalDirs(options: VaultOptions = {}): Array<{
  sourceDir: string;
  label: string;
}> {
  const homeDir = options.homeDir ?? os.homedir();
  const geminiHome = resolveGeminiHome(homeDir, options.env);
  return [
    { sourceDir: path.join(geminiHome, 'config', 'skills'), label: '~/.gemini/config/skills' },
    { sourceDir: path.join(homeDir, '.agents', 'skills'), label: '~/.agents/skills' },
    { sourceDir: path.join(homeDir, '.agent', 'skills'), label: '~/.agent/skills' },
    { sourceDir: path.join(geminiHome, 'skills'), label: '~/.gemini/skills' },
  ];
}

function getPaths(options: VaultOptions = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const geminiHome = resolveGeminiHome(homeDir, options.env);
  const nativeDirs = getAntigravityNativeGlobalDirs(options);
  const sourceDir = nativeDirs[0]!.sourceDir;
  const vaultRoot = options.vaultRoot
    ? path.resolve(options.vaultRoot)
    : path.join(geminiHome, 'skill-bridge-vault');
  const lockPath = options.lockPath ?? path.join(vaultRoot, '.vault.lock');
  return { homeDir, geminiHome, sourceDir, nativeDirs, vaultRoot, lockPath };
}

/**
 * Scans external AI tool skill directories read-only to find any symlinks
 * whose raw target resolves into one of Antigravity's native global dirs
 * (e.g. ~/.claude/skills/foo -> ../../.agents/skills/foo).
 * Those entries are automatically protected from archival so other AI tools never get broken symlinks.
 */
function findExternalSymlinkDependents(
  homeDir: string,
  targetDirs: string[],
): Map<string, string[]> {
  const dependentsByEntryPath = new Map<string, string[]>();
  const extToolDirs: Array<{ tool: string; dir: string }> = [
    { tool: 'claude', dir: path.join(homeDir, '.claude', 'skills') },
    { tool: 'codex', dir: path.join(homeDir, '.codex', 'skills') },
    { tool: 'cursor', dir: path.join(homeDir, '.cursor', 'skills') },
    { tool: 'windsurf', dir: path.join(homeDir, '.windsurf', 'skills') },
    { tool: 'windsurf', dir: path.join(homeDir, '.codeium', 'windsurf', 'skills') },
    { tool: 'opencode', dir: path.join(homeDir, '.opencode', 'skills') },
    { tool: 'opencode', dir: path.join(homeDir, '.config', 'opencode', 'skills') },
    { tool: 'trae', dir: path.join(homeDir, '.trae', 'skills') },
    { tool: 'kiro', dir: path.join(homeDir, '.kiro', 'skills') },
    { tool: 'copilot', dir: path.join(homeDir, '.copilot', 'skills') },
    { tool: 'cline', dir: path.join(homeDir, '.cline', 'skills') },
    { tool: 'roo', dir: path.join(homeDir, '.roo', 'skills') },
  ];

  for (const { tool, dir } of extToolDirs) {
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isSymbolicLink()) continue;
      const linkPath = path.join(dir, e.name);
      let rawTarget: string;
      try {
        rawTarget = fs.readlinkSync(linkPath);
      } catch {
        continue;
      }
      const hop1 = path.isAbsolute(rawTarget)
        ? path.resolve(rawTarget)
        : path.resolve(dir, rawTarget);
      for (const td of targetDirs) {
        if (isPathInside(hop1, td) && !isSamePath(hop1, td)) {
          const key = process.platform === 'win32' ? hop1.toLowerCase() : hop1;
          const list = dependentsByEntryPath.get(key) ?? [];
          list.push(`${tool}:${e.name}`);
          dependentsByEntryPath.set(key, list);
        }
      }
    }
  }
  return dependentsByEntryPath;
}

function estimateSkillEntryTokens(entryPath: string): number {
  try {
    const real = fs.realpathSync(entryPath);
    if (!fs.statSync(real).isDirectory()) return 0;
    const files = fs.readdirSync(real);
    const skillMd = files.find((f) => f.toLowerCase() === 'skill.md');
    if (!skillMd) return 0;
    const parsed = parseSkillFile(path.join(real, skillMd), 'skill-md');
    return parsed.estimatedTokens;
  } catch {
    return 0;
  }
}

function listExistingBatches(vaultRoot: string): VaultPlan['existingBatches'] {
  if (!fs.existsSync(vaultRoot)) return [];
  const batches: VaultPlan['existingBatches'] = [];
  for (const entry of fs.readdirSync(vaultRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('batch-')) continue;
    const batchDir = path.join(vaultRoot, entry.name);
    const manifestPath = path.join(batchDir, 'rollback-manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VaultRollbackManifest;
      if (m.items.length === 0) continue;
      batches.push({
        batchId: m.batchId,
        createdAt: m.createdAt,
        sourceDir: m.sourceDir,
        vaultDir: batchDir,
        itemCount: m.items.length,
      });
    } catch {
      // ignore corrupted batch manifest
    }
  }
  batches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return batches;
}

function scanSingleNativeDir(
  sourceDir: string,
  label: string,
  keepSet: Set<string>,
  dependentsMap: Map<string, string[]>,
): VaultDirectoryPlan {
  const items: VaultItemPlan[] = [];
  let symlinkCount = 0;
  let directoryCount = 0;
  let protectedCount = 0;
  let estimatedTokens = 0;

  if (fs.existsSync(sourceDir)) {
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (keepSet.has(entry.name)) continue;
      const fullPath = path.join(sourceDir, entry.name);
      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (!lst.isSymbolicLink() && !lst.isDirectory()) continue;

      const depKey = process.platform === 'win32' ? path.resolve(fullPath).toLowerCase() : path.resolve(fullPath);
      const protectedBy = dependentsMap.get(depKey);
      if (protectedBy && protectedBy.length > 0) {
        protectedCount++;
      }
      estimatedTokens += estimateSkillEntryTokens(fullPath);

      if (lst.isSymbolicLink()) {
        symlinkCount++;
        let symlinkTarget: string | undefined;
        try {
          symlinkTarget = fs.readlinkSync(fullPath);
        } catch {
          // ignore
        }
        items.push({
          name: entry.name,
          originalPath: fullPath,
          kind: 'symlink',
          symlinkTarget,
          ...(protectedBy ? { protectedBy } : {}),
        });
      } else {
        directoryCount++;
        items.push({
          name: entry.name,
          originalPath: fullPath,
          kind: 'directory',
          ...(protectedBy ? { protectedBy } : {}),
        });
      }
    }
  }

  items.sort((a, b) => a.name.localeCompare(b.name));
  return {
    sourceDir,
    label,
    totalCount: items.length,
    archivableCount: items.length - protectedCount,
    protectedCount,
    symlinkCount,
    directoryCount,
    estimatedTokens,
    items,
  };
}

/**
 * Dry-run preview across ALL Antigravity native auto-discovered global skill dirs
 * (`~/.gemini/config/skills`, `~/.agents/skills`, `~/.agent/skills`),
 * automatically flagging any entry referenced by external AI tool symlinks.
 */
export function planVaultMigration(
  options: VaultOptions & { keepNames?: string[]; targetDir?: string } = {},
): VaultPlan {
  const { homeDir, sourceDir, nativeDirs, vaultRoot } = getPaths(options);
  const keepSet = new Set(options.keepNames ?? []);

  const dirsToScan = options.targetDir
    ? nativeDirs.filter((d) => isSamePath(d.sourceDir, options.targetDir!))
    : nativeDirs.filter((d) => fs.existsSync(d.sourceDir) || isSamePath(d.sourceDir, sourceDir));

  const dependentsMap = findExternalSymlinkDependents(
    homeDir,
    dirsToScan.map((d) => d.sourceDir),
  );

  const directories = dirsToScan.map((d) =>
    scanSingleNativeDir(d.sourceDir, d.label, keepSet, dependentsMap),
  );

  const allItems = directories.flatMap((d) => d.items);
  const totalCount = directories.reduce((acc, d) => acc + d.totalCount, 0);
  const archivableCount = directories.reduce((acc, d) => acc + d.archivableCount, 0);
  const protectedCount = directories.reduce((acc, d) => acc + d.protectedCount, 0);
  const symlinkCount = directories.reduce((acc, d) => acc + d.symlinkCount, 0);
  const directoryCount = directories.reduce((acc, d) => acc + d.directoryCount, 0);
  const estimatedTokens = directories.reduce((acc, d) => acc + d.estimatedTokens, 0);

  return {
    sourceDir: options.targetDir ? path.resolve(options.targetDir) : sourceDir,
    vaultRoot,
    totalCount,
    archivableCount,
    protectedCount,
    symlinkCount,
    directoryCount,
    estimatedTokens,
    items: allItems,
    directories,
    existingBatches: listExistingBatches(vaultRoot),
  };
}

function buildStandaloneRestoreScript(): string {
  return `#!/usr/bin/env node
// Standalone zero-dependency rollback script generated by skill-bridge.
// Works even if the skill-bridge plugin has been completely uninstalled.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fs.realpathSync(path.dirname(fileURLToPath(import.meta.url)));
const manifestPath = path.join(__dirname, 'rollback-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const itemsRoot = fs.realpathSync(path.resolve(__dirname, 'items'));
fs.mkdirSync(path.resolve(manifest.sourceDir), { recursive: true });
const sourceRoot = fs.realpathSync(path.resolve(manifest.sourceDir));

function normWithRealParent(p) {
  const abs = path.resolve(p);
  try {
    return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs));
  } catch {
    return abs;
  }
}

function isInside(child, parent) {
  const c = normWithRealParent(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

let restored = 0;
let skipped = 0;

for (const item of manifest.items) {
  if (!isInside(item.originalPath, sourceRoot) || !isInside(item.vaultPath, itemsRoot)) {
    throw new Error('Refusing tampered manifest path outside expected bounds: ' + item.name);
  }
  let occupied = false;
  try { fs.lstatSync(item.originalPath); occupied = true; } catch {}
  if (occupied) { skipped++; continue; }

  let vaultExists = false;
  try { fs.lstatSync(item.vaultPath); vaultExists = true; } catch {}
  if (!vaultExists) { skipped++; continue; }

  if (item.kind === 'symlink' && item.symlinkTarget) {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(item.symlinkTarget, item.originalPath, linkType);
    try { fs.unlinkSync(item.vaultPath); } catch {}
    restored++;
  } else {
    try {
      fs.renameSync(item.vaultPath, item.originalPath);
    } catch (err) {
      if (err && err.code === 'EXDEV') {
        fs.cpSync(item.vaultPath, item.originalPath, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(item.vaultPath, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
    restored++;
  }
}

console.log(JSON.stringify({ batchId: manifest.batchId, restored, skipped, sourceDir: sourceRoot }, null, 2));
`;
}

/**
 * Moves archivable (non-externally-referenced) entries out of one or all Antigravity
 * native global directories into `~/.gemini/skill-bridge-vault/batch-<ts>-<rand>/`.
 */
export async function applyVaultMigration(
  options: VaultOptions & {
    keepNames?: string[];
    onlyNames?: string[];
    targetDir?: string;
  } = {},
): Promise<{
  manifest: VaultRollbackManifest;
  manifests: VaultRollbackManifest[];
  restoreScriptPath: string;
  archivedCount: number;
  protectedSkipped: Array<{ name: string; sourceDir: string; protectedBy: string[] }>;
  estimatedTokensFreed: number;
}> {
  const { nativeDirs, vaultRoot, lockPath } = getPaths(options);
  if (options.targetDir) {
    const allowed = nativeDirs.some((d) => isSamePath(d.sourceDir, options.targetDir!));
    if (!allowed) {
      throw new Error(`Refusing Vault migration on non-native directory: ${options.targetDir}`);
    }
  }

  return withFileLock(lockPath, () => {
    const plan = planVaultMigration(options);
    const onlySet = options.onlyNames ? new Set(options.onlyNames) : null;
    const manifests: VaultRollbackManifest[] = [];
    const protectedSkipped: Array<{ name: string; sourceDir: string; protectedBy: string[] }> = [];
    let archivedCount = 0;
    let estimatedTokensFreed = 0;
    let lastRestoreScript = '';

    for (const dirPlan of plan.directories) {
      const candidates = onlySet
        ? dirPlan.items.filter((i) => onlySet.has(i.name))
        : dirPlan.items;

      const safeToMove: VaultItemPlan[] = [];
      for (const item of candidates) {
        if (item.protectedBy && item.protectedBy.length > 0) {
          protectedSkipped.push({
            name: item.name,
            sourceDir: dirPlan.sourceDir,
            protectedBy: item.protectedBy,
          });
        } else {
          safeToMove.push(item);
        }
      }

      if (safeToMove.length === 0) continue;

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const rand = crypto.randomBytes(3).toString('hex');
      const batchId = `batch-${stamp}-${rand}`;
      const batchDir = path.join(vaultRoot, batchId);
      const itemsDir = path.join(batchDir, 'items');
      fs.mkdirSync(itemsDir, { recursive: true });

      const restoreScriptPath = path.join(batchDir, 'restore.mjs');
      safeAtomicWrite(restoreScriptPath, buildStandaloneRestoreScript());
      try {
        fs.chmodSync(restoreScriptPath, 0o755);
      } catch {
        // ignore chmod on Windows
      }

      const movedItems: VaultRollbackManifest['items'] = [];
      const manifest: VaultRollbackManifest = {
        version: 1,
        batchId,
        createdAt: new Date().toISOString(),
        sourceDir: dirPlan.sourceDir,
        vaultDir: batchDir,
        items: movedItems,
      };

      try {
        for (const item of safeToMove) {
          const itemTokens = estimateSkillEntryTokens(item.originalPath);
          const vaultPath = path.join(itemsDir, item.name);
          safeMoveEntry(item.originalPath, vaultPath);
          movedItems.push({
            name: item.name,
            originalPath: item.originalPath,
            vaultPath,
            kind: item.kind,
            symlinkTarget: item.symlinkTarget,
          });
          archivedCount++;
          estimatedTokensFreed += itemTokens;
        }
      } finally {
        if (movedItems.length > 0) {
          safeAtomicWrite(
            path.join(batchDir, 'rollback-manifest.json'),
            JSON.stringify(manifest, null, 2) + '\n',
          );
        }
      }

      manifests.push(manifest);
      lastRestoreScript = restoreScriptPath;
    }

    if (manifests.length === 0) {
      throw new Error('No archivable entries found (remaining entries may be protected by external tool symlinks).');
    }

    return {
      manifest: manifests[0]!,
      manifests,
      restoreScriptPath: lastRestoreScript,
      archivedCount,
      protectedSkipped,
      estimatedTokensFreed,
    };
  });
}

export async function rollbackVaultBatch(
  batchId: string,
  options: VaultOptions = {},
): Promise<{
  batchId: string;
  restored: number;
  skipped: number;
  sourceDir: string;
}> {
  const { nativeDirs, vaultRoot, lockPath } = getPaths(options);
  const safeBatchId = path.basename(batchId);
  if (!safeBatchId || safeBatchId !== batchId || !safeBatchId.startsWith('batch-')) {
    throw new Error(`Invalid vault batchId: ${batchId}`);
  }
  const batchDir = path.resolve(vaultRoot, safeBatchId);
  if (!isPathInside(batchDir, vaultRoot) || isSamePath(batchDir, vaultRoot)) {
    throw new Error(`Path traversal rejected for batchId: ${batchId}`);
  }

  return withFileLock(lockPath, () => {
    const manifestPath = path.join(batchDir, 'rollback-manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Vault batch manifest not found: ${manifestPath}`);
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VaultRollbackManifest;
    const allowedSource = nativeDirs.find((d) => isSamePath(manifest.sourceDir, d.sourceDir));
    if (!allowedSource) {
      throw new Error(`Tampered manifest sourceDir rejected: ${manifest.sourceDir}`);
    }
    const expectedSourceDir = allowedSource.sourceDir;
    const itemsRoot = path.join(batchDir, 'items');
    for (const item of manifest.items) {
      if (!isPathInside(item.originalPath, expectedSourceDir) || isSamePath(item.originalPath, expectedSourceDir)) {
        throw new Error(`Tampered manifest originalPath rejected: ${item.originalPath}`);
      }
      if (!isPathInside(item.vaultPath, itemsRoot) || isSamePath(item.vaultPath, itemsRoot)) {
        throw new Error(`Tampered manifest vaultPath rejected: ${item.vaultPath}`);
      }
    }

    fs.mkdirSync(expectedSourceDir, { recursive: true });
    let restored = 0;
    let skipped = 0;

    for (const item of manifest.items) {
      let destOccupied = false;
      try {
        fs.lstatSync(item.originalPath);
        destOccupied = true;
      } catch {
        destOccupied = false;
      }
      if (destOccupied) {
        skipped++;
        continue;
      }

      let vaultLst: fs.Stats | null = null;
      try {
        vaultLst = fs.lstatSync(item.vaultPath);
      } catch {
        vaultLst = null;
      }
      if (!vaultLst) {
        skipped++;
        continue;
      }

      if (item.kind === 'symlink' && item.symlinkTarget) {
        const linkType = inferSymlinkType(item.originalPath, item.symlinkTarget);
        fs.symlinkSync(item.symlinkTarget, item.originalPath, linkType);
        try { fs.unlinkSync(item.vaultPath); } catch { /* ignore */ }
        restored++;
      } else {
        safeMoveEntry(item.vaultPath, item.originalPath);
        restored++;
      }
    }

    if (skipped === 0 && restored > 0) {
      try {
        fs.renameSync(manifestPath, path.join(batchDir, 'rollback-manifest.restored.json'));
      } catch {
        // ignore
      }
    }

    return {
      batchId: manifest.batchId,
      restored,
      skipped,
      sourceDir: expectedSourceDir,
    };
  });
}
