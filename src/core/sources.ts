import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiToolId, SkillFormat } from './types.js';
import { expandHome, isPathInside, isSamePath, resolveGeminiHome } from './fs-safe.js';

export interface SourceRootSpec {
  tool: AiToolId;
  scope: 'global' | 'workspace' | 'plugin-inner' | 'custom';
  rootPath: string;
  mode: 'skills-tree' | 'nested-scan' | 'single-files';
  format?: SkillFormat;
  fileExtensions?: string[];
  maxDepth: number;
  /** Boundary directory that workspace symlinks must stay within to prevent secret exfiltration */
  boundaryDir?: string;
  /** True only for Antigravity native auto-discovered workspace/global dirs (NOT skills.json entries) */
  isNativeDir?: boolean;
}

export const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'sessions',
  'archived_sessions',
  'file-history',
  'backups',
  'cache',
  'image-cache',
  'paste-cache',
  'telemetry',
  'shell-snapshots',
  'shell_snapshots',
  'sqlite',
  'tmp',
  'temp',
  'log',
  'logs',
  'attachments',
  'generated_images',
  'worktrees',
  'dist',
  'build',
  '.next',
  'target',
  '__pycache__',
  'venv',
  '.venv',
  'memories',
  'plans',
  'projects',
  'tasks',
  'session-env',
  'browser',
  'models_cache',
  'third-party',
  'dictation-history',
  'transcription-history',
  'visualizations',
  'pets',
  'ipc',
  'queue',
  'extensions',
  'ai-tracking',
  '.skill-bridge-cache',
]);

export function walkWorkspaceAncestors(
  workspacePath: string,
  homeDir = os.homedir(),
): string[] {
  const dirs: string[] = [];
  const resolvedHome = path.resolve(homeDir);
  let current = path.resolve(workspacePath);
  const seen = new Set<string>();

  while (true) {
    const key = process.platform === 'win32' ? current.toLowerCase() : current;
    if (seen.has(key)) break;
    if (isSamePath(current, resolvedHome) || path.dirname(current) === current) {
      break;
    }
    seen.add(key);
    dirs.push(current);
    if (fs.existsSync(path.join(current, '.git'))) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function detectWslWindowsHomes(): string[] {
  if (process.platform !== 'linux') return [];
  const mntUsers = '/mnt/c/Users';
  if (!fs.existsSync(mntUsers)) return [];
  try {
    const entries = fs.readdirSync(mntUsers, { withFileTypes: true });
    const skip = new Set(['Public', 'Default', 'Default User', 'All Users', 'desktop.ini']);
    return entries
      .filter((e) => e.isDirectory() && !skip.has(e.name))
      .map((e) => path.join(mntUsers, e.name));
  } catch {
    return [];
  }
}

/**
 * Traces explicitly declared `entries` in skills.json.
 * For workspace skills.json, strictly confines resolved paths inside `workspaceBoundary`
 * and skips `skill-bridge`'s own managed inherits files to avoid misclassifying external dirs.
 */
function readDeclaredSkillJsonPaths(
  configPath: string,
  baseDir: string,
  homeDir: string,
  workspaceBoundary?: string,
): string[] {
  if (!fs.existsSync(configPath)) return [];
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      entries?: Array<{ path?: string; include_only?: string[] }>;
      inherits?: Array<{ path?: string }>;
    };
    const results: string[] = [];

    const maybeAdd = (rawPath: string, relBase: string) => {
      const expanded = expandHome(rawPath, homeDir);
      const resolved = path.isAbsolute(expanded)
        ? path.resolve(expanded)
        : path.resolve(relBase, expanded);
      // Security: untrusted repo `.agents/skills.json` cannot pull arbitrary paths outside the repo
      if (workspaceBoundary && !isPathInside(resolved, workspaceBoundary)) {
        return;
      }
      results.push(resolved);
    };

    for (const entry of parsed.entries ?? []) {
      if (!entry.path || typeof entry.path !== 'string') continue;
      maybeAdd(entry.path, baseDir);
    }

    for (const inh of parsed.inherits ?? []) {
      if (!inh.path || typeof inh.path !== 'string') continue;
      // Skip skill-bridge's own active-*-skills.json child manifests (already tracked by Mounter)
      const baseName = path.basename(inh.path);
      if (baseName === 'active-global-skills.json' || baseName.startsWith('active-ws-')) {
        continue;
      }
      const expanded = expandHome(inh.path, homeDir);
      const resolved = path.isAbsolute(expanded)
        ? path.resolve(expanded)
        : path.resolve(baseDir, expanded);
      if (workspaceBoundary && !isPathInside(resolved, workspaceBoundary)) {
        continue;
      }
      if (resolved !== configPath && resolved.endsWith('.json') && fs.existsSync(resolved)) {
        try {
          const sub = JSON.parse(fs.readFileSync(resolved, 'utf8')) as {
            entries?: Array<{ path?: string }>;
          };
          for (const subEntry of sub.entries ?? []) {
            if (!subEntry.path) continue;
            maybeAdd(subEntry.path, path.dirname(resolved));
          }
        } catch {
          // ignore malformed inherited json
        }
      }
    }
    return results;
  } catch {
    return [];
  }
}

export interface GetSourceRootsOptions {
  homeDir?: string;
  workspacePath?: string | null;
  customRoots?: string[];
  includeHeuristic?: boolean;
  includeWsl?: boolean;
  env?: NodeJS.ProcessEnv;
}

const KNOWN_HIDDEN_ROOTS = new Set([
  '.claude',
  '.codex',
  '.cursor',
  '.windsurf',
  '.codeium',
  '.opencode',
  '.copilot',
  '.cline',
  '.roo',
  '.trae',
  '.kiro',
  '.gemini',
  '.agents',
  '.agent',
  '.config',
  '.local',
  '.cache',
  '.npm',
  '.nvm',
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.Trash',
  '.DS_Store',
]);

export function getKnownSourceRoots(options: GetSourceRootsOptions = {}): SourceRootSpec[] {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const xdgConfig = env['XDG_CONFIG_HOME']
    ? path.resolve(expandHome(env['XDG_CONFIG_HOME'], homeDir))
    : path.join(homeDir, '.config');

  const claudeHome = env['CLAUDE_CONFIG_DIR']
    ? path.resolve(expandHome(env['CLAUDE_CONFIG_DIR'], homeDir))
    : path.join(homeDir, '.claude');
  const codexHome = env['CODEX_HOME']
    ? path.resolve(expandHome(env['CODEX_HOME'], homeDir))
    : path.join(homeDir, '.codex');
  const geminiHome = resolveGeminiHome(homeDir, env);

  const roots: SourceRootSpec[] = [
    // Layer 1: Official tool global skill/command registries
    { tool: 'antigravity', scope: 'global', rootPath: path.join(geminiHome, 'config', 'skills'), mode: 'skills-tree', maxDepth: 2, isNativeDir: true },
    { tool: 'antigravity', scope: 'global', rootPath: path.join(geminiHome, 'antigravity', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'antigravity', scope: 'plugin-inner', rootPath: path.join(geminiHome, 'config', 'plugins'), mode: 'nested-scan', maxDepth: 4 },
    { tool: 'gemini-cli', scope: 'global', rootPath: path.join(geminiHome, 'skills'), mode: 'skills-tree', maxDepth: 2, isNativeDir: true },
    { tool: 'gemini-cli', scope: 'global', rootPath: path.join(geminiHome, 'commands'), mode: 'single-files', format: 'gemini-toml', fileExtensions: ['.toml'], maxDepth: 4 },

    { tool: 'claude', scope: 'global', rootPath: path.join(claudeHome, 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'claude', scope: 'global', rootPath: path.join(claudeHome, 'commands'), mode: 'single-files', format: 'claude-command', fileExtensions: ['.md'], maxDepth: 3 },
    { tool: 'claude', scope: 'plugin-inner', rootPath: path.join(claudeHome, 'plugins'), mode: 'nested-scan', maxDepth: 5 },

    { tool: 'codex', scope: 'global', rootPath: path.join(codexHome, 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'codex', scope: 'global', rootPath: path.join(codexHome, 'prompts'), mode: 'single-files', format: 'codex-prompt', fileExtensions: ['.md'], maxDepth: 2 },
    { tool: 'codex', scope: 'plugin-inner', rootPath: path.join(codexHome, 'plugins'), mode: 'nested-scan', maxDepth: 5 },
    { tool: 'codex', scope: 'plugin-inner', rootPath: path.join(codexHome, 'vendor_imports'), mode: 'nested-scan', maxDepth: 5 },

    { tool: 'cursor', scope: 'global', rootPath: path.join(homeDir, '.cursor', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'cursor', scope: 'global', rootPath: path.join(homeDir, '.cursor', 'skills-cursor'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'cursor', scope: 'plugin-inner', rootPath: path.join(homeDir, '.cursor', 'plugins'), mode: 'nested-scan', maxDepth: 5 },

    { tool: 'windsurf', scope: 'global', rootPath: path.join(homeDir, '.codeium', 'windsurf', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'windsurf', scope: 'global', rootPath: path.join(homeDir, '.windsurf', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'windsurf', scope: 'global', rootPath: path.join(homeDir, '.windsurf', 'workflows'), mode: 'single-files', format: 'windsurf-workflow', fileExtensions: ['.md'], maxDepth: 2 },

    { tool: 'opencode', scope: 'global', rootPath: path.join(xdgConfig, 'opencode', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'opencode', scope: 'global', rootPath: path.join(homeDir, '.opencode', 'skills'), mode: 'skills-tree', maxDepth: 2 },

    { tool: 'copilot', scope: 'global', rootPath: path.join(homeDir, '.copilot', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'cline', scope: 'global', rootPath: path.join(homeDir, '.cline', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'roo', scope: 'global', rootPath: path.join(homeDir, '.roo', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'trae', scope: 'global', rootPath: path.join(homeDir, '.trae', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'kiro', scope: 'global', rootPath: path.join(homeDir, '.kiro', 'skills'), mode: 'skills-tree', maxDepth: 2 },

    { tool: 'agents-universal', scope: 'global', rootPath: path.join(homeDir, '.agents', 'skills'), mode: 'skills-tree', maxDepth: 2, isNativeDir: true },
    { tool: 'agents-universal', scope: 'global', rootPath: path.join(homeDir, '.agent', 'skills'), mode: 'skills-tree', maxDepth: 2, isNativeDir: true },
    { tool: 'agents-universal', scope: 'global', rootPath: path.join(xdgConfig, 'agents', 'skills'), mode: 'skills-tree', maxDepth: 2 },
    { tool: 'custom', scope: 'custom', rootPath: path.join(geminiHome, 'skill-bridge-vault', 'hub'), mode: 'skills-tree', maxDepth: 2 },
  ];

  // Layer 1b: Workspace ancestor walk (with strict boundaryDir containment)
  if (options.workspacePath) {
    const ancestors = walkWorkspaceAncestors(options.workspacePath, homeDir);
    const repoTopBoundary = ancestors[ancestors.length - 1] ?? path.resolve(options.workspacePath);

    for (const dir of ancestors) {
      roots.push(
        { tool: 'antigravity', scope: 'workspace', rootPath: path.join(dir, '.agents', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary, isNativeDir: true },
        { tool: 'antigravity', scope: 'workspace', rootPath: path.join(dir, '.agent', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary, isNativeDir: true },
        { tool: 'claude', scope: 'workspace', rootPath: path.join(dir, '.claude', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'claude', scope: 'workspace', rootPath: path.join(dir, '.claude', 'commands'), mode: 'single-files', format: 'claude-command', fileExtensions: ['.md'], maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'codex', scope: 'workspace', rootPath: path.join(dir, '.codex', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'cursor', scope: 'workspace', rootPath: path.join(dir, '.cursor', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'cursor', scope: 'workspace', rootPath: path.join(dir, '.cursor', 'rules'), mode: 'single-files', format: 'cursor-mdc', fileExtensions: ['.mdc'], maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'windsurf', scope: 'workspace', rootPath: path.join(dir, '.windsurf', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'windsurf', scope: 'workspace', rootPath: path.join(dir, '.windsurf', 'workflows'), mode: 'single-files', format: 'windsurf-workflow', fileExtensions: ['.md'], maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'opencode', scope: 'workspace', rootPath: path.join(dir, '.opencode', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'copilot', scope: 'workspace', rootPath: path.join(dir, '.github', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'cline', scope: 'workspace', rootPath: path.join(dir, '.cline', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
        { tool: 'roo', scope: 'workspace', rootPath: path.join(dir, '.roo', 'skills'), mode: 'skills-tree', maxDepth: 2, boundaryDir: repoTopBoundary },
      );

      // Layer 3: Workspace skills.json pointer tracing (strictly bounded inside repoTopBoundary, NOT native dir)
      const wsSkillsJson = path.join(dir, '.agents', 'skills.json');
      for (const p of readDeclaredSkillJsonPaths(wsSkillsJson, dir, homeDir, repoTopBoundary)) {
        roots.push({
          tool: 'antigravity',
          scope: 'workspace',
          rootPath: p,
          mode: 'skills-tree',
          maxDepth: 2,
          boundaryDir: repoTopBoundary,
          isNativeDir: false,
        });
      }
    }
  }

  // Layer 3: Global skills.json pointer tracing (NOT native dir)
  const globalSkillsJson = path.join(geminiHome, 'config', 'skills.json');
  for (const p of readDeclaredSkillJsonPaths(globalSkillsJson, path.join(geminiHome, 'config'), homeDir)) {
    roots.push({
      tool: 'antigravity',
      scope: 'global',
      rootPath: p,
      mode: 'skills-tree',
      maxDepth: 2,
      isNativeDir: false,
    });
  }

  // WSL cross-side detection
  if (options.includeWsl !== false) {
    for (const winHome of detectWslWindowsHomes()) {
      roots.push(
        { tool: 'cursor', scope: 'global', rootPath: path.join(winHome, '.cursor', 'skills'), mode: 'skills-tree', maxDepth: 2 },
        { tool: 'claude', scope: 'global', rootPath: path.join(winHome, '.claude', 'skills'), mode: 'skills-tree', maxDepth: 2 },
        { tool: 'codex', scope: 'global', rootPath: path.join(winHome, '.codex', 'skills'), mode: 'skills-tree', maxDepth: 2 },
        { tool: 'windsurf', scope: 'global', rootPath: path.join(winHome, '.codeium', 'windsurf', 'skills'), mode: 'skills-tree', maxDepth: 2 },
      );
    }
  }

  // Layer 4a: User-defined custom roots
  for (const custom of options.customRoots ?? []) {
    const resolved = path.resolve(expandHome(custom, homeDir));
    roots.push({
      tool: 'custom',
      scope: 'custom',
      rootPath: resolved,
      mode: 'nested-scan',
      maxDepth: 4,
    });
  }

  // Layer 4b: Heuristic unknown AI tool discovery in ~/.* and ~/.config/*
  if (options.includeHeuristic !== false) {
    try {
      for (const entry of fs.readdirSync(homeDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('.')) continue;
        if (KNOWN_HIDDEN_ROOTS.has(entry.name)) continue;
        const skillsCandidate = path.join(homeDir, entry.name, 'skills');
        if (fs.existsSync(skillsCandidate)) {
          const toolName = entry.name.replace(/^\./, '');
          roots.push({
            tool: `discovered:${toolName}`,
            scope: 'global',
            rootPath: skillsCandidate,
            mode: 'skills-tree',
            maxDepth: 2,
          });
        }
      }
    } catch {
      // ignore
    }

    if (fs.existsSync(xdgConfig)) {
      try {
        for (const entry of fs.readdirSync(xdgConfig, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          if (entry.name === 'opencode' || entry.name === 'agents') continue;
          const skillsCandidate = path.join(xdgConfig, entry.name, 'skills');
          if (fs.existsSync(skillsCandidate)) {
            roots.push({
              tool: `discovered:${entry.name}`,
              scope: 'global',
              rootPath: skillsCandidate,
              mode: 'skills-tree',
              maxDepth: 2,
            });
          }
        }
      } catch {
        // ignore
      }
    }
  }

  const dedup = new Map<string, SourceRootSpec>();
  for (const r of roots) {
    const key = `${r.tool}|${r.scope}|${path.resolve(r.rootPath)}|${r.mode}|${r.format ?? ''}|${Boolean(r.isNativeDir)}`;
    if (!dedup.has(key)) {
      dedup.set(key, r);
    }
  }
  return Array.from(dedup.values());
}
