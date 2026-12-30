import type {
  AutoPilotConfig,
  ColdSkillItem,
  DiffLine,
  HubInstallPreview,
  HubState,
  LockfileCheckResult,
  OptimizationCandidate,
  SyncTargetTool,
} from '../core/types.js';

export interface CompactSkill {
  id: string;
  name: string;
  description: string;
  category: string;
  format: string;
  tools: string[];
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

export interface HubData {
  workspacePath: string | null;
  summary: {
    totalSkills: number;
    activeGlobalCount: number;
    activeWorkspaceCount: number;
    activeEstimatedTokens: number;
    budgetLimitTokens: number;
    budgetPercent: number;
    nativeGlobalDirCount: number;
    nativeGlobalOverloaded: boolean;
    countsBySeverity: Record<string, number>;
    toolCounts: Record<string, number>;
  };
  recommendation: {
    workspaceSignals: string[];
    recommendedSkillIds: string[];
    reasons: Record<string, string>;
  };
  conflictSuggestions: Array<{
    keepSkillId: string;
    keepName: string;
    disableSkillId: string;
    disableName: string;
    reason: string;
    similarity?: number;
  }>;
  presets: Array<{
    id: string;
    name: string;
    description: string;
    scope: 'global' | 'workspace';
    skillIds: string[];
    autoSignals?: string[];
    updatedAt: string;
  }>;
  customRoots: string[];
  vaultSummary: {
    sourceDir: string;
    vaultRoot: string;
    totalCount: number;
    archivableCount: number;
    protectedCount: number;
    symlinkCount: number;
    directoryCount: number;
    estimatedTokens: number;
    directories?: Array<{
      sourceDir: string;
      label: string;
      totalCount: number;
      archivableCount: number;
      protectedCount: number;
      symlinkCount: number;
      directoryCount: number;
      estimatedTokens: number;
      protectedItems: Array<{ name: string; protectedBy: string[] }>;
    }>;
    existingBatches: Array<{
      batchId: string;
      createdAt: string;
      sourceDir: string;
      vaultDir: string;
      itemCount: number;
    }>;
  };
  diagnostics: {
    scannedRootCount: number;
    scannedRoots: string[];
    skippedCount: number;
    brokenSymlinks: string[];
    parseErrors: Array<{ path: string; error: string }>;
    durationMs: number;
    cached: boolean;
  };
  evalEnv?: {
    agyAvailable: boolean;
    agyPath: string | null;
    agyVersion: string | null;
  };
  evalHistory?: Array<{
    runId: string;
    createdAt: string;
    mode: 'l2-sim' | 'l2-llm' | 'l3-ab';
    model?: string;
    results: Array<{
      skillId: string;
      skillName: string;
      sources: string[];
      mode: string;
      verdict: 'recommended' | 'needs-tuning' | 'negative-impact';
      summary: string;
      precision?: number;
      recall?: number;
      f1?: number;
      qualityScoreOff?: number;
      qualityScoreOn?: number;
      qualityDelta?: number;
      tokenDelta?: number;
      durationDeltaMs?: number;
      judgeNotes?: string;
    }>;
  }>;
  tokenProbes?: Array<{
    measuredAt: string;
    label: string;
    inputTokens: number;
    uncachedInputTokens?: number;
    cacheReadTokens?: number;
    numTurns?: number;
    outputTokens: number;
    totalTokens: number;
    durationMs: number;
    activeSkillCount: number;
    estimatedSkillTokens: number;
    error?: string;
  }>;
  coldSkills?: ColdSkillItem[];
  autopilot?: AutoPilotConfig;
  autopilotMatch?: { preset: { id: string; name: string }; matchedSignals: string[] } | null;
  hubSyncState?: HubState;
  watcher?: { watchingCount: number; revision: number; lastChangedAt: string | null };
  plugins?: Array<{
    name: string;
    enabled: boolean;
    skillCount: number;
    estimatedTokens: number;
    isSelf: boolean;
  }>;
  skills: CompactSkill[];
}

export interface SkillDetailPayload {
  skill: {
    canonicalId: string;
    name: string;
    canonicalPath: string;
    description: string;
    installedAtMs?: number;
    mtimeMs?: number;
    permissions?: string[];
    divergentCopies?: Array<{
      tool: string;
      path: string;
      contentHash: string;
      mtimeMs: number;
      byteSize: number;
    }>;
    sourceRefs: Array<{ tool: string; scope: string; entryPath: string; isSymlink: boolean }>;
  };
  rawContent: string;
  truncated: boolean;
  needsAdaptation: boolean;
  adaptedPreview: string | null;
  issues: Array<{ code: string; severity: string; message: string; evidence?: string }>;
}

export interface DiffPayload {
  leftPath: string;
  rightPath: string;
  rightTool: string;
  diff: DiffLine[];
}

export type {
  AutoPilotConfig,
  ColdSkillItem,
  HubInstallPreview,
  HubState,
  LockfileCheckResult,
  OptimizationCandidate,
  SyncTargetTool,
};
