export type AiToolId =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'cursor'
  | 'windsurf'
  | 'opencode'
  | 'copilot'
  | 'cline'
  | 'roo'
  | 'trae'
  | 'kiro'
  | 'gemini-cli'
  | 'agents-universal'
  | 'custom'
  | `discovered:${string}`;

export type SkillFormat =
  | 'skill-md'
  | 'claude-command'
  | 'codex-prompt'
  | 'cursor-mdc'
  | 'gemini-toml'
  | 'windsurf-workflow';

export type MountMode =
  | 'direct'
  | 'adapted'
  | 'native-global'
  | 'native-workspace'
  | 'unmounted';

export type SkillScope = 'global' | 'workspace';

export interface SourceRef {
  tool: AiToolId;
  scope: 'global' | 'workspace' | 'plugin-inner' | 'custom';
  entryPath: string;
  isSymlink: boolean;
  symlinkChain: string[];
}

export interface ShadowInfo {
  level: number; // 1=workspace dir, 2=workspace skills.json, 3=global dir, 4=builtin, 5=global skills.json
  path: string;
  name: string;
}

export interface SkillRecord {
  canonicalId: string;
  canonicalPath: string;
  dirPath: string;
  dirName: string;
  name: string;
  description: string;
  headings: string[];
  format: SkillFormat;
  sourceRefs: SourceRef[];
  hasScripts: boolean;
  hasReferences: boolean;
  byteSize: number;
  estimatedTokens: number;
  mountMode: MountMode;
  enabledGlobal: boolean;
  enabledWorkspace: boolean;
  shadowedBy: ShadowInfo | null;
  parseError: string | null;
  isBroken: boolean;
  installedAtMs: number;
  mtimeMs: number;
  category: string;
}

export type AuditIssueCode =
  | 'MISSING_FRONTMATTER'
  | 'NAME_DIR_MISMATCH'
  | 'SHADOWED'
  | 'DESCRIPTION_CONFLICT'
  | 'FOREIGN_TOOL_REF'
  | 'MISSING_CLI_DEP'
  | 'SECURITY_HIGH'
  | 'SECURITY_WARN'
  | 'OVERSIZED_FILE'
  | 'BROKEN_SYMLINK';

export type AuditSeverity = 'info' | 'warn' | 'error' | 'critical';

export interface AuditIssue {
  code: AuditIssueCode;
  severity: AuditSeverity;
  skillId: string;
  skillName: string;
  message: string;
  relatedSkillId?: string;
  evidence?: string;
}

export interface ConflictSuggestion {
  keepSkillId: string;
  keepName: string;
  disableSkillId: string;
  disableName: string;
  reason: string;
  similarity?: number;
}

export interface AuditSummary {
  totalSkills: number;
  activeGlobalCount: number;
  activeWorkspaceCount: number;
  activeEstimatedTokens: number;
  budgetLimitTokens: number;
  budgetPercent: number;
  nativeGlobalDirCount: number;
  nativeGlobalOverloaded: boolean;
  issues: AuditIssue[];
  conflictSuggestions: ConflictSuggestion[];
  countsBySeverity: Record<AuditSeverity, number>;
}

export interface ScanDiagnostics {
  scannedRoots: string[];
  skippedPaths: Array<{
    path: string;
    reason: 'blacklist' | 'eacces' | 'enoent' | 'eloop' | 'max-depth';
  }>;
  brokenSymlinks: string[];
  parseErrors: Array<{ path: string; error: string }>;
  durationMs: number;
  cached: boolean;
}

export interface ScanResult {
  skills: SkillRecord[];
  diagnostics: ScanDiagnostics;
  workspacePath: string | null;
}

export interface PresetConfig {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  skillIds: string[];
  updatedAt: string;
}

export interface VaultItemPlan {
  name: string;
  originalPath: string;
  kind: 'symlink' | 'directory';
  symlinkTarget?: string;
  protectedBy?: string[]; // External tool symlinks pointing here (auto-skipped to prevent breaking other AIs)
}

export interface VaultDirectoryPlan {
  sourceDir: string;
  label: string;
  totalCount: number;
  archivableCount: number;
  protectedCount: number;
  symlinkCount: number;
  directoryCount: number;
  estimatedTokens: number;
  items: VaultItemPlan[];
}

export interface VaultPlan {
  sourceDir: string;
  vaultRoot: string;
  totalCount: number;
  archivableCount: number;
  protectedCount: number;
  symlinkCount: number;
  directoryCount: number;
  estimatedTokens: number;
  items: VaultItemPlan[];
  directories: VaultDirectoryPlan[];
  existingBatches: Array<{
    batchId: string;
    createdAt: string;
    sourceDir: string;
    vaultDir: string;
    itemCount: number;
  }>;
}

export interface TokenProbeRecord {
  measuredAt: string;
  label: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationMs: number;
  activeSkillCount: number;
  estimatedSkillTokens: number;
  error?: string;
}

export interface VaultRollbackManifest {
  version: 1;
  batchId: string;
  createdAt: string;
  sourceDir: string;
  vaultDir: string;
  items: Array<{
    name: string;
    originalPath: string;
    vaultPath: string;
    kind: 'symlink' | 'directory';
    symlinkTarget?: string;
  }>;
}

export interface ManagedSkillEntry {
  canonicalId: string;
  name: string;
  mountPath: string;
  mode: 'direct' | 'adapted';
  alias?: string;
}

export interface WorkspaceRecommendation {
  workspaceSignals: string[];
  recommendedSkillIds: string[];
  reasons: Record<string, string>;
}

// --- Phase 2: Dynamic Evaluation (L2 Routing + L3 A/B Ablation) ---

export type EvalMode = 'l2-sim' | 'l2-llm' | 'l3-ab';

export type EvalVerdict = 'recommended' | 'needs-tuning' | 'negative-impact';

export interface EvalEnvironmentStatus {
  agyAvailable: boolean;
  agyPath: string | null;
  agyVersion: string | null;
}

export interface EvalRoutingCase {
  kind: 'positive' | 'negative' | 'confuser';
  prompt: string;
  expectedTrigger: boolean;
  actualTrigger: boolean;
  topMatchedName: string | null;
  score: number;
}

export interface EvalArmMetrics {
  outputText: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  exitCode: number;
  error?: string;
}

export interface EvalSkillResult {
  skillId: string;
  skillName: string;
  sources: string[];
  mode: EvalMode;
  verdict: EvalVerdict;
  summary: string;
  // L2 routing metrics
  precision?: number;
  recall?: number;
  f1?: number;
  routingCases?: EvalRoutingCase[];
  topCompetitors?: Array<{ skillId: string; name: string; overlapScore: number }>;
  // L3 A/B metrics
  taskPrompt?: string;
  armOff?: EvalArmMetrics;
  armOn?: EvalArmMetrics;
  qualityScoreOff?: number; // 0..10
  qualityScoreOn?: number;  // 0..10
  qualityDelta?: number;
  tokenDelta?: number;
  durationDeltaMs?: number;
  judgeNotes?: string;
}

export interface EvalRunReport {
  runId: string;
  createdAt: string;
  mode: EvalMode;
  model?: string;
  results: EvalSkillResult[];
}

