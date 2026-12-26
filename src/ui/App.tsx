import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { MESSAGES, type Locale } from './i18n.js';
import { expandSearchTerms } from '../core/synonyms.js';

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
  installedAtMs?: number;
  installedAt?: string;
  updatedAt?: string;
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
    countsBySeverity: { info: number; warn: number; error: number; critical: number };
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
    directories: Array<{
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
  tokenProbes?: Array<{
    measuredAt: string;
    label: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    durationMs: number;
    activeSkillCount: number;
    estimatedSkillTokens: number;
    error?: string;
  }>;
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
    results: Array<{
      skillId: string;
      skillName: string;
      mode: string;
      verdict: 'recommended' | 'needs-tuning' | 'negative-impact';
      summary: string;
      f1?: number;
      precision?: number;
      recall?: number;
      qualityScoreOff?: number;
      qualityScoreOn?: number;
      qualityDelta?: number;
      tokenDelta?: number;
      judgeNotes?: string;
    }>;
  }>;
  skills: CompactSkill[];
}

interface SkillDetailPayload {
  skill: { name: string; canonicalPath: string; sourceRefs: Array<{ tool: string; entryPath: string; isSymlink: boolean }> };
  rawContent: string;
  truncated: boolean;
  needsAdaptation: boolean;
  adaptedPreview: string | null;
  issues: Array<{ code: string; severity: string; message: string; evidence?: string }>;
}

interface AppProps {
  app: App;
  hub: HubData | null;
  onUpdateHub: (next: HubData) => void;
  locale: Locale;
  onToggleLocale: () => void;
  canMessage: boolean;
}

function IconSearch() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function IconLayers() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m12 3 8 4.5-8 4.5-8-4.5Z" />
      <path d="m4 12 8 4.5 8-4.5" />
      <path d="m4 16.5 8 4.5 8-4.5" />
    </svg>
  );
}

function IconShield() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" />
    </svg>
  );
}

function IconExpand() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 4h5v5" />
      <path d="M9 20H4v-5" />
      <path d="m20 4-6 6" />
      <path d="m4 20 6-6" />
    </svg>
  );
}

function IconBolt() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
    </svg>
  );
}

function IconRefresh() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function IconCollapse() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 14h6v6" />
      <path d="M20 10h-6V4" />
      <path d="m14 10 7-7" />
      <path d="m3 21 7-7" />
    </svg>
  );
}

function BudgetRingSvg({ percent, color }: { percent: number; color: string }) {
  const r = 13;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(4, Math.min(100, percent));
  const offset = c * (1 - clamped / 100);
  const label = percent > 99 ? '99+' : `${percent}%`;
  return (
    <>
      <svg width="34" height="34" viewBox="0 0 34 34" style={{ transform: 'rotate(-90deg)' }}>
        <circle cx="17" cy="17" r={r} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.4" />
        <circle
          cx="17"
          cy="17"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 280ms ease' }}
        />
      </svg>
      <span className="lg-ring-label">{label}</span>
    </>
  );
}

export function SkillBridgeApp({
  app,
  hub,
  onUpdateHub,
  locale,
  onToggleLocale,
  canMessage,
}: AppProps) {
  const t = MESSAGES[locale];

  // Default directly to the full Apple Liquid Glass studio (no wasted blank pane)
  const [viewMode, setViewMode] = useState<'capsule' | 'full'>('full');
  const [dockHover, setDockHover] = useState(false);
  const [activePopover, setActivePopover] = useState<'search' | 'presets' | 'audit' | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const [tab, setTab] = useState<'skills' | 'presets' | 'audit' | 'vault' | 'eval'>('skills');
  const [scope, setScope] = useState<'global' | 'workspace'>('global');
  const [query, setQuery] = useState('');
  const [toolFilter, setToolFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'name' | 'newest' | 'oldest' | 'tokens'>('name');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [allLimit, setAllLimit] = useState(40);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    active: false,
    recommended: false,
    attention: false,
    all: false,
  });

  // Eval Lab state
  const [evalMode, setEvalMode] = useState<'l2-sim' | 'l2-llm' | 'l3-ab'>('l2-sim');
  const [evalSelectedIds, setEvalSelectedIds] = useState<string[]>([]);
  const [evalSearch, setEvalSearch] = useState('');
  const [evalPrompt, setEvalPrompt] = useState('');

  // Detail drawer state (with monotonic seq guard)
  const [detail, setDetail] = useState<SkillDetailPayload | null>(null);
  const [detailSkill, setDetailSkill] = useState<CompactSkill | null>(null);
  const detailSeqRef = useRef(0);

  // Preset & custom root forms
  const [presetName, setPresetName] = useState('');
  const [presetDesc, setPresetDesc] = useState('');
  const [newRoot, setNewRoot] = useState('');
  const [measuringTokens, setMeasuringTokens] = useState(false);
  const [lastVaultImpact, setLastVaultImpact] = useState<{
    beforeActiveCount: number;
    afterActiveCount: number;
    beforeEstimatedTokens: number;
    afterEstimatedTokens: number;
    deltaEstimatedTokens: number;
    archivedCount: number;
    protectedSkippedCount: number;
    protectedSkipped: Array<{ name: string; sourceDir: string; protectedBy: string[] }>;
    remainingNativeCount: number;
    restoreScriptPath: string;
  } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (detailSkill) setDetailSkill(null);
        else if (activePopover) setActivePopover(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailSkill, activePopover]);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  };

  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const res = await app.callServerTool({ name, arguments: args });
      if (res.isError) {
        const text = (res.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? 'Error';
        notify(text);
        return null;
      }
      return res.structuredContent as Record<string, unknown> | undefined;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async () => {
    const res = await callTool('open_skill_hub', { forceRefresh: true });
    if (res && 'skills' in res) {
      onUpdateHub(res as unknown as HubData);
      notify(locale === 'zh' ? '扫描完成' : 'Rescan complete');
    }
  };

  const handleToggleSkill = async (skill: CompactSkill, enable: boolean, forceHighRisk = false) => {
    if (enable && skill.risk === 'critical' && !forceHighRisk) {
      notify(
        locale === 'zh'
          ? '该 Skill 存在高危安全告警，请先点开详情审查后再确认开启'
          : 'High-risk security alert: inspect details before enabling',
      );
      return;
    }
    const res = forceHighRisk
      ? await callTool('app_force_enable_high_risk', {
          scope,
          skillId: skill.id,
          workspacePath: hub?.workspacePath ?? undefined,
        })
      : await callTool('toggle_skills', {
          scope,
          enableIds: enable ? [skill.id] : [],
          disableIds: enable ? [] : [skill.id],
          workspacePath: hub?.workspacePath ?? undefined,
          aliasOnShadow: true,
        });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      notify(enable ? `+ ${skill.name}` : `- ${skill.name}`);
    }
  };

  const handleEnableRecommended = async () => {
    if (!hub || hub.recommendation.recommendedSkillIds.length === 0) return;
    const res = await callTool('toggle_skills', {
      scope: hub.workspacePath ? 'workspace' : 'global',
      enableIds: hub.recommendation.recommendedSkillIds,
      workspacePath: hub.workspacePath ?? undefined,
      aliasOnShadow: true,
    });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      notify(locale === 'zh' ? '已开启推荐组合' : 'Recommended skills enabled');
    }
  };

  const handleResolveConflicts = async () => {
    if (!hub || hub.conflictSuggestions.length === 0) return;
    const disableIds = hub.conflictSuggestions.map((c) => c.disableSkillId);
    const res = await callTool('toggle_skills', {
      scope,
      disableIds,
      workspacePath: hub.workspacePath ?? undefined,
    });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      notify(locale === 'zh' ? '已关闭建议停用的冲突项' : 'Conflicting duplicates disabled');
    }
  };

  const handleOpenDetail = async (skill: CompactSkill) => {
    const seq = ++detailSeqRef.current;
    setDetailSkill(skill);
    setDetail(null);
    const res = await callTool('app_get_skill_detail', {
      skillId: skill.id,
      workspacePath: hub?.workspacePath ?? undefined,
    });
    if (res && detailSeqRef.current === seq) {
      setDetail(res as unknown as SkillDetailPayload);
    }
  };

  const toFileUri = (rawPath: string) => {
    if (rawPath.startsWith('\\\\')) {
      const unc = rawPath.slice(2).replace(/\\/g, '/');
      return `file://${unc.split('/').map(encodeURIComponent).join('/')}`;
    }
    const normalized = rawPath.replace(/\\/g, '/');
    const segments = normalized.split('/').map((seg, i) =>
      i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg),
    );
    const encoded = segments.join('/');
    return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
  };

  const handleOpenSourceFile = async (filePath: string) => {
    try {
      await app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri: toFileUri(filePath) },
        } as unknown as Parameters<App['request']>[0],
        z.object({ isError: z.boolean().optional() }).passthrough(),
      );
    } catch {
      notify(filePath);
    }
  };

  const handleBorrowInChat = async (skill: CompactSkill) => {
    if (!canMessage) return;
    const safeId = /^[a-f0-9]{16}$/i.test(skill.id) ? skill.id : encodeURIComponent(skill.id);
    try {
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Use skill-bridge load_skill_now with skillId "${safeId}" for this turn.`,
          },
        ],
      });
      notify(locale === 'zh' ? `已请求在对话中即时借用 ${skill.name}` : `Requested borrow for ${skill.name}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSavePreset = async () => {
    if (!hub || !presetName.trim()) return;
    const activeIds = hub.skills
      .filter((s) => (scope === 'global' ? s.enabledGlobal : s.enabledWorkspace))
      .map((s) => s.id);
    const id =
      presetName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .slice(0, 32) || `preset-${Date.now()}`;
    const res = await callTool('app_save_preset', {
      id,
      name: presetName.trim(),
      description: presetDesc.trim(),
      scope,
      skillIds: activeIds,
    });
    if (res?.['presets']) {
      onUpdateHub({ ...hub, presets: res['presets'] as HubData['presets'] });
      setPresetName('');
      setPresetDesc('');
      notify(locale === 'zh' ? 'Preset 已保存' : 'Preset saved');
    }
  };

  const handleApplyPreset = async (presetId: string) => {
    const res = await callTool('apply_preset', {
      presetId,
      workspacePath: hub?.workspacePath ?? undefined,
    });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      notify(locale === 'zh' ? '场景切换完成' : 'Preset applied');
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    if (!hub) return;
    const res = await callTool('app_delete_preset', { presetId });
    if (res?.['presets']) {
      onUpdateHub({ ...hub, presets: res['presets'] as HubData['presets'] });
    }
  };

  const handleUpdateCustomRoots = async (nextRoots: string[]) => {
    const res = await callTool('app_manage_custom_roots', { customRoots: nextRoots });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      setNewRoot('');
    }
  };

  const handleVaultArchive = async (targetDir?: string) => {
    const res = await callTool('app_vault_apply', targetDir ? { targetDir } : {});
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      if (res['impact']) {
        setLastVaultImpact(res['impact'] as NonNullable<typeof lastVaultImpact>);
      }
      notify(locale === 'zh' ? '已完成无损收纳（请看下方真实变化）' : 'Archived losslessly');
    }
  };

  const handleMeasureRealTokens = async (customLabel?: string) => {
    if (!hub) return;
    setMeasuringTokens(true);
    try {
      const res = await callTool('app_measure_real_tokens', {
        label: customLabel,
        workspacePath: hub.workspacePath ?? undefined,
      });
      if (res?.['tokenProbes']) {
        onUpdateHub({ ...hub, tokenProbes: res['tokenProbes'] as HubData['tokenProbes'] });
        const p = res['probe'] as { inputTokens?: number } | undefined;
        notify(
          locale === 'zh'
            ? `实测完成：真实 input_tokens = ${p?.inputTokens ?? 0}`
            : `Measured real input_tokens = ${p?.inputTokens ?? 0}`,
        );
      }
    } finally {
      setMeasuringTokens(false);
    }
  };

  const handleVaultRollback = async (batchId: string) => {
    const res = await callTool('app_vault_rollback', { batchId });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      notify(locale === 'zh' ? `已还原批次 ${batchId}` : `Restored batch ${batchId}`);
    }
  };

  const handleDetachScope = async () => {
    const res = await callTool('app_detach_scope', {
      scope,
      workspacePath: hub?.workspacePath ?? undefined,
    });
    if (res?.['hub']) {
      onUpdateHub(res['hub'] as HubData);
      notify(locale === 'zh' ? '已干净剥离挂载配置' : 'Detached plugin inherits');
    }
  };

  const handleToggleEvalSelection = (skillId: string) => {
    setEvalSelectedIds((prev) => {
      if (prev.includes(skillId)) return prev.filter((id) => id !== skillId);
      if (prev.length >= 3) {
        notify(locale === 'zh' ? '单次最多选择 3 个 Skill（防配额浪费）' : 'Max 3 skills per eval run');
        return prev;
      }
      return [...prev, skillId];
    });
  };

  const handleRunEval = async () => {
    if (!hub || evalSelectedIds.length === 0) return;
    const res = await callTool('app_run_eval', {
      mode: evalMode,
      skillIds: evalSelectedIds,
      customPrompt: evalPrompt.trim() || undefined,
      workspacePath: hub.workspacePath ?? undefined,
    });
    if (res?.['history']) {
      onUpdateHub({ ...hub, evalHistory: res['history'] as HubData['evalHistory'] });
      notify(locale === 'zh' ? '评测完成' : 'Benchmark complete');
    }
  };

  const handleDeleteEval = async (runId: string) => {
    if (!hub) return;
    const res = await callTool('app_delete_eval_run', { runId });
    if (res?.['history']) {
      onUpdateHub({ ...hub, evalHistory: res['history'] as HubData['evalHistory'] });
    }
  };

  const filteredSkills = useMemo(() => {
    if (!hub) return [];
    const q = query.trim().toLowerCase();
    const { rawTerms, expandedTerms } = expandSearchTerms(q);
    const list = hub.skills.filter((s) => {
      if (toolFilter !== 'all' && !s.tools.includes(toolFilter)) return false;
      if (!q) return true;
      const hay = `${s.name} ${s.description} ${s.category} ${s.tools.join(' ')}`.toLowerCase();
      if (hay.includes(q)) return true;
      if (rawTerms.every((term) => hay.includes(term))) return true;
      return expandedTerms.some((syn) => hay.includes(syn));
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'newest') return (b.installedAtMs ?? 0) - (a.installedAtMs ?? 0) || a.name.localeCompare(b.name);
      if (sortBy === 'oldest') return (a.installedAtMs ?? 0) - (b.installedAtMs ?? 0) || a.name.localeCompare(b.name);
      if (sortBy === 'tokens') return b.tokens - a.tokens || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
  }, [hub, query, toolFilter, sortBy]);

  const groups = useMemo(() => {
    if (!hub) return { active: [], recommended: [], attention: [], all: [] };
    const recSet = new Set(hub.recommendation.recommendedSkillIds);
    const active = filteredSkills.filter((s) => s.enabledGlobal || s.enabledWorkspace);
    const recommended = filteredSkills.filter((s) => recSet.has(s.id) && s.risk !== 'critical');
    const attention = filteredSkills.filter(
      (s) => s.risk !== 'safe' || s.shadowedLevel !== null || s.parseError !== null,
    );
    return { active, recommended, attention, all: filteredSkills };
  }, [hub, filteredSkills]);

  const quickTopSkills = useMemo(() => {
    if (!hub) return [];
    if (query.trim()) return filteredSkills.slice(0, 7);
    // Prioritize recommended + unique external skills when query is empty
    const recSet = new Set(hub.recommendation.recommendedSkillIds);
    const sorted = [...hub.skills].sort((a, b) => {
      const score = (s: CompactSkill) =>
        (recSet.has(s.id) ? 30 : 0) +
        (s.tools.some((x) => x === 'claude' || x === 'codex' || x === 'cursor') ? 10 : 0) +
        (s.enabledGlobal || s.enabledWorkspace ? 5 : 0) -
        (s.risk === 'critical' ? 50 : 0);
      return score(b) - score(a);
    });
    return sorted.slice(0, 6);
  }, [hub, query, filteredSkills]);

  if (!hub) {
    return (
      <div className="lg-stage" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span className="lg-chip">{t.loading}</span>
      </div>
    );
  }

  const budgetColor =
    hub.summary.budgetPercent >= 95
      ? '#f87171'
      : hub.summary.budgetPercent >= 70
        ? '#fbbf24'
        : '#34d399';

  const totalActive = hub.summary.activeGlobalCount + hub.summary.activeWorkspaceCount;
  const hasCritical = hub.summary.countsBySeverity.critical > 0 || hub.summary.nativeGlobalOverloaded;
  const dockExpanded = dockHover || activePopover !== null;

  const onDockEnter = () => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    setDockHover(true);
  };

  const onDockLeave = () => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => setDockHover(false), 240);
  };

  const openFullAt = (targetTab: typeof tab) => {
    setTab(targetTab);
    setActivePopover(null);
    setViewMode('full');
  };

  const detailDrawer = detailSkill && (
    <div className="sb-drawer-backdrop" onClick={() => setDetailSkill(null)}>
      <div className="sb-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="sb-header" style={{ padding: 0, border: 'none', background: 'transparent' }}>
          <h2 className="sb-title">{detailSkill.name}</h2>
          <button className="sb-btn" onClick={() => setDetailSkill(null)}>
            {t.close}
          </button>
        </div>
        <div className="sb-actions">
          <button className="sb-btn" onClick={() => handleOpenSourceFile(detailSkill.canonicalPath)}>
            {t.openFile}
          </button>
          {canMessage && (
            <button className="sb-btn primary" onClick={() => handleBorrowInChat(detailSkill)}>
              {t.borrowNow}
            </button>
          )}
          {detailSkill.risk === 'critical' && (
            <button
              className="sb-btn danger"
              disabled={busy}
              onClick={() => handleToggleSkill(detailSkill, true, true)}
            >
              {t.unlockEnable}
            </button>
          )}
        </div>
        <div className="sb-row-desc">{detailSkill.canonicalPath}</div>
        {(detailSkill.installedAt || detailSkill.updatedAt) && (
          <div className="sb-actions">
            {detailSkill.installedAt && (
              <span className="sb-badge">
                {t.installedOn}: {detailSkill.installedAt}
              </span>
            )}
            {detailSkill.updatedAt && (
              <span className="sb-badge">
                {t.updatedOn}: {detailSkill.updatedAt}
              </span>
            )}
          </div>
        )}

        {!detail ? (
          <div>{t.loading}</div>
        ) : (
          <>
            <div className="sb-section-title">{t.detailIssues}</div>
            {detail.issues.length === 0 ? (
              <div className="sb-badge ok">{t.noIssues}</div>
            ) : (
              detail.issues.map((iss, idx) => (
                <div className="sb-card" key={idx} style={{ padding: 8, marginBottom: 4 }}>
                  <span className={`sb-badge ${iss.severity === 'critical' ? 'danger' : 'warn'}`}>
                    {iss.code}
                  </span>{' '}
                  <span>{iss.message}</span>
                  {iss.evidence && <div className="sb-row-desc">{iss.evidence}</div>}
                </div>
              ))
            )}

            {detail.adaptedPreview && (
              <>
                <div className="sb-section-title">{t.detailAdapted}</div>
                <pre className="sb-pre">{detail.adaptedPreview}</pre>
              </>
            )}

            <div className="sb-section-title">{t.detailRaw}</div>
            <pre className="sb-pre">{detail.rawContent}</pre>
          </>
        )}
      </div>
    </div>
  );

  // =========================================================================
  // VIEW 1 (DEFAULT): Minimalist Apple Liquid Glass Edge Capsule + Popover
  // =========================================================================
  if (viewMode === 'capsule') {
    return (
      <div className="lg-stage">
        {activePopover && (
          <div className="lg-stage-dismiss" onClick={() => setActivePopover(null)} />
        )}

        <div
          className="lg-edge-anchor"
          onMouseEnter={onDockEnter}
          onMouseLeave={onDockLeave}
        >
          {/* Slide-out Liquid Glass Micro-Card */}
          {activePopover && (
            <div className="lg-popover" onClick={(e) => e.stopPropagation()}>
              {activePopover === 'search' && (
                <>
                  <div className="lg-pop-head">
                    <div className="lg-pop-title">
                      <span>{t.quickBridge}</span>
                      <span className="lg-chip">
                        {totalActive} / {hub.summary.totalSkills}
                      </span>
                    </div>
                    <div className="lg-scope-seg">
                      <button
                        className={scope === 'global' ? 'active' : ''}
                        onClick={() => setScope('global')}
                      >
                        G
                      </button>
                      {hub.workspacePath && (
                        <button
                          className={scope === 'workspace' ? 'active' : ''}
                          onClick={() => setScope('workspace')}
                        >
                          W
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="lg-pop-body">
                    <div className="lg-search-wrap">
                      <span className="lg-search-icon">
                        <IconSearch />
                      </span>
                      <input
                        className="lg-search"
                        autoFocus
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={t.quickSearchHint}
                      />
                    </div>

                    {quickTopSkills.length === 0 ? (
                      <div className="lg-micro-meta" style={{ padding: '12px 4px', textAlign: 'center' }}>
                        {t.empty}
                      </div>
                    ) : (
                      quickTopSkills.map((sk) => {
                        const isActive = scope === 'global' ? sk.enabledGlobal : sk.enabledWorkspace;
                        const isNativeFixed =
                          (scope === 'global' && sk.mountMode === 'native-global') ||
                          (scope === 'workspace' && sk.mountMode === 'native-workspace');
                        return (
                          <div className="lg-micro-row" key={sk.id}>
                            <div className="lg-micro-main" onClick={() => handleOpenDetail(sk)}>
                              <div className="lg-micro-name">
                                <span>{sk.name}</span>
                                {sk.risk === 'critical' && <span className="lg-chip danger">!</span>}
                              </div>
                              <div className="lg-micro-meta">
                                {sk.tools.slice(0, 2).join(' · ')} · ~{sk.tokens}t
                              </div>
                            </div>
                            <div className="lg-micro-ctrl">
                              {canMessage && sk.risk !== 'critical' && (
                                <button
                                  className="lg-bolt-btn"
                                  title={t.borrowNow}
                                  onClick={() => handleBorrowInChat(sk)}
                                >
                                  <IconBolt />
                                </button>
                              )}
                              {isNativeFixed ? (
                                <span className="lg-chip ok">●</span>
                              ) : (
                                <button
                                  className={`lg-switch ${isActive ? 'on' : ''}`}
                                  disabled={busy || (!isActive && sk.risk === 'critical')}
                                  title={isActive ? t.disable : t.enable}
                                  onClick={() => handleToggleSkill(sk, !isActive)}
                                />
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}

                    {hub.recommendation.recommendedSkillIds.length > 0 && !query.trim() && (
                      <div className="lg-notice-pill">
                        <span>
                          {t.recNotice.replace(
                            '{n}',
                            String(hub.recommendation.recommendedSkillIds.length),
                          )}
                        </span>
                        <button
                          className="lg-pill-btn"
                          disabled={busy}
                          onClick={handleEnableRecommended}
                        >
                          {t.enable}
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {activePopover === 'presets' && (
                <>
                  <div className="lg-pop-head">
                    <div className="lg-pop-title">
                      <span>{t.tabPresets}</span>
                      <span className="lg-chip">{hub.presets.length}</span>
                    </div>
                    <button className="lg-pill-btn" onClick={() => openFullAt('presets')}>
                      {t.expandFull}
                    </button>
                  </div>
                  <div className="lg-pop-body">
                    {hub.presets.length === 0 ? (
                      <div className="lg-notice-pill">
                        <span>{locale === 'zh' ? '暂无场景 Preset' : 'No presets saved yet'}</span>
                        <button className="lg-pill-btn" onClick={() => openFullAt('presets')}>
                          +
                        </button>
                      </div>
                    ) : (
                      hub.presets.map((p) => (
                        <div className="lg-micro-row" key={p.id}>
                          <div className="lg-micro-main">
                            <div className="lg-micro-name">{p.name}</div>
                            <div className="lg-micro-meta">
                              {p.scope} · {p.skillIds.length} skills
                            </div>
                          </div>
                          <button
                            className="lg-pill-btn"
                            disabled={busy}
                            onClick={() => handleApplyPreset(p.id)}
                          >
                            {t.apply}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}

              {activePopover === 'audit' && (
                <>
                  <div className="lg-pop-head">
                    <div className="lg-pop-title">
                      <span>{t.dockAudit}</span>
                      <span
                        className={`lg-chip ${
                          hub.summary.budgetPercent >= 95
                            ? 'danger'
                            : hub.summary.budgetPercent >= 70
                              ? 'warn'
                              : 'ok'
                        }`}
                      >
                        {hub.summary.budgetPercent}%
                      </span>
                    </div>
                    <button className="lg-pill-btn" onClick={handleRefresh} disabled={busy}>
                      {t.refresh}
                    </button>
                  </div>
                  <div className="lg-pop-body">
                    <div className="lg-micro-row">
                      <div className="lg-micro-main">
                        <div className="lg-micro-name">
                          {hub.summary.nativeGlobalOverloaded ? t.budgetOverload : t.budgetHealthy}
                        </div>
                        <div className="lg-micro-meta">
                          {hub.summary.activeEstimatedTokens} / {hub.summary.budgetLimitTokens} tokens ·{' '}
                          {hub.diagnostics.scannedRootCount} roots ({hub.diagnostics.durationMs}ms)
                        </div>
                      </div>
                    </div>

                    <div className="lg-micro-row">
                      <div className="lg-micro-main">
                        <div className="lg-micro-name">
                          {locale === 'zh' ? '安全与冲突体检' : 'Security & Conflicts'}
                        </div>
                        <div className="lg-micro-meta">
                          Critical: {hub.summary.countsBySeverity.critical} · Warn:{' '}
                          {hub.summary.countsBySeverity.warn} · Conflicts:{' '}
                          {hub.conflictSuggestions.length}
                        </div>
                      </div>
                      <button className="lg-pill-btn" onClick={() => openFullAt('audit')}>
                        {t.expandFull}
                      </button>
                    </div>

                    {hub.vaultSummary.totalCount > 0 && (
                      <div className="lg-notice-pill">
                        <span>
                          Vault: {hub.vaultSummary.totalCount}{' '}
                          {locale === 'zh' ? '项可无损收纳' : 'native entries'}
                        </span>
                        <button className="lg-pill-btn" onClick={() => openFullAt('vault')}>
                          {t.goVault}
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Minimal Ambient Edge Pill -> Expands Smoothly on Hover */}
          <div className={`lg-dock ${dockExpanded ? 'expanded' : ''}`}>
            <button
              className="lg-ring-btn"
              title={`${hub.summary.activeEstimatedTokens} / ${hub.summary.budgetLimitTokens} tokens (${hub.summary.budgetPercent}%)`}
              onClick={() => setActivePopover((cur) => (cur ? null : 'search'))}
            >
              <BudgetRingSvg percent={hub.summary.budgetPercent} color={budgetColor} />
              {hasCritical && <span className="lg-alert-dot" />}
            </button>

            <div className="lg-dock-actions">
              <div className="lg-dock-divider" />
              <button
                className={`lg-icon-btn ${activePopover === 'search' ? 'active' : ''}`}
                title={t.dockSearch}
                onClick={() => setActivePopover((cur) => (cur === 'search' ? null : 'search'))}
              >
                <IconSearch />
              </button>
              <button
                className={`lg-icon-btn ${activePopover === 'presets' ? 'active' : ''}`}
                title={t.dockPresets}
                onClick={() => setActivePopover((cur) => (cur === 'presets' ? null : 'presets'))}
              >
                <IconLayers />
              </button>
              <button
                className={`lg-icon-btn ${activePopover === 'audit' ? 'active' : ''}`}
                title={t.dockAudit}
                onClick={() => setActivePopover((cur) => (cur === 'audit' ? null : 'audit'))}
              >
                <IconShield />
                {(hub.summary.countsBySeverity.critical > 0 || hub.summary.nativeGlobalOverloaded) && (
                  <span
                    className={`lg-icon-badge ${hub.summary.countsBySeverity.critical > 0 ? 'crit' : ''}`}
                  />
                )}
              </button>
              <button
                className="lg-icon-btn"
                title={t.dockExpand}
                onClick={() => openFullAt('skills')}
              >
                <IconExpand />
              </button>
            </div>
          </div>
        </div>

        {detailDrawer}
        {toast && <div className="sb-toast">{toast}</div>}
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: Full 5-Tab Studio (with 1-click collapse back to Edge Capsule)
  // =========================================================================
  const renderSkillRow = (skill: CompactSkill, extraHint?: string) => {
    const isActive = scope === 'global' ? skill.enabledGlobal : skill.enabledWorkspace;
    const isNativeFixed =
      (scope === 'global' && skill.mountMode === 'native-global') ||
      (scope === 'workspace' && skill.mountMode === 'native-workspace');

    return (
      <div className="sb-row" key={`${skill.id}-${extraHint ?? ''}`}>
        <div className="sb-row-main" onClick={() => handleOpenDetail(skill)}>
          <div className="sb-row-name">
            <span>{skill.name}</span>
            {skill.tools.map((tool) => (
              <span className="sb-badge info" key={tool}>
                {tool}
              </span>
            ))}
            <span className="sb-badge">{skill.category}</span>
            <span className="sb-badge">~{skill.tokens}t</span>
            {skill.installedAt && <span className="sb-badge">{skill.installedAt}</span>}
            {skill.risk === 'critical' && <span className="sb-badge danger">{t.lockedHighRisk}</span>}
            {skill.risk === 'warn' && <span className="sb-badge warn">warn</span>}
            {skill.shadowedLevel !== null && (
              <span className="sb-badge warn">shadowed L{skill.shadowedLevel}</span>
            )}
          </div>
          <div className="sb-row-desc">{extraHint || skill.description}</div>
        </div>
        <div className="sb-row-ctrl">
          {canMessage && skill.risk !== 'critical' && (
            <button
              className="lg-bolt-btn"
              title={t.borrowNow}
              onClick={() => handleBorrowInChat(skill)}
            >
              <IconBolt />
            </button>
          )}
          {isNativeFixed ? (
            <span className="sb-badge ok">{t.nativeFixed}</span>
          ) : skill.risk === 'critical' && !isActive ? (
            <button
              className="sb-btn danger"
              onClick={() => handleOpenDetail(skill)}
            >
              {t.lockedHighRisk}
            </button>
          ) : (
            <button
              className={`lg-switch ${isActive ? 'on' : ''}`}
              disabled={busy}
              title={isActive ? t.disable : t.enable}
              onClick={() => handleToggleSkill(skill, !isActive)}
            />
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="sb-shell">
      {/* Compact single-row responsive topbar */}
      <div className="sb-topbar">
        <div className="sb-brand">
          <h1 className="sb-title">{t.title}</h1>
        </div>
        <div className="sb-topbar-right">
          <div className="lg-scope-seg">
            <button
              className={scope === 'global' ? 'active' : ''}
              onClick={() => setScope('global')}
            >
              {locale === 'zh' ? '全局' : 'Global'}
            </button>
            {hub.workspacePath && (
              <button
                className={scope === 'workspace' ? 'active' : ''}
                onClick={() => setScope('workspace')}
              >
                {locale === 'zh' ? '项目' : 'WS'}
              </button>
            )}
          </div>
          <button
            className="lg-icon-btn"
            disabled={busy}
            title={t.refresh}
            onClick={handleRefresh}
          >
            <IconRefresh />
          </button>
          <button
            className="lg-icon-btn"
            style={{ fontSize: 11, fontWeight: 600 }}
            title="Switch Language"
            onClick={onToggleLocale}
          >
            {locale === 'zh' ? 'EN' : '中'}
          </button>
          <button
            className="lg-icon-btn"
            title={t.collapseToEdge}
            onClick={() => setViewMode('capsule')}
          >
            <IconCollapse />
          </button>
        </div>
      </div>

      {/* Responsive Liquid Glass KPI Strip */}
      <div className="sb-kpi-grid">
        <div className="sb-kpi-card">
          <div className="sb-kpi-label">{t.budgetLabel}</div>
          <div className="sb-kpi-val">
            <span style={{ color: budgetColor }}>{hub.summary.budgetPercent}%</span>
            <span className="sb-kpi-sub">
              {hub.summary.activeEstimatedTokens}/{hub.summary.budgetLimitTokens}t
            </span>
          </div>
          <div className="sb-progress-track">
            <div
              className="sb-progress-fill"
              style={{
                width: `${Math.min(100, hub.summary.budgetPercent)}%`,
                background: budgetColor,
              }}
            />
          </div>
        </div>

        <div className="sb-kpi-card">
          <div className="sb-kpi-label">{t.activeCount} / {t.totalFound}</div>
          <div className="sb-kpi-val">
            <span>{totalActive}</span>
            <span className="sb-kpi-sub">/ {hub.summary.totalSkills}</span>
          </div>
        </div>

        <div className="sb-kpi-card">
          <div className="sb-kpi-label">{locale === 'zh' ? '扫描与告警' : 'Scan & Alerts'}</div>
          <div className="sb-kpi-val">
            <span style={{ color: hub.summary.countsBySeverity.critical > 0 ? 'var(--lg-danger)' : 'var(--lg-ok)' }}>
              {hub.summary.countsBySeverity.critical}
            </span>
            <span className="sb-kpi-sub">
              crit · {hub.diagnostics.durationMs}ms
            </span>
          </div>
        </div>
      </div>

      <div className="sb-tabs">
        <button className={`sb-tab ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
          {t.tabSkills} ({hub.summary.totalSkills})
        </button>
        <button className={`sb-tab ${tab === 'presets' ? 'active' : ''}`} onClick={() => setTab('presets')}>
          {t.tabPresets} ({hub.presets.length})
        </button>
        <button className={`sb-tab ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
          {t.tabAudit} ({hub.summary.countsBySeverity.critical + hub.summary.countsBySeverity.warn})
        </button>
        <button className={`sb-tab ${tab === 'vault' ? 'active' : ''}`} onClick={() => setTab('vault')}>
          {t.tabVault} ({hub.vaultSummary.totalCount})
        </button>
        <button className={`sb-tab ${tab === 'eval' ? 'active' : ''}`} onClick={() => setTab('eval')}>
          {t.tabEval} ({hub.evalHistory?.length ?? 0})
        </button>
      </div>

      <div className="sb-body">
        {hub.summary.nativeGlobalOverloaded && tab !== 'vault' && (
          <div className="sb-banner">
            <span>{t.overloadBanner.replace('{n}', String(hub.summary.nativeGlobalDirCount))}</span>
            <button className="sb-btn primary" onClick={() => setTab('vault')}>
              {t.goVault}
            </button>
          </div>
        )}
        {!hub.summary.nativeGlobalOverloaded && totalActive === 0 && tab === 'skills' && (
          <div className="sb-banner ok">
            <span>{t.zeroActiveTip}</span>
          </div>
        )}

        {tab === 'skills' && (
          <>
            <div className="sb-toolbar">
              <input
                className="sb-input"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAllLimit(40);
                }}
                placeholder={t.searchPlaceholder}
              />
              <select
                className="sb-btn"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                aria-label="Sort skills"
              >
                <option value="name">{t.sortName}</option>
                <option value="newest">{t.sortNewest}</option>
                <option value="oldest">{t.sortOldest}</option>
                <option value="tokens">{t.sortTokens}</option>
              </select>
            </div>

            <div className="sb-pills">
              <button
                className={`sb-pill ${toolFilter === 'all' ? 'active' : ''}`}
                onClick={() => setToolFilter('all')}
              >
                {t.allSources} ({hub.summary.totalSkills})
              </button>
              {Object.entries(hub.summary.toolCounts)
                .sort((a, b) => b[1] - a[1])
                .map(([tool, count]) => (
                  <button
                    key={tool}
                    className={`sb-pill ${toolFilter === tool ? 'active' : ''}`}
                    onClick={() => setToolFilter(tool)}
                  >
                    {tool} ({count})
                  </button>
                ))}
            </div>

            <div className="sb-section">
              <div
                className="sb-section-head"
                onClick={() => setCollapsed((c) => ({ ...c, active: !c.active }))}
              >
                <span className="sb-section-title">
                  {collapsed.active ? '▸' : '▾'} {t.secActive} ({groups.active.length})
                </span>
              </div>
              {!collapsed.active && (
                <div className="sb-list">
                  {groups.active.slice(0, 30).map((s) => renderSkillRow(s))}
                  {groups.active.length === 0 && <div className="sb-row">{t.empty}</div>}
                </div>
              )}
            </div>

            {groups.recommended.length > 0 && (
              <div className="sb-section">
                <div
                  className="sb-section-head"
                  onClick={() => setCollapsed((c) => ({ ...c, recommended: !c.recommended }))}
                >
                  <span className="sb-section-title">
                    {collapsed.recommended ? '▸' : '▾'} {t.secRecommended} ({groups.recommended.length})
                  </span>
                  <button
                    className="sb-btn primary"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleEnableRecommended();
                    }}
                  >
                    {t.enableRecommended}
                  </button>
                </div>
                {!collapsed.recommended && (
                  <div className="sb-list">
                    {groups.recommended.map((s) =>
                      renderSkillRow(s, hub.recommendation.reasons[s.id]),
                    )}
                  </div>
                )}
              </div>
            )}

            {groups.attention.length > 0 && (
              <div className="sb-section">
                <div
                  className="sb-section-head"
                  onClick={() => setCollapsed((c) => ({ ...c, attention: !c.attention }))}
                >
                  <span className="sb-section-title">
                    {collapsed.attention ? '▸' : '▾'} {t.secAttention} ({groups.attention.length})
                  </span>
                  {hub.conflictSuggestions.length > 0 && (
                    <button
                      className="sb-btn"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleResolveConflicts();
                      }}
                    >
                      {t.resolveConflicts}
                    </button>
                  )}
                </div>
                {!collapsed.attention && (
                  <div className="sb-list">
                    {groups.attention.slice(0, 25).map((s) => renderSkillRow(s))}
                  </div>
                )}
              </div>
            )}

            <div className="sb-section">
              <div
                className="sb-section-head"
                onClick={() => setCollapsed((c) => ({ ...c, all: !c.all }))}
              >
                <span className="sb-section-title">
                  {collapsed.all ? '▸' : '▾'} {t.secAll} ({groups.all.length})
                </span>
              </div>
              {!collapsed.all && (
                <div className="sb-list">
                  {groups.all.slice(0, allLimit).map((s) => renderSkillRow(s))}
                  {groups.all.length === 0 && <div className="sb-row">{t.empty}</div>}
                  {groups.all.length > allLimit && (
                    <div className="sb-row">
                      <button className="sb-btn" onClick={() => setAllLimit((n) => n + 50)}>
                        {t.showMore} ({groups.all.length - allLimit})
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'presets' && (
          <>
            <div className="sb-card">
              <div className="sb-toolbar">
                <input
                  className="sb-input"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder={t.presetName}
                />
                <input
                  className="sb-input"
                  value={presetDesc}
                  onChange={(e) => setPresetDesc(e.target.value)}
                  placeholder={t.presetDesc}
                />
                <button className="sb-btn primary" disabled={busy || !presetName.trim()} onClick={handleSavePreset}>
                  {t.saveCurrentPreset}
                </button>
              </div>
              <button className="sb-btn" disabled={busy} onClick={handleDetachScope}>
                {t.detachScope}
              </button>
            </div>

            {hub.presets.map((p) => (
              <div className="sb-card" key={p.id}>
                <div className="sb-row-name">
                  <span>{p.name}</span>
                  <span className="sb-badge info">{p.scope}</span>
                  <span className="sb-badge">{p.skillIds.length} skills</span>
                </div>
                {p.description && <div className="sb-row-desc">{p.description}</div>}
                <div className="sb-actions" style={{ marginTop: 8 }}>
                  <button className="sb-btn primary" disabled={busy} onClick={() => handleApplyPreset(p.id)}>
                    {t.apply}
                  </button>
                  <button className="sb-btn danger" disabled={busy} onClick={() => handleDeletePreset(p.id)}>
                    {t.delete}
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

        {tab === 'audit' && (
          <>
            <div className="sb-card">
              <div className="sb-section-title" style={{ marginBottom: 8 }}>{t.customRootsTitle}</div>
              <div className="sb-toolbar">
                <input
                  className="sb-input"
                  value={newRoot}
                  onChange={(e) => setNewRoot(e.target.value)}
                  placeholder={t.addRootPlaceholder}
                />
                <button
                  className="sb-btn primary"
                  disabled={busy || !newRoot.trim()}
                  onClick={() => handleUpdateCustomRoots([...hub.customRoots, newRoot.trim()])}
                >
                  {t.add}
                </button>
              </div>
              {hub.customRoots.map((r) => (
                <div className="sb-row" key={r}>
                  <span>{r}</span>
                  <button
                    className="sb-btn danger"
                    disabled={busy}
                    onClick={() => handleUpdateCustomRoots(hub.customRoots.filter((x) => x !== r))}
                  >
                    {t.delete}
                  </button>
                </div>
              ))}
            </div>

            <div className="sb-card">
              <div className="sb-section-title" style={{ marginBottom: 8 }}>{t.diagnosticsTitle}</div>
              <div>Roots scanned: {hub.diagnostics.scannedRootCount} ({hub.diagnostics.durationMs}ms)</div>
              <div>Skipped (blacklist/EACCES/ELOOP): {hub.diagnostics.skippedCount}</div>
              <div>Broken symlinks: {hub.diagnostics.brokenSymlinks.length}</div>
              <div>Parse errors: {hub.diagnostics.parseErrors.length}</div>
              <pre className="sb-pre" style={{ marginTop: 8 }}>
                {hub.diagnostics.scannedRoots.join('\n')}
              </pre>
            </div>
          </>
        )}

        {tab === 'vault' && (
          <>
            {/* Real Ground-Truth Input Tokens Measurement Card */}
            <div className="sb-card">
              <div className="sb-section-head" style={{ padding: '0 0 8px 0', cursor: 'default' }}>
                <span className="sb-section-title">{t.realTokenTitle}</span>
                <button
                  className="sb-btn primary"
                  disabled={busy || measuringTokens || !hub.evalEnv?.agyAvailable}
                  onClick={() => handleMeasureRealTokens()}
                >
                  {measuringTokens ? t.measuringTokens : t.measureRealBtn}
                </button>
              </div>
              {(() => {
                const probes = hub.tokenProbes ?? [];
                if (probes.length === 0) {
                  return (
                    <div className="sb-row-desc">
                      {locale === 'zh'
                        ? '归档前点一次、归档后再点一次，直接用真实 agy 会话对比实际省了多少 input_tokens（不靠拍脑袋估算）。'
                        : 'Measure once before archiving and once after to verify real agy session input_tokens savings.'}
                    </div>
                  );
                }
                const latest = probes[0]!;
                const prev = probes[1];
                const diff = prev ? latest.inputTokens - prev.inputTokens : null;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="sb-actions">
                      <span className="sb-badge info">
                        {locale === 'zh' ? '最新实测' : 'Latest'}: {latest.inputTokens.toLocaleString()} input_tokens
                      </span>
                      <span className="sb-badge">
                        {latest.activeSkillCount} active · {(latest.durationMs / 1000).toFixed(1)}s
                      </span>
                      {diff !== null && (
                        <span className={`sb-badge ${diff < 0 ? 'ok' : diff > 0 ? 'warn' : ''}`}>
                          Δ {diff > 0 ? '+' : ''}{diff.toLocaleString()} tokens
                          {prev && prev.inputTokens > 0
                            ? ` (${Math.round((diff / prev.inputTokens) * 100)}%)`
                            : ''}
                        </span>
                      )}
                    </div>
                    {probes.slice(0, 4).map((p, idx) => (
                      <div className="sb-path" key={`${p.measuredAt}-${idx}`}>
                        • {p.label} → <strong>{p.inputTokens.toLocaleString()}</strong> input_tokens ({p.activeSkillCount} active, est. {p.estimatedSkillTokens}t)
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            {/* Post-archive immediate impact report */}
            {lastVaultImpact && (
              <div className="sb-card" style={{ borderColor: 'rgba(52, 211, 153, 0.38)' }}>
                <div className="sb-section-head" style={{ padding: '0 0 8px 0', cursor: 'default' }}>
                  <span className="sb-section-title" style={{ color: 'var(--lg-ok)' }}>
                    {t.archiveImpactTitle}
                  </span>
                  <button
                    className="sb-btn primary"
                    disabled={busy || measuringTokens || !hub.evalEnv?.agyAvailable}
                    onClick={() => handleMeasureRealTokens(locale === 'zh' ? '归档后实测' : 'After archive')}
                  >
                    {measuringTokens ? t.measuringTokens : t.measureRealBtn}
                  </button>
                </div>
                <div className="sb-actions" style={{ marginBottom: 6 }}>
                  <span className="sb-badge ok">
                    {locale === 'zh' ? '已归档' : 'Archived'}: {lastVaultImpact.archivedCount}
                  </span>
                  <span className="sb-badge info">
                    Active: {lastVaultImpact.beforeActiveCount} → {lastVaultImpact.afterActiveCount}
                  </span>
                  <span className="sb-badge ok">
                    Est. Tokens: {lastVaultImpact.beforeEstimatedTokens} → {lastVaultImpact.afterEstimatedTokens} (
                    {lastVaultImpact.deltaEstimatedTokens})
                  </span>
                  {lastVaultImpact.protectedSkippedCount > 0 && (
                    <span className="sb-badge warn">
                      {locale === 'zh' ? '防断链保留' : 'Protected'}: {lastVaultImpact.protectedSkippedCount}
                    </span>
                  )}
                </div>
                {lastVaultImpact.remainingNativeCount > 0 && (
                  <div className="sb-row-desc" style={{ color: 'var(--lg-warn)' }}>
                    {locale === 'zh'
                      ? `注意：其他原生全局目录仍剩余 ${lastVaultImpact.remainingNativeCount} 项未归档，若未全部清理则真实 Token 暂不会明显下降。`
                      : `Note: ${lastVaultImpact.remainingNativeCount} archivable entries remain in other native global directories.`}
                  </div>
                )}
                <div className="sb-path">Restore script: {lastVaultImpact.restoreScriptPath}</div>
              </div>
            )}

            {/* Multi-directory breakdown card */}
            <div className="sb-card">
              <p style={{ marginTop: 0, color: 'var(--lg-text-muted)', fontSize: 12 }}>{t.vaultExplain}</p>
              <div className="sb-path">Vault Root: {hub.vaultSummary.vaultRoot}</div>
              <div className="sb-actions" style={{ margin: '10px 0' }}>
                <span className="sb-badge">Total: {hub.vaultSummary.totalCount}</span>
                <span className="sb-badge ok">Archivable: {hub.vaultSummary.archivableCount}</span>
                {hub.vaultSummary.protectedCount > 0 && (
                  <span className="sb-badge warn">Protected: {hub.vaultSummary.protectedCount}</span>
                )}
                <span className="sb-badge info">Est. ~{hub.vaultSummary.estimatedTokens}t</span>
              </div>

              {(hub.vaultSummary.directories ?? []).map((dir) => (
                <div className="sb-row stackable" key={dir.sourceDir}>
                  <div className="sb-row-main" style={{ cursor: 'default' }}>
                    <div className="sb-row-name">
                      <span>{dir.label}</span>
                      <span className={`sb-badge ${dir.archivableCount > 0 ? 'warn' : 'ok'}`}>
                        {dir.totalCount} items (~{dir.estimatedTokens}t)
                      </span>
                      {dir.protectedCount > 0 && (
                        <span className="sb-badge info">
                          {locale === 'zh' ? `自动保护 ${dir.protectedCount} 项防断链` : `${dir.protectedCount} protected`}
                        </span>
                      )}
                    </div>
                    <div className="sb-path">{dir.sourceDir}</div>
                    {dir.protectedItems.length > 0 && (
                      <div className="sb-row-desc">
                        {locale === 'zh' ? '外部工具引用保留：' : 'Kept for external refs: '}
                        {dir.protectedItems
                          .slice(0, 4)
                          .map((pi) => `${pi.name} (${pi.protectedBy.join(', ')})`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                  <div className="sb-row-ctrl">
                    <button
                      className="sb-btn primary"
                      disabled={busy || dir.archivableCount === 0}
                      onClick={() => handleVaultArchive(dir.sourceDir)}
                    >
                      {t.vaultArchiveDir} ({dir.archivableCount})
                    </button>
                  </div>
                </div>
              ))}

              <div style={{ marginTop: 10 }}>
                <button
                  className="sb-btn primary"
                  disabled={busy || hub.vaultSummary.archivableCount === 0}
                  onClick={() => handleVaultArchive()}
                >
                  {t.vaultArchiveAll} ({hub.vaultSummary.archivableCount})
                </button>
              </div>
            </div>

            <div className="sb-card">
              <div className="sb-section-title" style={{ marginBottom: 8 }}>{t.vaultBatches}</div>
              {hub.vaultSummary.existingBatches.length === 0 ? (
                <div className="sb-row-desc">{t.empty}</div>
              ) : (
                hub.vaultSummary.existingBatches.map((b) => (
                  <div className="sb-row stackable" key={b.batchId}>
                    <div className="sb-row-main" style={{ cursor: 'default' }}>
                      <div className="sb-row-name">
                        <span>{b.batchId}</span>
                        <span className="sb-badge ok">{b.itemCount} items</span>
                      </div>
                      <div className="sb-path">From: {b.sourceDir}</div>
                      <div className="sb-path">{b.vaultDir}/restore.mjs</div>
                    </div>
                    <div className="sb-row-ctrl">
                      <button
                        className="sb-btn"
                        disabled={busy}
                        onClick={() => handleVaultRollback(b.batchId)}
                      >
                        {t.vaultRollback}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === 'eval' && (
          <>
            <div className="sb-card">
              <div className="sb-row-name" style={{ marginBottom: 8 }}>
                <span>{t.tabEval}</span>
                {hub.evalEnv?.agyAvailable ? (
                  <span className="sb-badge ok">agy {hub.evalEnv.agyVersion}</span>
                ) : (
                  <span className="sb-badge warn">agy CLI not found (L2 Sim still works)</span>
                )}
              </div>

              <div className="sb-pills">
                <button
                  className={`sb-pill ${evalMode === 'l2-sim' ? 'active' : ''}`}
                  onClick={() => setEvalMode('l2-sim')}
                >
                  {t.evalModeL2Sim}
                </button>
                <button
                  className={`sb-pill ${evalMode === 'l2-llm' ? 'active' : ''}`}
                  disabled={!hub.evalEnv?.agyAvailable}
                  onClick={() => setEvalMode('l2-llm')}
                >
                  {t.evalModeL2Llm}
                </button>
                <button
                  className={`sb-pill ${evalMode === 'l3-ab' ? 'active' : ''}`}
                  disabled={!hub.evalEnv?.agyAvailable}
                  onClick={() => setEvalMode('l3-ab')}
                >
                  {t.evalModeL3Ab}
                </button>
              </div>

              <div className="sb-row-desc" style={{ marginBottom: 6 }}>
                {t.evalPickHint} ({evalSelectedIds.length}/3)
              </div>
              <div className="sb-toolbar">
                <input
                  className="sb-input"
                  value={evalSearch}
                  onChange={(e) => setEvalSearch(e.target.value)}
                  placeholder={t.searchPlaceholder}
                />
              </div>

              <div className="sb-pills">
                {hub.skills
                  .filter((s) => {
                    const q = evalSearch.trim().toLowerCase();
                    if (!q) return evalSelectedIds.includes(s.id) || s.tools.some((x) => x !== 'antigravity');
                    return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
                  })
                  .slice(0, 18)
                  .map((s) => {
                    const picked = evalSelectedIds.includes(s.id);
                    return (
                      <button
                        key={s.id}
                        className={`sb-pill ${picked ? 'active' : ''}`}
                        onClick={() => handleToggleEvalSelection(s.id)}
                      >
                        {picked ? '✓ ' : '+ '}{s.name}
                      </button>
                    );
                  })}
              </div>

              {evalMode === 'l3-ab' && (
                <div className="sb-toolbar">
                  <input
                    className="sb-input"
                    value={evalPrompt}
                    onChange={(e) => setEvalPrompt(e.target.value)}
                    placeholder={t.evalCustomPrompt}
                  />
                </div>
              )}

              <button
                className="sb-btn primary"
                disabled={busy || evalSelectedIds.length === 0}
                onClick={handleRunEval}
              >
                {t.evalRun} ({evalSelectedIds.length})
              </button>
            </div>

            <div className="sb-card">
              <div className="sb-section-title" style={{ marginBottom: 8 }}>{t.evalHistory}</div>
              {(hub.evalHistory ?? []).length === 0 ? (
                <div className="sb-row-desc">{t.empty}</div>
              ) : (
                (hub.evalHistory ?? []).map((run) => (
                  <div className="sb-card" key={run.runId} style={{ marginBottom: 8 }}>
                    <div className="sb-header" style={{ padding: 0, border: 'none', background: 'transparent', marginBottom: 6 }}>
                      <div className="sb-row-name">
                        <span>{run.runId}</span>
                        <span className="sb-badge info">{run.mode}</span>
                      </div>
                      <button className="sb-btn danger" disabled={busy} onClick={() => handleDeleteEval(run.runId)}>
                        {t.delete}
                      </button>
                    </div>
                    {run.results.map((r) => {
                      const skillObj = hub.skills.find((s) => s.id === r.skillId);
                      const badgeCls =
                        r.verdict === 'recommended' ? 'ok' : r.verdict === 'negative-impact' ? 'danger' : 'warn';
                      const verdictLabel =
                        r.verdict === 'recommended'
                          ? t.verdictRecommended
                          : r.verdict === 'negative-impact'
                            ? t.verdictNegative
                            : t.verdictTuning;
                      return (
                        <div className="sb-row" key={r.skillId}>
                          <div className="sb-row-main">
                            <div className="sb-row-name">
                              <span>{r.skillName}</span>
                              <span className={`sb-badge ${badgeCls}`}>{verdictLabel}</span>
                              {r.f1 !== undefined && <span className="sb-badge">F1 {Math.round(r.f1 * 100)}%</span>}
                              {r.qualityDelta !== undefined && (
                                <span className="sb-badge">
                                  ΔQ {r.qualityDelta >= 0 ? '+' : ''}{r.qualityDelta}
                                </span>
                              )}
                              {r.tokenDelta !== undefined && (
                                <span className="sb-badge">
                                  ΔT {r.tokenDelta >= 0 ? '+' : ''}{r.tokenDelta}
                                </span>
                              )}
                            </div>
                            <div className="sb-row-desc">{r.summary}</div>
                            {r.judgeNotes && <div className="sb-row-desc">{r.judgeNotes}</div>}
                          </div>
                          {skillObj && (() => {
                            const isActInScope = scope === 'global' ? skillObj.enabledGlobal : skillObj.enabledWorkspace;
                            const isNativeInScope =
                              (scope === 'global' && skillObj.mountMode === 'native-global') ||
                              (scope === 'workspace' && skillObj.mountMode === 'native-workspace');
                            return (
                              <div className="sb-row-ctrl">
                                {r.verdict === 'recommended' && !isActInScope && (
                                  <button
                                    className="sb-btn primary"
                                    disabled={busy}
                                    onClick={() => handleToggleSkill(skillObj, true)}
                                  >
                                    {t.enable}
                                  </button>
                                )}
                                {r.verdict === 'negative-impact' && isActInScope && !isNativeInScope && (
                                  <button
                                    className="sb-btn danger"
                                    disabled={busy}
                                    onClick={() => handleToggleSkill(skillObj, false)}
                                  >
                                    {t.disable}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>

      {detailDrawer}
      {toast && <div className="sb-toast">{toast}</div>}
    </div>
  );
}
