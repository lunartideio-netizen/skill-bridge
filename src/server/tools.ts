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
import { safeReadText } from '../core/fs-safe.js';
import type { EvalMode } from '../core/types.js';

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
}

export class SkillBridgeService {
  readonly dataDir: string;
  readonly homeDir: string;
  readonly vaultRoot?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly mounter: SkillMounter;
  readonly evaluator: SkillEvaluator;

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

    const state = this.mounter.loadState();
    const scan = discoverSkills({
      homeDir: this.homeDir,
      workspacePath: ws,
      customRoots: state.customRoots,
      activeGlobalIds: this.mounter.getActiveIds('global'),
      activeWorkspaceIds: this.mounter.getActiveIds('workspace', ws),
      mountedGlobalEntries: this.mounter.getMountedEntries('global'),
      mountedWorkspaceEntries: this.mounter.getMountedEntries('workspace', ws),
      excludePaths: [this.mounter.getAdaptedRoot()],
      env: this.env,
    });

    const audit = auditSkills(scan.skills, {
      brokenSymlinks: scan.diagnostics.brokenSymlinks,
      conflictScope: scan.skills.length > 400 ? 'active-only' : 'all',
    });

    this.cachedScan = scan;
    this.cachedAudit = audit;
    this.lastScanAt = now;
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

    return skills.map((s) => {
      const list = issuesBySkill.get(s.canonicalId) ?? [];
      const hasCrit = list.some((i) => i.code === 'SECURITY_HIGH');
      const hasWarn = list.some((i) => i.severity === 'warn' || i.severity === 'error');
      const tools = Array.from(new Set(s.sourceRefs.map((r) => r.tool)));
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
    for (const s of compactSkills) {
      for (const t of s.tools) {
        toolCounts[t] = (toolCounts[t] ?? 0) + 1;
      }
    }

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
        const hits = searchSkills(scan.skills, query, {
          tool: (args['tool'] as AiToolId | 'all') ?? 'all',
          category: typeof args['category'] === 'string' ? args['category'] : 'all',
          limit: typeof args['limit'] === 'number' ? args['limit'] : 15,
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
