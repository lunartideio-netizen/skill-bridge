import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ManagedSkillEntry,
  PresetConfig,
  SkillRecord,
  SkillScope,
} from './types.js';
import {
  expandHome,
  isPathInside,
  isSamePath,
  resolveGeminiHome,
  safeAtomicWrite,
  safeReadJsonWithBackup,
  sha256,
  withFileLock,
} from './fs-safe.js';
import {
  prepareSkillMount,
  prepareWorkspaceLocalCopy,
  sanitizeSkillName,
} from './adapter.js';

export interface BridgeState {
  version: 1;
  customRoots: string[];
  presets: PresetConfig[];
  mountedGlobal: Record<string, ManagedSkillEntry>;
  mountedWorkspaces: Record<string, Record<string, ManagedSkillEntry>>;
  descriptionOverrides?: Record<string, string>;
}

interface SkillsJsonSchema {
  inherits?: Array<{ path: string; include_only?: string[]; exclude?: string[] }>;
  entries?: Array<{ path: string; include_only?: string[]; exclude?: string[] }>;
  [key: string]: unknown;
}

export interface MounterOptions {
  dataDir: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

function emptyState(): BridgeState {
  return {
    version: 1,
    customRoots: [],
    presets: [],
    mountedGlobal: {},
    mountedWorkspaces: {},
    descriptionOverrides: {},
  };
}

export class SkillMounter {
  private readonly dataDir: string;
  private readonly homeDir: string;
  private readonly geminiHome: string;
  private readonly lockPath: string;
  private readonly statePath: string;
  private readonly adaptedRoot: string;
  private readonly backupDir: string;

  constructor(options: MounterOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.homeDir = options.homeDir ?? os.homedir();
    this.geminiHome = resolveGeminiHome(this.homeDir, options.env);
    this.lockPath = path.join(this.dataDir, 'skill-bridge.lock');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.adaptedRoot = path.join(this.dataDir, 'adapted');
    this.backupDir = path.join(this.dataDir, 'backups');
  }

  getAdaptedRoot(): string {
    return this.adaptedRoot;
  }

  getGlobalSkillsJsonPath(): string {
    return path.join(this.geminiHome, 'config', 'skills.json');
  }

  getWorkspaceSkillsJsonPath(workspacePath: string): string {
    return path.join(path.resolve(workspacePath), '.agents', 'skills.json');
  }

  private getManagedChildPath(scope: SkillScope, workspacePath?: string | null): string {
    if (scope === 'global') {
      return path.join(this.dataDir, 'active-global-skills.json');
    }
    return path.join(path.resolve(workspacePath ?? ''), '.agents', '.skill-bridge-cache', 'active-ws-skills.json');
  }

  loadState(): BridgeState {
    const parsed = safeReadJsonWithBackup<Partial<BridgeState>>(this.statePath, {
      backupDir: this.backupDir,
      fallback: () => emptyState(),
      validate: (v): v is Partial<BridgeState> => Boolean(v && typeof v === 'object' && !Array.isArray(v)),
    });
    return {
      version: 1,
      customRoots: Array.isArray(parsed.customRoots) ? parsed.customRoots : [],
      presets: Array.isArray(parsed.presets) ? parsed.presets : [],
      mountedGlobal:
        parsed.mountedGlobal && typeof parsed.mountedGlobal === 'object' ? parsed.mountedGlobal : {},
      mountedWorkspaces:
        parsed.mountedWorkspaces && typeof parsed.mountedWorkspaces === 'object'
          ? parsed.mountedWorkspaces
          : {},
      descriptionOverrides:
        parsed.descriptionOverrides && typeof parsed.descriptionOverrides === 'object'
          ? parsed.descriptionOverrides
          : {},
    };
  }

  /**
   * Self-heals stale/deleted mount entries whose disk directory vanished externally,
   * preventing dangling paths in `active-*-skills.json` and `skills.json`.
   */
  reconcileGhostMounts(workspacePath?: string | null): boolean {
    const state = this.loadState();
    let dirty = false;

    for (const [id, entry] of Object.entries(state.mountedGlobal)) {
      if (!entry?.mountPath || !fs.existsSync(entry.mountPath)) {
        delete state.mountedGlobal[id];
        dirty = true;
      }
    }

    if (workspacePath) {
      const wsKey = path.resolve(workspacePath);
      const wsMap = state.mountedWorkspaces[wsKey];
      if (wsMap) {
        let wsDirty = false;
        for (const [id, entry] of Object.entries(wsMap)) {
          if (!entry?.mountPath || !fs.existsSync(entry.mountPath)) {
            delete wsMap[id];
            wsDirty = true;
            dirty = true;
          }
        }
        if (wsDirty) {
          const wsChild = this.getManagedChildPath('workspace', workspacePath);
          const wsTarget = this.getWorkspaceSkillsJsonPath(workspacePath);
          this.writeManagedChildJson(wsChild, wsMap);
          if (Object.keys(wsMap).length === 0) {
            this.detachInheritsLink(wsTarget, wsChild);
          }
        }
      }
    }

    if (dirty) {
      const glChild = this.getManagedChildPath('global');
      const glTarget = this.getGlobalSkillsJsonPath();
      this.writeManagedChildJson(glChild, state.mountedGlobal);
      if (Object.keys(state.mountedGlobal).length === 0) {
        this.detachInheritsLink(glTarget, glChild);
      }
      this.saveState(state);
    }
    return dirty;
  }

  private saveState(state: BridgeState): void {
    safeAtomicWrite(this.statePath, JSON.stringify(state, null, 2) + '\n', {
      backupDir: this.backupDir,
    });
  }

  getActiveIds(scope: SkillScope, workspacePath?: string | null): Set<string> {
    const state = this.loadState();
    if (scope === 'global') {
      return new Set(Object.keys(state.mountedGlobal));
    }
    if (!workspacePath) return new Set();
    const wsKey = path.resolve(workspacePath);
    return new Set(Object.keys(state.mountedWorkspaces[wsKey] ?? {}));
  }

  getMountedEntries(scope: SkillScope, workspacePath?: string | null): Record<string, ManagedSkillEntry> {
    const state = this.loadState();
    if (scope === 'global') return state.mountedGlobal;
    if (!workspacePath) return {};
    return state.mountedWorkspaces[path.resolve(workspacePath)] ?? {};
  }

  private writeManagedChildJson(
    childPath: string,
    mountedMap: Record<string, ManagedSkillEntry>,
  ): void {
    const byParent = new Map<string, Set<string>>();
    for (const entry of Object.values(mountedMap)) {
      const parentDir = path.dirname(entry.mountPath);
      const folderName = path.basename(entry.mountPath);
      let set = byParent.get(parentDir);
      if (!set) {
        set = new Set<string>();
        byParent.set(parentDir, set);
      }
      set.add(folderName);
    }

    const entries = Array.from(byParent.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dirPath, names]) => ({
        path: dirPath,
        include_only: Array.from(names).sort(),
      }));

    const payload: SkillsJsonSchema = { entries };
    safeAtomicWrite(childPath, JSON.stringify(payload, null, 2) + '\n');
  }

  private parseTargetSkillsJsonOrThrow(targetSkillsJsonPath: string): SkillsJsonSchema {
    if (!fs.existsSync(targetSkillsJsonPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(targetSkillsJsonPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root JSON value must be an object');
      }
      return parsed as SkillsJsonSchema;
    } catch (err) {
      throw new Error(
        `Refusing to modify malformed JSON at ${targetSkillsJsonPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private ensureInheritsLinked(targetSkillsJsonPath: string, childPath: string): void {
    const doc = this.parseTargetSkillsJsonOrThrow(targetSkillsJsonPath);
    const inherits = Array.isArray(doc.inherits) ? [...doc.inherits] : [];
    const normalizedChild = path.resolve(childPath);
    const alreadyLinked = inherits.some(
      (item) => item && typeof item.path === 'string' && isSamePath(item.path, normalizedChild),
    );

    if (!alreadyLinked) {
      inherits.push({ path: normalizedChild });
      doc.inherits = inherits;
      safeAtomicWrite(targetSkillsJsonPath, JSON.stringify(doc, null, 2) + '\n', {
        backupDir: this.backupDir,
      });
    } else {
      try {
        const now = new Date();
        fs.utimesSync(targetSkillsJsonPath, now, now);
      } catch {
        // ignore
      }
    }
  }

  private detachInheritsLink(targetSkillsJsonPath: string, childPath: string): boolean {
    if (!fs.existsSync(targetSkillsJsonPath)) return false;
    let doc: SkillsJsonSchema;
    try {
      doc = JSON.parse(fs.readFileSync(targetSkillsJsonPath, 'utf8')) as SkillsJsonSchema;
    } catch {
      return false;
    }
    if (!Array.isArray(doc.inherits)) return false;

    const normalizedChild = path.resolve(childPath);
    const filtered = doc.inherits.filter(
      (item) => !(item && typeof item.path === 'string' && isSamePath(item.path, normalizedChild)),
    );
    if (filtered.length === doc.inherits.length) return false;

    if (filtered.length > 0) {
      doc.inherits = filtered;
    } else {
      delete doc.inherits;
    }
    safeAtomicWrite(targetSkillsJsonPath, JSON.stringify(doc, null, 2) + '\n', {
      backupDir: this.backupDir,
    });
    return true;
  }

  private applyMountMutationLocked(
    state: BridgeState,
    params: {
      skills: SkillRecord[];
      enableIds: string[];
      disableIds: string[];
      scope: SkillScope;
      workspacePath?: string | null;
      aliasOnShadow?: boolean;
    },
  ): {
    mountedCount: number;
    added: ManagedSkillEntry[];
    removed: string[];
    targetSkillsJson: string;
  } {
    const wsKey = params.workspacePath ? path.resolve(params.workspacePath) : '';
    const targetSkillsJson =
      params.scope === 'global'
        ? this.getGlobalSkillsJsonPath()
        : this.getWorkspaceSkillsJsonPath(params.workspacePath!);

    // Validate target JSON BEFORE mutating childPath or state (prevents desync)
    this.parseTargetSkillsJsonOrThrow(targetSkillsJson);

    const map: Record<string, ManagedSkillEntry> =
      params.scope === 'global'
        ? { ...state.mountedGlobal }
        : { ...(state.mountedWorkspaces[wsKey] ?? {}) };

    const byId = new Map(params.skills.map((s) => [s.canonicalId, s]));
    const added: ManagedSkillEntry[] = [];
    const removed: string[] = [];

    for (const id of params.disableIds) {
      if (id in map) {
        delete map[id];
        removed.push(id);
      }
    }

    const usedMountNames = new Set(
      Object.values(map).map((m) => path.basename(m.mountPath).toLowerCase()),
    );
    // Also track adapted names already used across OTHER scopes to prevent disk overwrites in adaptedRoot
    const crossScopeAdaptedOwners = new Map<string, string>();
    for (const [id, entry] of Object.entries(state.mountedGlobal)) {
      if (entry.mode === 'adapted') crossScopeAdaptedOwners.set(path.basename(entry.mountPath).toLowerCase(), id);
    }
    for (const wsMap of Object.values(state.mountedWorkspaces)) {
      for (const [id, entry] of Object.entries(wsMap)) {
        if (entry.mode === 'adapted') crossScopeAdaptedOwners.set(path.basename(entry.mountPath).toLowerCase(), id);
      }
    }

    for (const id of params.enableIds) {
      const skill = byId.get(id);
      if (!skill) continue;
      if (params.scope === 'global' && (skill.mountMode === 'native-global' || skill.mountMode === 'plugin')) continue;
      if (params.scope === 'workspace' && skill.mountMode === 'native-workspace') continue;

      let forceAlias: string | undefined;
      const sanitizedBase = sanitizeSkillName(skill.name, skill.canonicalId).toLowerCase();
      const collidesInMounted = usedMountNames.has(sanitizedBase) && !(id in map);
      const crossOwner = crossScopeAdaptedOwners.get(sanitizedBase);
      const collidesAcrossScopes = crossOwner !== undefined && crossOwner !== id;

      if ((params.aliasOnShadow && skill.shadowedBy) || collidesInMounted || collidesAcrossScopes) {
        const primaryTool = (skill.sourceRefs[0]?.tool ?? 'ext').replace(/^discovered:/, '');
        forceAlias = `${primaryTool}--${skill.name}`;
        const candidateSan = sanitizeSkillName(forceAlias, skill.canonicalId).toLowerCase();
        const owner2 = crossScopeAdaptedOwners.get(candidateSan);
        if (usedMountNames.has(candidateSan) || (owner2 && owner2 !== id)) {
          forceAlias = `${forceAlias}-${skill.canonicalId.slice(0, 6)}`;
        }
      }

      const descriptionOverride = state.descriptionOverrides?.[id];
      const prepared =
        params.scope === 'workspace' && params.workspacePath && !isPathInside(skill.canonicalPath, params.workspacePath)
          ? prepareWorkspaceLocalCopy(
              skill,
              path.join(path.resolve(params.workspacePath), '.agents', '.skill-bridge-cache'),
              { forceAlias, descriptionOverride },
            )
          : prepareSkillMount(skill, this.adaptedRoot, { forceAlias, descriptionOverride });
      map[id] = prepared;
      const finalFolder = path.basename(prepared.mountPath).toLowerCase();
      usedMountNames.add(finalFolder);
      if (prepared.mode === 'adapted') crossScopeAdaptedOwners.set(finalFolder, id);
      added.push(prepared);
    }

    if (params.scope === 'global') {
      state.mountedGlobal = map;
    } else {
      state.mountedWorkspaces[wsKey] = map;
    }

    const childPath = this.getManagedChildPath(params.scope, params.workspacePath);
    this.writeManagedChildJson(childPath, map);
    if (Object.keys(map).length > 0) {
      this.ensureInheritsLinked(targetSkillsJson, childPath);
    } else {
      this.detachInheritsLink(targetSkillsJson, childPath);
    }

    this.saveState(state);

    return {
      mountedCount: Object.keys(map).length,
      added,
      removed,
      targetSkillsJson,
    };
  }

  async setSkillsMounted(params: {
    skills: SkillRecord[];
    enableIds?: string[];
    disableIds?: string[];
    scope: SkillScope;
    workspacePath?: string | null;
    aliasOnShadow?: boolean;
  }): Promise<{
    mountedCount: number;
    added: ManagedSkillEntry[];
    removed: string[];
    targetSkillsJson: string;
  }> {
    if (params.scope === 'workspace' && !params.workspacePath) {
      throw new Error('workspacePath is required when scope is "workspace"');
    }

    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      return this.applyMountMutationLocked(state, {
        skills: params.skills,
        enableIds: params.enableIds ?? [],
        disableIds: params.disableIds ?? [],
        scope: params.scope,
        workspacePath: params.workspacePath,
        aliasOnShadow: params.aliasOnShadow,
      });
    });
  }

  async detachScope(scope: SkillScope, workspacePath?: string | null): Promise<{
    detached: boolean;
    targetSkillsJson: string;
  }> {
    if (scope === 'workspace' && !workspacePath) {
      throw new Error('workspacePath is required when scope is "workspace"');
    }
    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      const childPath = this.getManagedChildPath(scope, workspacePath);
      const targetSkillsJson =
        scope === 'global'
          ? this.getGlobalSkillsJsonPath()
          : this.getWorkspaceSkillsJsonPath(workspacePath!);

      const detached = this.detachInheritsLink(targetSkillsJson, childPath);
      try {
        if (fs.existsSync(childPath)) fs.unlinkSync(childPath);
        if (scope === 'workspace' && workspacePath) {
          const wsCacheDir = path.join(path.resolve(workspacePath), '.agents', '.skill-bridge-cache');
          if (fs.existsSync(wsCacheDir)) fs.rmSync(wsCacheDir, { recursive: true, force: true });
        }
      } catch {
        // ignore
      }
      if (scope === 'global') {
        state.mountedGlobal = {};
      } else if (workspacePath) {
        delete state.mountedWorkspaces[path.resolve(workspacePath)];
      }
      this.saveState(state);
      return { detached, targetSkillsJson };
    });
  }

  async savePreset(preset: Omit<PresetConfig, 'updatedAt'>): Promise<PresetConfig> {
    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      const full: PresetConfig = {
        ...preset,
        updatedAt: new Date().toISOString(),
      };
      const idx = state.presets.findIndex((p) => p.id === full.id);
      if (idx >= 0) state.presets[idx] = full;
      else state.presets.push(full);
      this.saveState(state);
      return full;
    });
  }

  async deletePreset(presetId: string): Promise<boolean> {
    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      const before = state.presets.length;
      state.presets = state.presets.filter((p) => p.id !== presetId);
      if (state.presets.length === before) return false;
      this.saveState(state);
      return true;
    });
  }

  async applyPreset(params: {
    presetId: string;
    skills: SkillRecord[];
    workspacePath?: string | null;
    blockedSkillIds?: Set<string>;
  }): Promise<{ preset: PresetConfig; mountedCount: number; targetSkillsJson: string }> {
    // Acquire file lock BEFORE reading state/activeIds (eliminates TOCTOU)
    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      const preset = state.presets.find((p) => p.id === params.presetId);
      if (!preset) {
        throw new Error(`Preset not found: ${params.presetId}`);
      }
      if (preset.scope === 'workspace' && !params.workspacePath) {
        throw new Error('workspacePath is required to apply a workspace-scoped preset');
      }
      if (params.blockedSkillIds && params.blockedSkillIds.size > 0) {
        const blocked = preset.skillIds.filter((id) => params.blockedSkillIds!.has(id));
        if (blocked.length > 0) {
          throw new Error(
            `Preset "${preset.name}" contains SECURITY_HIGH skill(s): ${blocked.join(', ')}. Inspect and unblock them individually first.`,
          );
        }
      }

      const wsKey = params.workspacePath ? path.resolve(params.workspacePath) : '';
      const currentActive = Object.keys(
        preset.scope === 'global' ? state.mountedGlobal : (state.mountedWorkspaces[wsKey] ?? {}),
      );

      const res = this.applyMountMutationLocked(state, {
        skills: params.skills,
        disableIds: currentActive.filter((id) => !preset.skillIds.includes(id)),
        enableIds: preset.skillIds,
        scope: preset.scope,
        workspacePath: params.workspacePath,
        aliasOnShadow: true,
      });
      return {
        preset,
        mountedCount: res.mountedCount,
        targetSkillsJson: res.targetSkillsJson,
      };
    });
  }

  async setDescriptionOverride(params: {
    skill: SkillRecord;
    description: string;
    scope?: SkillScope;
    workspacePath?: string | null;
  }): Promise<{ adaptedSkillFile: string; targetSkillsJson: string }> {
    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      const overrides = { ...(state.descriptionOverrides ?? {}) };
      overrides[params.skill.canonicalId] = params.description.trim();
      state.descriptionOverrides = overrides;
      this.saveState(state);

      const scope: SkillScope = params.scope ?? 'global';
      const prepared =
        scope === 'workspace' && params.workspacePath && !isPathInside(params.skill.canonicalPath, params.workspacePath)
          ? prepareWorkspaceLocalCopy(
              params.skill,
              path.join(path.resolve(params.workspacePath), '.agents', '.skill-bridge-cache'),
              { descriptionOverride: params.description },
            )
          : prepareSkillMount(params.skill, this.adaptedRoot, {
              descriptionOverride: params.description,
            });

      const res = this.applyMountMutationLocked(state, {
        skills: [params.skill],
        enableIds: [params.skill.canonicalId],
        disableIds: [],
        scope,
        workspacePath: params.workspacePath,
        aliasOnShadow: true,
      });

      return {
        adaptedSkillFile: path.join(prepared.mountPath, 'SKILL.md'),
        targetSkillsJson: res.targetSkillsJson,
      };
    });
  }

  async setCustomRoots(customRoots: string[]): Promise<string[]> {
    return withFileLock(this.lockPath, () => {
      const state = this.loadState();
      const validated: string[] = [];
      for (const raw of customRoots) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const resolved = path.resolve(expandHome(trimmed, this.homeDir));
        // Reject filesystem root or homeDir itself to prevent unbounded disk scan DoS
        if (path.dirname(resolved) === resolved || isSamePath(resolved, this.homeDir)) {
          throw new Error(`Refusing overly broad custom root: "${trimmed}". Pick a specific skills directory.`);
        }
        if (!validated.includes(trimmed)) {
          validated.push(trimmed);
        }
      }
      state.customRoots = validated;
      this.saveState(state);
      return validated;
    });
  }
}
