import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AiToolId,
  AuditIssue,
  AuditSummary,
  ScanResult,
  SkillRecord,
  SkillScope,
} from '../core/types.js';
import {
  discoverSkills,
  invalidateDisabledPluginsCache,
  recommendForWorkspace,
  searchSkills,
} from '../core/discovery.js';
import {
  buildAdaptedSkillMarkdown,
  buildOnDemandLoadPayload,
  needsAdaptation,
} from '../core/adapter.js';
import { auditSkills } from '../core/auditor.js';
import { SkillMounter } from '../core/mounter.js';
import {
  applyVaultMigration,
  planVaultMigration,
  rollbackVaultBatch,
} from '../core/vault.js';
import { SkillEvaluator } from '../core/evaluator.js';
import { isSamePath, safeReadText } from '../core/fs-safe.js';
import type { AutoPilotConfig, EvalMode, SkillPackSchema, SyncTargetTool } from '../core/types.js';
import { TelemetryStore } from '../core/telemetry.js';
import { AutoPilotStore } from '../core/autopilot.js';
import { SkillHubSync } from '../core/hub-sync.js';
import { estimateTokens } from '../core/parser.js';
import {
  generateOptimizationCandidate,
} from '../core/optimizer.js';
import { computeLineDiff } from '../core/diff.js';
import {
  buildLockfile,
  exportSkillPack,
  resolveSkillPackImport,
  verifyLockfile,
  writeLockfile,
} from '../core/lockfile.js';
import { SkillDirectoryWatcher } from './watcher.js';

export const APP_RESOURCE_URI = 'ui://skill-bridge/app.html';

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface ServerContextOptions {
  dataDir: string;
  homeDir?: string;
  defaultWorkspace?: string | null;
  vaultRoot?: string;
  env?: NodeJS.ProcessEnv;
}

export interface CompactSkillSummary {
  id: string;
  name: string;
  description: string;
  category: string;
  format: string;
  tools: AiToolId[];
  mountMode: string;
  enabledGlobal: boolean;
  enabledWorkspace: boolean;
  tokens: number;
  hasScripts: boolean;
  shadowedLevel: number | null;
  parseError: string | null;
  risk: 'critical' | 'warn' | 'safe';
  issueCodes: string[];
  canonicalPath: string;
  installedAtMs: number;
  installedAt: string;
  updatedAt: string;
  permissions: string[];
  kind: string;
  useCount: number;
  lastUsedAt: string;
  divergentCount: number;
  contentHash: string;
  pluginName?: string;
}

export class SkillBridgeService {
  readonly dataDir: string;
  readonly homeDir: string;
  readonly vaultRoot?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly mounter: SkillMounter;
  readonly evaluator: SkillEvaluator;
  readonly telemetry: TelemetryStore;
  readonly autopilot: AutoPilotStore;
  readonly hubSync: SkillHubSync;
  readonly watcher: SkillDirectoryWatcher;

  private defaultWorkspace: string | null;
  private cachedScan: ScanResult | null = null;
  private cachedAudit: AuditSummary | null = null;
  private lastScanAt = 0;

  constructor(options: ServerContextOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.homeDir = options.homeDir ?? os.homedir();
    this.vaultRoot = options.vaultRoot;
    this.env = options.env ?? process.env;
    this.defaultWorkspace = options.defaultWorkspace ?? null;
    this.mounter = new SkillMounter({
      dataDir: this.dataDir,
      homeDir: this.homeDir,
      env: this.env,
    });
    this.evaluator = new SkillEvaluator({
      dataDir: this.dataDir,
      adaptedRoot: this.mounter.getAdaptedRoot(),
    });
    this.telemetry = new TelemetryStore(this.homeDir, this.env, this.vaultRoot);
    this.autopilot = new AutoPilotStore(this.homeDir, this.env, this.vaultRoot);
    this.hubSync = new SkillHubSync(this.homeDir, this.env, this.vaultRoot);
    this.watcher = new SkillDirectoryWatcher(() => {
      this.invalidateCache();
    });
  }

  getScan(workspacePath?: string | null, forceRefresh = false): {
    scan: ScanResult;
    audit: AuditSummary;
  } {
    const ws = workspacePath ?? this.defaultWorkspace;
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cachedScan &&
      this.cachedAudit &&
      this.cachedScan.workspacePath === ws &&
      now - this.lastScanAt < 5000
    ) {
      return {
        scan: {
          ...this.cachedScan,
          diagnostics: { ...this.cachedScan.diagnostics, cached: true },
        },
        audit: this.cachedAudit,
      };
    }

    // Auto-heal ghost mounts whose disk directories vanished externally
    this.mounter.reconcileGhostMounts(ws);
    const state = this.mounter.loadState();
    const extraRoots = [...state.customRoots];
    if (this.vaultRoot) {
      extraRoots.push(path.join(this.vaultRoot, 'hub'));
    }
    const scan = discoverSkills({
      homeDir: this.homeDir,
      workspacePath: ws,
      customRoots: extraRoots,
      activeGlobalIds: this.mounter.getActiveIds('global'),
      activeWorkspaceIds: this.mounter.getActiveIds('workspace', ws),
      mountedGlobalEntries: this.mounter.getMountedEntries('global'),
      mountedWorkspaceEntries: this.mounter.getMountedEntries('workspace', ws),
      excludePaths: [this.mounter.getAdaptedRoot()],
      env: this.env,
    });

    // Reflect any non-invasive optimized descriptions in discovered records & token counts
    if (state.descriptionOverrides) {
      for (const s of scan.skills) {
        const ov = state.descriptionOverrides[s.canonicalId];
        if (ov) {
          s.description = ov;
          s.estimatedTokens = estimateTokens(`${s.name}: ${ov}`);
        }
      }
    }

    const audit = auditSkills(scan.skills, {
      brokenSymlinks: scan.diagnostics.brokenSymlinks,
      conflictScope: scan.skills.length > 400 ? 'active-only' : 'all',
    });

    this.cachedScan = scan;
    this.cachedAudit = audit;
    this.lastScanAt = now;
    if (this.watcher.getStatus().watchingCount === 0 && scan.diagnostics.scannedRoots.length > 0) {
      this.watcher.watchRoots(scan.diagnostics.scannedRoots);
    }
    return { scan, audit };
  }

  getDefaultWorkspace(): string | null {
    return this.defaultWorkspace;
  }

  invalidateCache(): void {
    this.cachedScan = null;
    this.cachedAudit = null;
    this.lastScanAt = 0;
  }

  private toCompactList(skills: SkillRecord[], issues: AuditIssue[]): CompactSkillSummary[] {
    const issuesBySkill = new Map<string, AuditIssue[]>();
    for (const iss of issues) {
      let arr = issuesBySkill.get(iss.skillId);
      if (!arr) {
        arr = [];
        issuesBySkill.set(iss.skillId, arr);
      }
      arr.push(iss);
    }
    const usage = this.telemetry.getUsageMap();

    return skills.map((s) => {
      const list = issuesBySkill.get(s.canonicalId) ?? [];
      const hasCrit = list.some((i) => i.code === 'SECURITY_HIGH');
      const hasWarn = list.some((i) => i.severity === 'warn' || i.severity === 'error');
      const tools = Array.from(new Set(s.sourceRefs.map((r) => r.tool)));
      const u = usage[s.canonicalId];
      return {
        id: s.canonicalId,
        name: s.name,
        description: s.description.length > 160 ? `${s.description.slice(0, 157)}...` : s.description,
        category: s.category,
        format: s.format,
        tools,
        mountMode: s.mountMode,
        enabledGlobal: s.enabledGlobal,
        enabledWorkspace: s.enabledWorkspace,
        tokens: s.estimatedTokens,
        hasScripts: s.hasScripts,
        shadowedLevel: s.shadowedBy?.level ?? null,
        parseError: s.parseError,
        risk: hasCrit ? 'critical' : hasWarn ? 'warn' : 'safe',
        issueCodes: Array.from(new Set(list.map((i) => i.code))),
        canonicalPath: s.canonicalPath,
        installedAtMs: s.installedAtMs,
        installedAt: s.installedAtMs > 0 ? new Date(s.installedAtMs).toISOString().slice(0, 10) : '',
        updatedAt: s.mtimeMs > 0 ? new Date(s.mtimeMs).toISOString().slice(0, 10) : '',
        permissions: s.permissions ?? ['read'],
        kind: s.kind ?? 'skill',
        useCount: u ? u.borrowCount + u.mountCount : 0,
        lastUsedAt: u?.lastUsedAt ? u.lastUsedAt.slice(0, 10) : '',
        divergentCount: s.divergentCopies?.length ?? 0,
        contentHash: s.contentHash?.slice(0, 12) ?? '',
        pluginName: s.pluginName,
      };
    });
  }

  buildHubPayload(workspacePath?: string | null, forceRefresh = false) {
    const { scan, audit } = this.getScan(workspacePath, forceRefresh);
    const state = this.mounter.loadState();
    const rec = recommendForWorkspace(scan.skills, scan.workspacePath);
    const vaultPlan = planVaultMigration({
      homeDir: this.homeDir,
      env: this.env,
      vaultRoot: this.vaultRoot,
    });

    const compactSkills = this.toCompactList(scan.skills, audit.issues);
    const toolCounts: Record<string, number> = {};
    const pluginAgg = new Map<string, { name: string; enabled: boolean; skillCount: number; estimatedTokens: number; isSelf: boolean }>();
    for (const s of compactSkills) {
      for (const t of s.tools) {
        toolCounts[t] = (toolCounts[t] ?? 0) + 1;
      }
      if (s.pluginName) {
        const prev = pluginAgg.get(s.pluginName) ?? {
          name: s.pluginName,
          enabled: s.enabledGlobal,
          skillCount: 0,
          estimatedTokens: 0,
          isSelf: s.pluginName.toLowerCase() === 'skill-bridge',
        };
        prev.skillCount += 1;
        prev.estimatedTokens += s.tokens;
        if (s.enabledGlobal) prev.enabled = true;
        pluginAgg.set(s.pluginName, prev);
      }
    }
    const plugins = Array.from(pluginAgg.values()).sort(
      (a, b) => Number(b.enabled) - Number(a.enabled) || b.skillCount - a.skillCount || a.name.localeCompare(b.name),
    );

    return {
      workspacePath: scan.workspacePath,
      summary: {
        totalSkills: audit.totalSkills,
        activeGlobalCount: audit.activeGlobalCount,
        activeWorkspaceCount: audit.activeWorkspaceCount,
        activeEstimatedTokens: audit.activeEstimatedTokens,
        budgetLimitTokens: audit.budgetLimitTokens,
        budgetPercent: audit.budgetPercent,
        nativeGlobalDirCount: audit.nativeGlobalDirCount,
        nativeGlobalOverloaded: audit.nativeGlobalOverloaded,
        countsBySeverity: audit.countsBySeverity,
        toolCounts,
      },
      recommendation: rec,
      conflictSuggestions: audit.conflictSuggestions.slice(0, 20),
      presets: state.presets,
      customRoots: state.customRoots,
      vaultSummary: {
        sourceDir: vaultPlan.sourceDir,
        vaultRoot: vaultPlan.vaultRoot,
        totalCount: vaultPlan.totalCount,
        archivableCount: vaultPlan.archivableCount,
        protectedCount: vaultPlan.protectedCount,
        symlinkCount: vaultPlan.symlinkCount,
        directoryCount: vaultPlan.directoryCount,
        estimatedTokens: vaultPlan.estimatedTokens,
        directories: vaultPlan.directories.map((d) => ({
          sourceDir: d.sourceDir,
          label: d.label,
          totalCount: d.totalCount,
          archivableCount: d.archivableCount,
          protectedCount: d.protectedCount,
          symlinkCount: d.symlinkCount,
          directoryCount: d.directoryCount,
          estimatedTokens: d.estimatedTokens,
          protectedItems: d.items
            .filter((i) => i.protectedBy && i.protectedBy.length > 0)
            .map((i) => ({ name: i.name, protectedBy: i.protectedBy! })),
        })),
        existingBatches: vaultPlan.existingBatches,
      },
      diagnostics: {
        scannedRootCount: scan.diagnostics.scannedRoots.length,
        scannedRoots: scan.diagnostics.scannedRoots,
        skippedCount: scan.diagnostics.skippedPaths.length,
        brokenSymlinks: scan.diagnostics.brokenSymlinks.slice(0, 30),
        parseErrors: scan.diagnostics.parseErrors.slice(0, 30),
        durationMs: scan.diagnostics.durationMs,
        cached: scan.diagnostics.cached,
      },
      evalEnv: this.evaluator.probeEnv(),
      evalHistory: this.evaluator.listHistory(10),
      tokenProbes: this.evaluator.listTokenProbes(10),
      coldSkills: this.telemetry.findColdSkills(scan.skills, 30).slice(0, 40),
      autopilot: this.autopilot.load(),
      autopilotMatch: this.autopilot.matchPreset(rec.workspaceSignals, state.presets),
      hubSyncState: this.hubSync.loadState(),
      watcher: this.watcher.getStatus(),
      plugins,
      skills: compactSkills,
    };
  }
}

export function getToolDefinitions(): ToolDefinition[] {
  const APP_ONLY = { ui: { visibility: ['app'] } };

  return [
    {
      name: 'open_skill_hub',
      title: 'Skill Bridge',
      description:
        'Open the Skill Bridge interactive dashboard (side pane / global view) showing cross-AI discovered skills, context budget, conflicts, security alerts, presets, and vault governance.',
      inputSchema: {
        type: 'object',
        properties: {
          workspacePath: { type: 'string', description: 'Optional workspace path to inspect.' },
          forceRefresh: { type: 'boolean', description: 'Force fresh disk scan bypassing short cache.' },
        },
      },
      _meta: {
        ui: { resourceUri: APP_RESOURCE_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Skill Bridge' },
            { type: 'global', title: 'Skill Bridge' },
          ],
        },
      },
    },
    {
      name: 'scan_skills',
      description:
        'Scan local AI tool directories (Claude Code, Codex, Cursor, Windsurf, OpenCode, Copilot, Cline, Roo, Trae, Kiro, Gemini CLI, Antigravity) read-only and return deduplicated skills and diagnostics.',
      inputSchema: {
        type: 'object',
        properties: {
          workspacePath: { type: 'string' },
          tool: { type: 'string', description: 'Filter by tool id (e.g. claude, codex, cursor, all).' },
          onlyActive: { type: 'boolean' },
          onlyExternal: { type: 'boolean' },
          forceRefresh: { type: 'boolean' },
          limit: { type: 'number', description: 'Max skills returned (default 50).' },
        },
      },
    },
    {
      name: 'search_skills',
      description:
        'Fuzzy-search all discovered cross-AI skills by name, description, headings, or category without mounting them to the system prompt.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search keywords (English or Chinese).' },
          tool: { type: 'string' },
          category: { type: 'string' },
          limit: { type: 'number', description: 'Max results (default 15).' },
          workspacePath: { type: 'string' },
        },
        required: ['query'],
      },
    },
    {
      name: 'load_skill_now',
      description:
        'Zero-budget on-demand borrow: load a specific skill (by canonicalId or exact name) directly into this turn with cross-tool compatibility hints, without modifying skills.json.',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: 'Canonical skill ID or exact skill name.' },
          workspacePath: { type: 'string' },
        },
        required: ['skillId'],
      },
    },
    {
      name: 'audit_skills',
      description:
        'Run L1 static audit across discovered skills: token budget usage, description overlap conflicts, priority shadowing, foreign tool refs, missing CLI deps, and security risks.',
      inputSchema: {
        type: 'object',
        properties: {
          workspacePath: { type: 'string' },
          conflictScope: { type: 'string', enum: ['active-only', 'all'] },
          forceRefresh: { type: 'boolean' },
        },
      },
    },
    {
      name: 'toggle_skills',
      description:
        'Mount or unmount specific skills non-invasively via skills.json inherits (never touches external AI source directories or config.json; SECURITY_HIGH skills are blocked here and must be inspected in UI).',
      inputSchema: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['global', 'workspace'], description: 'Target scope.' },
          enableIds: { type: 'array', items: { type: 'string' } },
          disableIds: { type: 'array', items: { type: 'string' } },
          workspacePath: { type: 'string' },
          aliasOnShadow: { type: 'boolean', description: 'Auto-prefix alias if shadowed by a native skill.' },
        },
        required: ['scope'],
      },
    },
    {
      name: 'apply_preset',
      description: 'Switch mounted skills to a saved named preset.',
      inputSchema: {
        type: 'object',
        properties: {
          presetId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['presetId'],
      },
    },
    {
      name: 'get_eval_summary',
      description: 'Read past Skill Bridge evaluation runs (L2 routing & L3 A/B ablation verdicts) without consuming quota.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max recent runs to return (default 5).' },
        },
      },
    },
    // --- Strictly App-Only Tools (Model cannot see or invoke; prevents Indirect Prompt Injection) ---
    {
      name: 'app_get_skill_detail',
      description: 'Fetch full skill content, source refs, adapted preview, and security evidence for the UI drawer.',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['skillId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_save_preset',
      description: 'Create or update a skill preset.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          scope: { type: 'string', enum: ['global', 'workspace'] },
          skillIds: { type: 'array', items: { type: 'string' } },
          autoSignals: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'name', 'scope', 'skillIds'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_delete_preset',
      description: 'Delete a saved preset.',
      inputSchema: {
        type: 'object',
        properties: { presetId: { type: 'string' } },
        required: ['presetId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_manage_custom_roots',
      description: 'Update user-configured custom skill root directories.',
      inputSchema: {
        type: 'object',
        properties: { customRoots: { type: 'array', items: { type: 'string' } } },
        required: ['customRoots'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_detach_scope',
      description: 'Cleanly remove skill-bridge inherits link from global or workspace skills.json.',
      inputSchema: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['global', 'workspace'] },
          workspacePath: { type: 'string' },
        },
        required: ['scope'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_force_enable_high_risk',
      description: 'UI-only explicit override to mount a SECURITY_HIGH flagged skill after user inspection.',
      inputSchema: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['global', 'workspace'] },
          skillId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['scope', 'skillId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_vault_plan',
      description: 'Preview Vault archival of ~/.gemini/config/skills/ without modifying any files.',
      inputSchema: {
        type: 'object',
        properties: { keepNames: { type: 'array', items: { type: 'string' } } },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_vault_apply',
      description: 'Archive archivable entries from one or all Antigravity native global dirs into independent ~/.gemini/skill-bridge-vault/ with external symlink protection and before/after budget report.',
      inputSchema: {
        type: 'object',
        properties: {
          targetDir: { type: 'string' },
          keepNames: { type: 'array', items: { type: 'string' } },
          onlyNames: { type: 'array', items: { type: 'string' } },
        },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_measure_real_tokens',
      description: 'Measure real Antigravity session input_tokens via agy -p so users can compare actual token reduction before and after Vault archiving.',
      inputSchema: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          workspacePath: { type: 'string' },
        },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_clear_token_probes',
      description: 'Delete one or all recorded real token probe entries.',
      inputSchema: {
        type: 'object',
        properties: {
          measuredAt: { type: 'string' },
        },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_vault_rollback',
      description: 'Losslessly restore a previously archived Vault batch.',
      inputSchema: {
        type: 'object',
        properties: { batchId: { type: 'string' } },
        required: ['batchId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_run_eval',
      description: 'Run L2 routing simulation (0 quota), L2 live routing, or L3 agy -p A/B ablation on 1-3 selected skills.',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['l2-sim', 'l2-llm', 'l3-ab'] },
          skillIds: { type: 'array', items: { type: 'string' } },
          customPrompt: { type: 'string' },
          model: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['mode', 'skillIds'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_get_eval_history',
      description: 'Fetch saved evaluation reports and agy CLI environment status.',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'number' } },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_delete_eval_run',
      description: 'Delete a saved evaluation run.',
      inputSchema: {
        type: 'object',
        properties: { runId: { type: 'string' } },
        required: ['runId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_optimize_description',
      description: 'Generate compressed/disambiguated description candidate with L2 routing before/after metrics.',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['skillId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_apply_optimization',
      description: 'Write optimized description into Skill Bridge adapted layer (non-invasive).',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string' },
          optimizedDescription: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['skillId', 'optimizedDescription'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_get_diff',
      description: 'Compute line diff between a skill and a divergent physical copy.',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string' },
          otherPath: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['skillId', 'otherPath'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_demote_cold_skills',
      description: 'Unmount cold/unused managed skills or archive cold native skills.',
      inputSchema: {
        type: 'object',
        properties: {
          skillIds: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string', enum: ['global', 'workspace'] },
          workspacePath: { type: 'string' },
        },
        required: ['skillIds'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_autopilot_config',
      description: 'Update Auto-Pilot enabled state and signal-to-preset rules.',
      inputSchema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          rules: { type: 'array', items: { type: 'object' } },
          applyNow: { type: 'boolean' },
          workspacePath: { type: 'string' },
        },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_hub_preview_url',
      description: 'Fetch and security-audit a remote GitHub/HTTPS SKILL.md before installing.',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_hub_install_url',
      description: 'Install a remote skill into unified Vault Hub and optionally sync to selected AI tools.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          customName: { type: 'string' },
          allowHighRisk: { type: 'boolean' },
          syncTargets: { type: 'array', items: { type: 'string' } },
          workspacePath: { type: 'string' },
        },
        required: ['url'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_hub_sync_skill',
      description: 'Sync a discovered skill to selected external AI tool directories.',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string' },
          targets: { type: 'array', items: { type: 'string' } },
          mode: { type: 'string', enum: ['symlink', 'copy'] },
          workspacePath: { type: 'string' },
        },
        required: ['skillId', 'targets'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_hub_unsync',
      description: 'Remove a Skill Bridge synced link from an external AI tool.',
      inputSchema: {
        type: 'object',
        properties: {
          recordId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['recordId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_export_skillpack',
      description: 'Export a saved preset as a portable .skillpack.json payload.',
      inputSchema: {
        type: 'object',
        properties: {
          presetId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['presetId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_import_skillpack',
      description: 'Import a .skillpack.json payload into a local preset.',
      inputSchema: {
        type: 'object',
        properties: {
          packJson: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['packJson'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_lockfile_generate',
      description: 'Generate skill-bridge.lock.json for the workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          workspacePath: { type: 'string' },
          budgetLimitTokens: { type: 'number' },
        },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_lockfile_verify',
      description: 'Verify workspace skill-bridge.lock.json against installed skills and security rules.',
      inputSchema: {
        type: 'object',
        properties: { workspacePath: { type: 'string' } },
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_watcher_status',
      description: 'Check file watcher revision for lightweight UI auto-refresh.',
      inputSchema: { type: 'object', properties: {} },
      _meta: APP_ONLY,
    },
    {
      name: 'app_toggle_native_skill',
      description: 'Archive a single native-global skill safely into independent Vault (turning it OFF).',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string' },
          workspacePath: { type: 'string' },
        },
        required: ['skillId'],
      },
      _meta: APP_ONLY,
    },
    {
      name: 'app_toggle_plugin',
      description: 'Enable or disable an installed Antigravity plugin via official agy CLI.',
      inputSchema: {
        type: 'object',
        properties: {
          pluginName: { type: 'string' },
          enable: { type: 'boolean' },
          workspacePath: { type: 'string' },
        },
        required: ['pluginName', 'enable'],
      },
      _meta: APP_ONLY,
    },
  ];
}

export async function handleToolCall(
  service: SkillBridgeService,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}> {
  const ws =
    typeof args['workspacePath'] === 'string' && args['workspacePath'].trim()
      ? args['workspacePath']
      : (service.getDefaultWorkspace() ?? undefined);

  const escapeXmlAttr = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const neutralizeDelimiter = (s: string) => s.replace(/<\/external_skill>/gi, '<\\/external_skill>');

  try {
    switch (name) {
      case 'open_skill_hub': {
        const force = Boolean(args['forceRefresh']);
        const hub = service.buildHubPayload(ws, force);
        const s = hub.summary;
        const text =
          `Skill Bridge ready: ${s.totalSkills} skills discovered across ${Object.keys(s.toolCounts).length} sources ` +
          `(Active global: ${s.activeGlobalCount}, workspace: ${s.activeWorkspaceCount}, est. ${s.activeEstimatedTokens}/${s.budgetLimitTokens} tokens [${s.budgetPercent}%], ` +
          `critical alerts: ${s.countsBySeverity.critical}, warnings: ${s.countsBySeverity.warn}).`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: hub,
        };
      }

      case 'scan_skills': {
        const force = Boolean(args['forceRefresh']);
        const { scan, audit } = service.getScan(ws, force);
        const filtered = searchSkills(scan.skills, '', {
          tool: (args['tool'] as AiToolId | 'all') ?? 'all',
          onlyActive: Boolean(args['onlyActive']),
          onlyExternal: Boolean(args['onlyExternal']),
          limit: typeof args['limit'] === 'number' ? args['limit'] : 50,
        });
        const lines = filtered.map(
          (sk) =>
            `- **${sk.name}** (\`${sk.canonicalId}\`) [${sk.sourceRefs.map((r) => r.tool).join(', ')}] — ${sk.enabledGlobal || sk.enabledWorkspace ? 'ACTIVE' : 'off'} | ~${sk.estimatedTokens}t | ${sk.description.slice(0, 100)}`,
        );
        const summary =
          `Scanned ${scan.diagnostics.scannedRoots.length} roots in ${scan.diagnostics.durationMs}ms: ` +
          `${scan.skills.length} unique skills (showing ${filtered.length}). ` +
          `Broken symlinks: ${scan.diagnostics.brokenSymlinks.length}, parse errors: ${scan.diagnostics.parseErrors.length}, ` +
          `budget: ${audit.activeEstimatedTokens}/${audit.budgetLimitTokens} tokens (${audit.budgetPercent}%).\n\n` +
          lines.join('\n');
        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: {
            total: scan.skills.length,
            shown: filtered.length,
            diagnostics: scan.diagnostics,
            skills: filtered.map((sk) => ({
              id: sk.canonicalId,
              name: sk.name,
              tools: sk.sourceRefs.map((r) => r.tool),
              active: sk.enabledGlobal || sk.enabledWorkspace,
              tokens: sk.estimatedTokens,
              description: sk.description.slice(0, 140),
            })),
          },
        };
      }

      case 'search_skills': {
        const query = String(args['query'] ?? '');
        const { scan } = service.getScan(ws, false);
        const usageMap = service.telemetry.getUsageMap();
        const usageCounts: Record<string, number> = {};
        for (const [k, v] of Object.entries(usageMap)) {
          usageCounts[k] = v.borrowCount + v.mountCount;
        }
        const hits = searchSkills(scan.skills, query, {
          tool: (args['tool'] as AiToolId | 'all') ?? 'all',
          category: typeof args['category'] === 'string' ? args['category'] : 'all',
          limit: typeof args['limit'] === 'number' ? args['limit'] : 15,
          usageCounts,
        });
        const text =
          hits.length === 0
            ? `No skills matched "${query}" across ${scan.skills.length} discovered skills.`
            : `Top ${hits.length} matches for "${query}":\n` +
              hits
                .map(
                  (sk, i) =>
                    `${i + 1}. **${sk.name}** (\`${sk.canonicalId}\`) [${sk.sourceRefs.map((r) => r.tool).join(', ')}] — ${sk.description.slice(0, 120)}`,
                )
                .join('\n');
        return {
          content: [{ type: 'text', text }],
          structuredContent: {
            query,
            matches: hits.map((sk) => ({
              id: sk.canonicalId,
              name: sk.name,
              tools: sk.sourceRefs.map((r) => r.tool),
              category: sk.category,
              description: sk.description,
            })),
          },
        };
      }

      case 'load_skill_now': {
        const key = String(args['skillId'] ?? '').trim();
        const { scan, audit } = service.getScan(ws, false);
        const byExactName = scan.skills
          .filter((s) => s.name.toLowerCase() === key.toLowerCase())
          .sort((a, b) => {
            const rank = (x: SkillRecord) =>
              (x.enabledWorkspace ? 4 : 0) + (x.enabledGlobal ? 2 : 0) + (!x.shadowedBy ? 1 : 0);
            return rank(b) - rank(a);
          });
        const target = scan.skills.find((s) => s.canonicalId === key) ?? byExactName[0];
        if (!target) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Skill not found: "${key}". Run search_skills first.` }],
          };
        }
        const highRisk = audit.issues.filter(
          (i) => i.skillId === target.canonicalId && i.code === 'SECURITY_HIGH',
        );
        if (highRisk.length > 0) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text:
                  `Blocked loading SECURITY_HIGH skill "${target.name}" (${target.canonicalPath}): ` +
                  `${highRisk.map((h) => h.message).join('; ')}. Inspect the source file in Skill Bridge UI before trusting it.`,
              },
            ],
            structuredContent: { skillId: target.canonicalId, blocked: true, highRiskWarnings: highRisk },
          };
        }
        const payload = buildOnDemandLoadPayload(target);
        service.telemetry.recordEvent(target, 'borrow');
        const text =
          `<external_skill name="${escapeXmlAttr(payload.name)}" sources="${escapeXmlAttr(payload.sources.join(','))}" path="${escapeXmlAttr(payload.canonicalPath)}">\n` +
          `${neutralizeDelimiter(payload.content)}\n</external_skill>`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: { ...payload, highRiskWarnings: [] },
        };
      }

      case 'audit_skills': {
        const force = Boolean(args['forceRefresh']);
        const { scan } = service.getScan(ws, force);
        const conflictScope =
          args['conflictScope'] === 'all' || args['conflictScope'] === 'active-only'
            ? args['conflictScope']
            : 'active-only';
        const audit = auditSkills(scan.skills, {
          brokenSymlinks: scan.diagnostics.brokenSymlinks,
          conflictScope,
        });
        const topIssues = audit.issues
          .filter((i) => i.severity === 'critical' || i.severity === 'error' || i.severity === 'warn')
          .slice(0, 25)
          .map((i) => `- [${i.severity.toUpperCase()}] **${i.skillName}** (${i.code}): ${i.message}`)
          .join('\n');
        const text =
          `Audit summary (${audit.totalSkills} skills): Active global=${audit.activeGlobalCount}, workspace=${audit.activeWorkspaceCount}, ` +
          `budget=${audit.activeEstimatedTokens}/${audit.budgetLimitTokens}t (${audit.budgetPercent}%), ` +
          `nativeGlobalOverloaded=${audit.nativeGlobalOverloaded} (${audit.nativeGlobalDirCount}).\n` +
          `Issues: critical=${audit.countsBySeverity.critical}, error=${audit.countsBySeverity.error}, warn=${audit.countsBySeverity.warn}, info=${audit.countsBySeverity.info}.\n\n` +
          (topIssues || 'No critical/warning issues detected.');
        return {
          content: [{ type: 'text', text }],
          structuredContent: audit as unknown as Record<string, unknown>,
        };
      }

      case 'toggle_skills': {
        const scope = args['scope'] as SkillScope;
        if (scope !== 'global' && scope !== 'workspace') {
          return { isError: true, content: [{ type: 'text', text: 'Invalid scope; expected "global" or "workspace".' }] };
        }
        const enableIds = Array.isArray(args['enableIds']) ? (args['enableIds'] as string[]) : [];
        const disableIds = Array.isArray(args['disableIds']) ? (args['disableIds'] as string[]) : [];
        const { scan, audit } = service.getScan(ws, false);

        if (enableIds.length > 0) {
          const blocked = enableIds.filter((id) =>
            audit.issues.some((i) => i.skillId === id && i.code === 'SECURITY_HIGH'),
          );
          if (blocked.length > 0) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Blocked enabling SECURITY_HIGH flagged skill(s): ${blocked.join(', ')}. Inspect in Skill Bridge UI to explicitly unlock.`,
                },
              ],
            };
          }
        }

        const res = await service.mounter.setSkillsMounted({
          skills: scan.skills,
          enableIds,
          disableIds,
          scope,
          workspacePath: ws,
          aliasOnShadow: args['aliasOnShadow'] !== false,
        });
        for (const id of enableIds) {
          const sk = scan.skills.find((s) => s.canonicalId === id);
          if (sk) service.telemetry.recordEvent(sk, 'mount');
        }
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [
            {
              type: 'text',
              text: `Updated ${scope} mount (${res.targetSkillsJson}): +${res.added.length}, -${res.removed.length}, total managed=${res.mountedCount}. Takes effect on next turn/session.`,
            },
          ],
          structuredContent: { result: res, hub },
        };
      }

      case 'apply_preset': {
        const presetId = String(args['presetId'] ?? '');
        const { scan, audit } = service.getScan(ws, false);
        const blockedSkillIds = new Set(
          audit.issues.filter((i) => i.code === 'SECURITY_HIGH').map((i) => i.skillId),
        );
        const res = await service.mounter.applyPreset({
          presetId,
          skills: scan.skills,
          workspacePath: ws,
          blockedSkillIds,
        });
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [
            {
              type: 'text',
              text: `Applied preset "${res.preset.name}" (${res.preset.scope}): ${res.mountedCount} skills mounted in ${res.targetSkillsJson}.`,
            },
          ],
          structuredContent: { result: res, hub },
        };
      }

      case 'app_force_enable_high_risk': {
        const scope = args['scope'] as SkillScope;
        const skillId = String(args['skillId'] ?? '');
        const { scan } = service.getScan(ws, false);
        const res = await service.mounter.setSkillsMounted({
          skills: scan.skills,
          enableIds: [skillId],
          scope,
          workspacePath: ws,
          aliasOnShadow: true,
        });
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Explicitly mounted high-risk skill ${skillId} in ${scope}.` }],
          structuredContent: { result: res, hub },
        };
      }

      // --- App-only handlers ---
      case 'app_get_skill_detail': {
        const skillId = String(args['skillId'] ?? '');
        const { scan, audit } = service.getScan(ws, false);
        const skill = scan.skills.find((s) => s.canonicalId === skillId);
        if (!skill) {
          return { isError: true, content: [{ type: 'text', text: `Skill not found: ${skillId}` }] };
        }
        const readRes = safeReadText(skill.canonicalPath, 128 * 1024);
        const adaptNeeded = needsAdaptation(skill);
        const adaptedPreview = adaptNeeded
          ? buildAdaptedSkillMarkdown(skill, skill.name).markdown
          : null;
        const skillIssues = audit.issues.filter(
          (i) => i.skillId === skill.canonicalId || i.relatedSkillId === skill.canonicalId,
        );
        return {
          content: [{ type: 'text', text: `Loaded detail for ${skill.name}` }],
          structuredContent: {
            skill,
            rawContent: readRes.content,
            truncated: readRes.truncated,
            needsAdaptation: adaptNeeded,
            adaptedPreview,
            issues: skillIssues,
          },
        };
      }

      case 'app_save_preset': {
        const preset = await service.mounter.savePreset({
          id: String(args['id']),
          name: String(args['name']),
          description: String(args['description'] ?? ''),
          scope: (args['scope'] as SkillScope) ?? 'global',
          skillIds: Array.isArray(args['skillIds']) ? (args['skillIds'] as string[]) : [],
          autoSignals: Array.isArray(args['autoSignals'])
            ? (args['autoSignals'] as string[]).map((x) => String(x).trim()).filter(Boolean)
            : undefined,
        });
        return {
          content: [{ type: 'text', text: `Saved preset "${preset.name}"` }],
          structuredContent: { preset, presets: service.mounter.loadState().presets },
        };
      }

      case 'app_delete_preset': {
        const deleted = await service.mounter.deletePreset(String(args['presetId']));
        return {
          content: [{ type: 'text', text: deleted ? 'Preset deleted.' : 'Preset not found.' }],
          structuredContent: { deleted, presets: service.mounter.loadState().presets },
        };
      }

      case 'app_manage_custom_roots': {
        const customRoots = Array.isArray(args['customRoots'])
          ? (args['customRoots'] as string[])
          : [];
        const saved = await service.mounter.setCustomRoots(customRoots);
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Updated custom roots (${saved.length}).` }],
          structuredContent: { customRoots: saved, hub },
        };
      }

      case 'app_detach_scope': {
        const scope = args['scope'] as SkillScope;
        const res = await service.mounter.detachScope(scope, ws);
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Detached ${scope}: ${res.detached}` }],
          structuredContent: { result: res, hub },
        };
      }

      case 'app_vault_plan': {
        const keepNames = Array.isArray(args['keepNames']) ? (args['keepNames'] as string[]) : [];
        const plan = planVaultMigration({
          homeDir: service.homeDir,
          env: service.env,
          vaultRoot: service.vaultRoot,
          keepNames,
        });
        return {
          content: [{ type: 'text', text: `Vault plan: ${plan.totalCount} items (${plan.symlinkCount} symlinks, ${plan.directoryCount} dirs).` }],
          structuredContent: plan as unknown as Record<string, unknown>,
        };
      }

      case 'app_vault_apply': {
        const before = service.getScan(ws, true);
        const keepNames = Array.isArray(args['keepNames']) ? (args['keepNames'] as string[]) : undefined;
        const onlyNames = Array.isArray(args['onlyNames']) ? (args['onlyNames'] as string[]) : undefined;
        const targetDir = typeof args['targetDir'] === 'string' ? args['targetDir'] : undefined;
        const res = await applyVaultMigration({
          homeDir: service.homeDir,
          env: service.env,
          vaultRoot: service.vaultRoot,
          keepNames,
          onlyNames,
          targetDir,
        });
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        const impact = {
          beforeActiveCount: before.audit.activeGlobalCount,
          afterActiveCount: hub.summary.activeGlobalCount,
          beforeEstimatedTokens: before.audit.activeEstimatedTokens,
          afterEstimatedTokens: hub.summary.activeEstimatedTokens,
          deltaEstimatedTokens: hub.summary.activeEstimatedTokens - before.audit.activeEstimatedTokens,
          archivedCount: res.archivedCount,
          protectedSkippedCount: res.protectedSkipped.length,
          protectedSkipped: res.protectedSkipped,
          remainingNativeCount: hub.vaultSummary.archivableCount,
          restoreScriptPath: res.restoreScriptPath,
        };
        return {
          content: [
            {
              type: 'text',
              text:
                `Archived ${res.archivedCount} entries (protected ${res.protectedSkipped.length} externally referenced). ` +
                `Active global skills: ${impact.beforeActiveCount} -> ${impact.afterActiveCount}, ` +
                `est. tokens: ${impact.beforeEstimatedTokens} -> ${impact.afterEstimatedTokens}.`,
            },
          ],
          structuredContent: { ...res, impact, hub },
        };
      }

      case 'app_measure_real_tokens': {
        const { audit } = service.getScan(ws, true);
        const label =
          typeof args['label'] === 'string' && args['label'].trim()
            ? args['label'].trim()
            : `Active ${audit.activeGlobalCount} skills`;
        const probe = await service.evaluator.measureRealInputTokens({
          label,
          activeSkillCount: audit.activeGlobalCount,
          estimatedSkillTokens: audit.activeEstimatedTokens,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Measured real input_tokens: ${probe.inputTokens} (total ${probe.totalTokens}, ${probe.durationMs}ms, active skills=${probe.activeSkillCount}).`,
            },
          ],
          structuredContent: {
            probe,
            tokenProbes: service.evaluator.listTokenProbes(10),
          },
        };
      }

      case 'app_clear_token_probes': {
        const measuredAt = typeof args['measuredAt'] === 'string' ? args['measuredAt'] : undefined;
        const tokenProbes = await service.evaluator.clearTokenProbes(measuredAt);
        return {
          content: [{ type: 'text', text: measuredAt ? 'Deleted token probe.' : 'Cleared token probe history.' }],
          structuredContent: { tokenProbes },
        };
      }

      case 'app_vault_rollback': {
        const batchId = String(args['batchId'] ?? '');
        const res = await rollbackVaultBatch(batchId, {
          homeDir: service.homeDir,
          env: service.env,
          vaultRoot: service.vaultRoot,
        });
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [
            {
              type: 'text',
              text: `Rolled back batch ${res.batchId}: restored ${res.restored}, skipped ${res.skipped}.`,
            },
          ],
          structuredContent: { ...res, hub },
        };
      }

      case 'get_eval_summary': {
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 5;
        const history = service.evaluator.listHistory(limit);
        const text =
          history.length === 0
            ? 'No evaluation runs recorded yet. Open Skill Bridge → Eval Lab to run L2 routing or L3 A/B benchmarks.'
            : history
                .map(
                  (run) =>
                    `### ${run.runId} (${run.mode}, ${run.createdAt})\n` +
                    run.results.map((r) => `- **${r.skillName}** [${r.verdict}]: ${r.summary}`).join('\n'),
                )
                .join('\n\n');
        return {
          content: [{ type: 'text', text }],
          structuredContent: { evalEnv: service.evaluator.probeEnv(), history },
        };
      }

      case 'app_run_eval': {
        const mode = args['mode'] as EvalMode;
        const skillIds = Array.isArray(args['skillIds']) ? (args['skillIds'] as string[]) : [];
        const customPrompt = typeof args['customPrompt'] === 'string' ? args['customPrompt'] : undefined;
        const model = typeof args['model'] === 'string' ? args['model'] : undefined;
        const { scan } = service.getScan(ws, false);
        const report = await service.evaluator.runEval({
          mode,
          skillIds,
          allSkills: scan.skills,
          customPrompt,
          model,
        });
        return {
          content: [{ type: 'text', text: `Completed ${mode} evaluation (${report.runId}).` }],
          structuredContent: {
            report,
            history: service.evaluator.listHistory(15),
          },
        };
      }

      case 'app_get_eval_history': {
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 15;
        return {
          content: [{ type: 'text', text: 'Loaded eval history.' }],
          structuredContent: {
            evalEnv: service.evaluator.probeEnv(),
            history: service.evaluator.listHistory(limit),
          },
        };
      }

      case 'app_delete_eval_run': {
        const deleted = await service.evaluator.deleteRun(String(args['runId'] ?? ''));
        return {
          content: [{ type: 'text', text: deleted ? 'Eval run deleted.' : 'Not found.' }],
          structuredContent: {
            deleted,
            history: service.evaluator.listHistory(15),
          },
        };
      }

      case 'app_optimize_description': {
        const skillId = String(args['skillId'] ?? '');
        const { scan } = service.getScan(ws, false);
        const skill = scan.skills.find((s) => s.canonicalId === skillId);
        if (!skill) return { isError: true, content: [{ type: 'text', text: `Skill not found: ${skillId}` }] };
        const candidate = generateOptimizationCandidate(skill, scan.skills);
        return {
          content: [{ type: 'text', text: `Optimized ${skill.name}: ${candidate.tokensBefore}t -> ${candidate.tokensAfter}t` }],
          structuredContent: { candidate },
        };
      }

      case 'app_apply_optimization': {
        const skillId = String(args['skillId'] ?? '');
        const optimizedDescription = String(args['optimizedDescription'] ?? '').trim();
        const scope: SkillScope = args['scope'] === 'workspace' ? 'workspace' : 'global';
        if (!optimizedDescription) {
          return { isError: true, content: [{ type: 'text', text: 'optimizedDescription is required' }] };
        }
        const { scan } = service.getScan(ws, false);
        const skill = scan.skills.find((s) => s.canonicalId === skillId);
        if (!skill) return { isError: true, content: [{ type: 'text', text: `Skill not found: ${skillId}` }] };
        const out = await service.mounter.setDescriptionOverride({
          skill,
          description: optimizedDescription,
          scope,
          workspacePath: ws,
        });
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Applied non-invasive description to ${out.adaptedSkillFile} (${out.targetSkillsJson})` }],
          structuredContent: { ...out, hub },
        };
      }

      case 'app_get_diff': {
        const skillId = String(args['skillId'] ?? '');
        const otherPath = String(args['otherPath'] ?? '');
        const { scan } = service.getScan(ws, false);
        const skill = scan.skills.find((s) => s.canonicalId === skillId);
        if (!skill) return { isError: true, content: [{ type: 'text', text: `Skill not found: ${skillId}` }] };
        const allowedCopy = skill.divergentCopies?.find((c) => c.path === otherPath);
        if (!allowedCopy) {
          return { isError: true, content: [{ type: 'text', text: 'Target path is not a divergent copy of this skill' }] };
        }
        const left = safeReadText(skill.canonicalPath, 128 * 1024).content;
        const right = safeReadText(allowedCopy.path, 128 * 1024).content;
        const diff = computeLineDiff(left, right);
        return {
          content: [{ type: 'text', text: `Diff computed (${diff.length} lines)` }],
          structuredContent: {
            leftPath: skill.canonicalPath,
            rightPath: allowedCopy.path,
            rightTool: allowedCopy.tool,
            diff,
          },
        };
      }

      case 'app_demote_cold_skills': {
        const skillIds = Array.isArray(args['skillIds']) ? (args['skillIds'] as string[]) : [];
        const scope = (args['scope'] as SkillScope) ?? 'global';
        const { scan } = service.getScan(ws, false);
        const res = await service.mounter.setSkillsMounted({
          skills: scan.skills,
          disableIds: skillIds,
          scope,
          workspacePath: ws,
        });

        // Also archive cold native-global skills into Vault (honoring external symlink protection!)
        let nativeArchived = 0;
        const protectedNames: string[] = [];
        if (scope === 'global') {
          const nativeDirs = planVaultMigration({
            homeDir: service.homeDir,
            env: service.env,
            vaultRoot: service.vaultRoot,
          }).directories.map((d) => d.sourceDir);
          const byNativeDir = new Map<string, string[]>();
          for (const id of skillIds) {
            const sk = scan.skills.find((s) => s.canonicalId === id);
            if (!sk || sk.mountMode !== 'native-global') continue;
            for (const ref of sk.sourceRefs) {
              const parent = path.dirname(ref.entryPath);
              if (nativeDirs.some((nd) => isSamePath(nd, parent))) {
                const list = byNativeDir.get(parent) ?? [];
                list.push(path.basename(ref.entryPath));
                byNativeDir.set(parent, list);
                break;
              }
            }
          }
          for (const [targetDir, onlyNames] of byNativeDir.entries()) {
            try {
              const vRes = await applyVaultMigration({
                homeDir: service.homeDir,
                env: service.env,
                vaultRoot: service.vaultRoot,
                targetDir,
                onlyNames,
              });
              nativeArchived += vRes.archivedCount;
              for (const p of vRes.protectedSkipped) protectedNames.push(p.name);
            } catch {
              // If all candidates in targetDir were protected by external symlinks, collect them
              const plan = planVaultMigration({
                homeDir: service.homeDir,
                env: service.env,
                vaultRoot: service.vaultRoot,
                targetDir,
              });
              for (const item of plan.items) {
                if (onlyNames.includes(item.name) && item.protectedBy?.length) {
                  protectedNames.push(item.name);
                }
              }
            }
          }
        }

        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        const totalDemoted = res.removed.length + nativeArchived;
        return {
          content: [
            {
              type: 'text',
              text:
                `Demoted ${totalDemoted} cold skills` +
                (protectedNames.length ? ` (protected ${protectedNames.join(', ')})` : ''),
            },
          ],
          structuredContent: { result: res, nativeArchived, protectedNames, totalDemoted, hub },
        };
      }

      case 'app_autopilot_config': {
        const current = service.autopilot.load();
        const next: AutoPilotConfig = {
          ...current,
          enabled: typeof args['enabled'] === 'boolean' ? args['enabled'] : current.enabled,
          rules: Array.isArray(args['rules']) ? (args['rules'] as AutoPilotConfig['rules']) : current.rules,
        };
        service.autopilot.save(next);
        let appliedPresetName: string | null = null;
        if (args['applyNow'] || next.enabled) {
          const { scan, audit } = service.getScan(ws, false);
          const rec = recommendForWorkspace(scan.skills, scan.workspacePath);
          const match = service.autopilot.matchPreset(rec.workspaceSignals, service.mounter.loadState().presets);
          if (match && (args['applyNow'] || next.enabled)) {
            const blockedSkillIds = new Set(
              audit.issues.filter((i) => i.code === 'SECURITY_HIGH').map((i) => i.skillId),
            );
            await service.mounter.applyPreset({
              presetId: match.preset.id,
              skills: scan.skills,
              workspacePath: ws,
              blockedSkillIds,
            });
            service.autopilot.recordTrigger(ws ?? 'global', match.preset.id);
            appliedPresetName = match.preset.name;
            service.invalidateCache();
          }
        }
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: appliedPresetName ? `Auto-Pilot applied "${appliedPresetName}"` : 'Auto-Pilot updated' }],
          structuredContent: { autopilot: service.autopilot.load(), appliedPresetName, hub },
        };
      }

      case 'app_hub_preview_url': {
        const url = String(args['url'] ?? '');
        const preview = await service.hubSync.previewRemoteSkill(url);
        return {
          content: [{ type: 'text', text: `Previewed ${preview.suggestedName} (${preview.estimatedTokens}t, blocked=${preview.blockedHighRisk})` }],
          structuredContent: { preview },
        };
      }

      case 'app_hub_install_url': {
        const url = String(args['url'] ?? '');
        const customName = typeof args['customName'] === 'string' ? args['customName'] : undefined;
        const allowHighRisk = Boolean(args['allowHighRisk']);
        const syncTargets = Array.isArray(args['syncTargets'])
          ? (args['syncTargets'] as SyncTargetTool[])
          : [];
        const preview = await service.hubSync.previewRemoteSkill(url);
        const installed = service.hubSync.installPreviewedSkill(preview, customName, allowHighRisk);
        service.invalidateCache();
        const { scan } = service.getScan(ws, true);
        let syncResult: unknown = null;
        if (syncTargets.length > 0) {
          const found = scan.skills.find((s) => s.canonicalPath === installed.skillFile || s.name === installed.name);
          if (found) {
            syncResult = service.hubSync.syncSkillToTools(found, syncTargets, 'symlink');
          }
        }
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Installed ${installed.name}` }],
          structuredContent: { installed, syncResult, hub },
        };
      }

      case 'app_hub_sync_skill': {
        const skillId = String(args['skillId'] ?? '');
        const targets = Array.isArray(args['targets']) ? (args['targets'] as SyncTargetTool[]) : [];
        const mode = args['mode'] === 'copy' ? 'copy' : 'symlink';
        const { scan } = service.getScan(ws, false);
        const skill = scan.skills.find((s) => s.canonicalId === skillId);
        if (!skill) return { isError: true, content: [{ type: 'text', text: `Skill not found: ${skillId}` }] };
        const result = service.hubSync.syncSkillToTools(skill, targets, mode);
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Synced ${skill.name} -> ${result.synced.map((r) => r.targetTool).join(', ') || 'none'}` }],
          structuredContent: { result, hub },
        };
      }

      case 'app_hub_unsync': {
        const recordId = String(args['recordId'] ?? '');
        const result = service.hubSync.unsyncRecord(recordId);
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: result.removed ? `Unsynced ${recordId}` : 'Record not found' }],
          structuredContent: { result, hub },
        };
      }

      case 'app_export_skillpack': {
        const presetId = String(args['presetId'] ?? '');
        const preset = service.mounter.loadState().presets.find((p) => p.id === presetId);
        if (!preset) return { isError: true, content: [{ type: 'text', text: `Preset not found: ${presetId}` }] };
        const { scan } = service.getScan(ws, false);
        const pack = exportSkillPack(preset, scan.skills);
        return {
          content: [{ type: 'text', text: JSON.stringify(pack, null, 2) }],
          structuredContent: { pack, json: JSON.stringify(pack, null, 2) },
        };
      }

      case 'app_import_skillpack': {
        const packJson = String(args['packJson'] ?? '');
        const parsed = JSON.parse(packJson) as SkillPackSchema;
        if (!parsed || parsed.version !== 1 || !parsed.name || !Array.isArray(parsed.skills)) {
          return { isError: true, content: [{ type: 'text', text: 'Invalid skillpack JSON' }] };
        }
        const { scan } = service.getScan(ws, false);
        const resolved = resolveSkillPackImport(parsed, scan.skills);
        const preset = await service.mounter.savePreset({
          id: `pack-${Date.now()}`,
          name: parsed.name,
          description: '',
          scope: parsed.scope === 'workspace' ? 'workspace' : 'global',
          skillIds: resolved.matchedIds,
          autoSignals: parsed.autoSignals,
        });
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Imported "${preset.name}" (${resolved.matchedIds.length} matched, ${resolved.missingNames.length} missing)` }],
          structuredContent: { preset, ...resolved, hub },
        };
      }

      case 'app_lockfile_generate': {
        const targetWs = ws;
        if (!targetWs) return { isError: true, content: [{ type: 'text', text: 'No workspace path active' }] };
        const budget = typeof args['budgetLimitTokens'] === 'number' ? args['budgetLimitTokens'] : 6000;
        const { scan, audit } = service.getScan(targetWs, true);
        const lock = buildLockfile(scan.skills, audit.issues, budget);
        const lockPath = writeLockfile(targetWs, lock);
        return {
          content: [{ type: 'text', text: `Wrote ${lockPath} (${lock.skills.length} skills, ${lock.totalEstimatedTokens}t)` }],
          structuredContent: { lockfilePath: lockPath, lockfile: lock },
        };
      }

      case 'app_lockfile_verify': {
        const targetWs = ws;
        if (!targetWs) return { isError: true, content: [{ type: 'text', text: 'No workspace path active' }] };
        const { scan, audit } = service.getScan(targetWs, true);
        const check = verifyLockfile(targetWs, scan.skills, audit.issues);
        return {
          content: [{ type: 'text', text: check.passed ? 'Lockfile check PASSED' : 'Lockfile check FAILED' }],
          structuredContent: { check },
        };
      }

      case 'app_watcher_status': {
        return {
          content: [{ type: 'text', text: 'Watcher status' }],
          structuredContent: { watcher: service.watcher.getStatus() },
        };
      }

      case 'app_toggle_native_skill': {
        const skillId = String(args['skillId'] ?? '');
        const { scan } = service.getScan(ws, false);
        const skill = scan.skills.find((s) => s.canonicalId === skillId);
        if (!skill) {
          return { isError: true, content: [{ type: 'text', text: `Skill not found: ${skillId}` }] };
        }
        const nativeDirs = planVaultMigration({
          homeDir: service.homeDir,
          env: service.env,
          vaultRoot: service.vaultRoot,
        }).directories.map((d) => d.sourceDir);
        let matchedDir: string | null = null;
        let matchedName: string | null = null;
        for (const ref of skill.sourceRefs) {
          const parent = path.dirname(ref.entryPath);
          if (nativeDirs.some((nd) => isSamePath(nd, parent))) {
            matchedDir = parent;
            matchedName = path.basename(ref.entryPath);
            break;
          }
        }
        if (!matchedDir || !matchedName) {
          return {
            isError: true,
            content: [{ type: 'text', text: `"${skill.name}" is not in a native global directory.` }],
          };
        }
        const res = await applyVaultMigration({
          homeDir: service.homeDir,
          env: service.env,
          vaultRoot: service.vaultRoot,
          targetDir: matchedDir,
          onlyNames: [matchedName],
        });
        if (res.archivedCount === 0 && res.protectedSkipped.length > 0) {
          const refs = res.protectedSkipped[0]!.protectedBy.join(', ');
          return {
            isError: true,
            content: [{ type: 'text', text: `Protected: external symlink referenced by ${refs}` }],
          };
        }
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `Archived ${matchedName} -> Vault (${res.manifest.batchId})` }],
          structuredContent: { archived: true, batchId: res.manifest.batchId, name: matchedName, hub },
        };
      }

      case 'app_toggle_plugin': {
        const pluginName = String(args['pluginName'] ?? '').trim();
        const enable = Boolean(args['enable']);
        if (!/^[a-zA-Z0-9._-]+$/.test(pluginName)) {
          return { isError: true, content: [{ type: 'text', text: 'Invalid pluginName' }] };
        }
        if (!enable && pluginName.toLowerCase() === 'skill-bridge') {
          return { isError: true, content: [{ type: 'text', text: 'Cannot disable skill-bridge from itself' }] };
        }
        const envInfo = service.evaluator.probeEnv();
        const agyBin = envInfo.agyPath ?? 'agy';
        const subcmd = enable ? 'enable' : 'disable';
        const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(agyBin);
        execFileSync(
          isWinCmd ? 'cmd.exe' : agyBin,
          isWinCmd ? ['/d', '/s', '/c', `${agyBin} plugin ${subcmd} ${pluginName}`] : ['plugin', subcmd, pluginName],
          { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        invalidateDisabledPluginsCache();
        service.invalidateCache();
        const hub = service.buildHubPayload(ws, true);
        return {
          content: [{ type: 'text', text: `${enable ? 'Enabled' : 'Disabled'} plugin "${pluginName}"` }],
          structuredContent: { pluginName, enabled: enable, hub },
        };
      }

      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        };
    }
  } catch (err: unknown) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Tool "${name}" failed: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }
}

export function loadAppHtml(uiHtmlOverride?: string): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    uiHtmlOverride,
    process.env['SKILL_BRIDGE_UI_HTML'],
    path.resolve(currentDir, 'ui', 'index.html'),
    path.resolve(currentDir, '..', '..', 'dist', 'ui', 'index.html'),
  ].filter((x): x is string => Boolean(x));

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf8');
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Skill Bridge</title></head><body><p>Skill Bridge UI bundle not built yet. Run <code>npm run build</code>.</p></body></html>`;
}
