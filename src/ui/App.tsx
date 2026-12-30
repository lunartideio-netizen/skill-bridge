import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { App } from '@modelcontextprotocol/ext-apps';
import { detectLocale, MESSAGES, type Locale } from './i18n.js';
import type {
  CompactSkill,
  DiffPayload,
  HubData,
  HubInstallPreview,
  LockfileCheckResult,
  OptimizationCandidate,
  SkillDetailPayload,
  SyncTargetTool,
} from './types.js';
import { VirtualSkillList } from './components/VirtualSkillList.js';
import { DetailDrawer } from './components/DetailDrawer.js';
import { HubSyncTab } from './components/HubSyncTab.js';
import { AuditTab } from './components/AuditTab.js';
import { EvalTab, PresetsTab, VaultTab } from './components/VaultEvalPresets.js';

interface AppProps {
  app: App;
  initialData: HubData | null;
  hostLocale?: string;
  hostTheme?: string;
}

type TabId = 'skills' | 'presets' | 'hub' | 'audit' | 'vault' | 'eval';
type SortKey = 'name' | 'newest' | 'oldest' | 'tokens' | 'usage';

function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const encodePath = (p: string) =>
    p
      .split('/')
      .map((seg, i) => (i === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
      .join('/');
  if (normalized.startsWith('//')) return `file:${encodePath(normalized)}`;
  if (normalized.startsWith('/')) return `file://${encodePath(normalized)}`;
  return `file:///${encodePath(normalized)}`;
}

const SearchSvg = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

const RefreshSvg = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </svg>
);

const DockSvg = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12h14" />
    <path d="m13 6 6 6-6 6" />
  </svg>
);

export const SkillBridgeApp: React.FC<AppProps> = ({ app, initialData, hostLocale, hostTheme }) => {
  const [locale, setLocale] = useState<Locale>(() => detectLocale(hostLocale));
  const [data, setData] = useState<HubData | null>(initialData);
  const [scope, setScope] = useState<'global' | 'workspace'>('global');
  const [tab, setTab] = useState<TabId>('skills');
  const [docked, setDocked] = useState(false);

  const [search, setSearch] = useState('');
  const [toolFilter, setToolFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'risk' | 'rec'>('all');
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [selectedIdx, setSelectedIdx] = useState(-1);

  const [busy, setBusy] = useState(false);
  const [measuringTokens, setMeasuringTokens] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetailPayload | null>(null);
  const [lastImpact, setLastImpact] = useState<{
    archivedCount: number;
    protectedSkippedCount: number;
    beforeActiveCount: number;
    afterActiveCount: number;
    beforeEstimatedTokens: number;
    afterEstimatedTokens: number;
  } | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const detailSeqRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const watcherRevRef = useRef<number>(initialData?.watcher?.revision ?? 1);

  const t = MESSAGES[locale];

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  }, []);

  useEffect(() => {
    if (hostTheme) {
      document.documentElement.setAttribute('data-theme', hostTheme === 'light' ? 'light' : 'dark');
    }
  }, [hostTheme]);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      if (initialData.watcher) watcherRevRef.current = initialData.watcher.revision;
    }
  }, [initialData]);

  const callTool = useCallback(
    async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T | null> => {
      try {
        const res = await app.callServerTool({ name, arguments: args });
        if (res.isError) {
          const errText = res.content?.find((c) => c.type === 'text');
          notify((errText && 'text' in errText ? errText.text : '') || `${name} failed`);
          return null;
        }
        return (res.structuredContent ?? null) as T | null;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [app, notify],
  );

  const refresh = useCallback(
    async (forceRefresh = true) => {
      const seqAtStart = mutationSeqRef.current;
      setBusy(true);
      const hub = await callTool<HubData>('open_skill_hub', { forceRefresh });
      // Drop stale refresh responses if a user mutation completed while scan was in-flight
      if (hub && mutationSeqRef.current === seqAtStart) {
        setData(hub);
        if (hub.watcher) watcherRevRef.current = hub.watcher.revision;
      }
      setBusy(false);
    },
    [callTool],
  );

  useEffect(() => {
    if (!data) void refresh(false);
  }, [data, refresh]);

  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden || busy) return;
      const res = await callTool<{ watcher?: { revision: number } }>('app_watcher_status', {});
      if (res?.watcher && res.watcher.revision !== watcherRevRef.current) {
        watcherRevRef.current = res.watcher.revision;
        void refresh(true);
      }
    }, 10_000);
    return () => clearInterval(timer);
  }, [busy, callTool, refresh]);

  const recSet = useMemo(() => new Set(data?.recommendation.recommendedSkillIds ?? []), [data]);

  const filteredSkills = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = data.skills.filter((s) => {
      if (toolFilter !== 'all' && !s.tools.includes(toolFilter)) return false;
      const active = scope === 'global' ? s.enabledGlobal : s.enabledWorkspace;
      if (statusFilter === 'active' && !active) return false;
      if (statusFilter === 'risk' && s.risk === 'safe') return false;
      if (statusFilter === 'rec' && !recSet.has(s.id)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.tools.some((x) => x.toLowerCase().includes(q))
      );
    });

    list.sort((a, b) => {
      if (sortBy === 'newest') return (b.installedAtMs || 0) - (a.installedAtMs || 0) || a.name.localeCompare(b.name);
      if (sortBy === 'oldest') return (a.installedAtMs || Number.MAX_SAFE_INTEGER) - (b.installedAtMs || Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name);
      if (sortBy === 'tokens') return b.tokens - a.tokens || a.name.localeCompare(b.name);
      if (sortBy === 'usage') return b.useCount - a.useCount || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [data, search, toolFilter, statusFilter, scope, sortBy, recSet]);

  const openDetail = useCallback(
    async (skillId: string) => {
      const seq = ++detailSeqRef.current;
      const res = await callTool<SkillDetailPayload>('app_get_skill_detail', { skillId });
      if (res && detailSeqRef.current === seq) setDetail(res);
    },
    [callTool],
  );

  const toggleSkill = useCallback(
    async (skill: CompactSkill, forceHighRisk = false) => {
      mutationSeqRef.current += 1;
      setBusy(true);
      const active = scope === 'global' ? skill.enabledGlobal : skill.enabledWorkspace;
      if (scope === 'global' && skill.mountMode === 'native-global' && active) {
        const res = await callTool<{ hub?: HubData }>('app_toggle_native_skill', {
          skillId: skill.id,
        });
        if (res?.hub) {
          setData(res.hub);
          notify(`${skill.name} → Vault`);
        }
      } else if (forceHighRisk && !active) {
        const res = await callTool<{ hub?: HubData }>('app_force_enable_high_risk', {
          scope,
          skillId: skill.id,
        });
        if (res?.hub) setData(res.hub);
      } else {
        const res = await callTool<{ hub?: HubData }>('toggle_skills', {
          scope,
          enableIds: active ? [] : [skill.id],
          disableIds: active ? [skill.id] : [],
        });
        if (res?.hub) setData(res.hub);
      }
      setBusy(false);
    },
    [callTool, notify, scope],
  );

  const togglePlugin = useCallback(
    async (pluginName: string, enable: boolean) => {
      mutationSeqRef.current += 1;
      setBusy(true);
      const res = await callTool<{ hub?: HubData }>('app_toggle_plugin', {
        pluginName,
        enable,
      });
      if (res?.hub) {
        setData(res.hub);
        notify(`${pluginName} ${enable ? 'ON' : 'OFF'}`);
      }
      setBusy(false);
    },
    [callTool, notify],
  );

  const borrowSkill = useCallback(
    async (skill: CompactSkill) => {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: `Use load_skill_now with skillId "${skill.id}" for this task.` }],
        });
        notify(`→ ${skill.name}`);
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err));
      }
    },
    [app, notify],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') {
        if (detail) setDetail(null);
        else if (inInput) (e.target as HTMLElement).blur();
        return;
      }
      if (inInput) return;
      if (e.key === '/') {
        e.preventDefault();
        setTab('skills');
        searchRef.current?.focus();
      } else if (tab === 'skills' && filteredSkills.length > 0) {
        if (e.key === 'j' || e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedIdx((i) => Math.min(filteredSkills.length - 1, i + 1));
        } else if (e.key === 'k' || e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedIdx((i) => Math.max(0, i - 1));
        } else if (e.key === 'Enter' && selectedIdx >= 0 && filteredSkills[selectedIdx]) {
          e.preventDefault();
          void openDetail(filteredSkills[selectedIdx]!.id);
        } else if (e.key === ' ' && selectedIdx >= 0 && filteredSkills[selectedIdx]) {
          e.preventDefault();
          void toggleSkill(filteredSkills[selectedIdx]!);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail, tab, filteredSkills, selectedIdx, openDetail, toggleSkill]);

  const openFile = useCallback(
    async (filePath: string) => {
      try {
        await app.openLink({ url: toFileUri(filePath) });
      } catch {
        notify(filePath);
      }
    },
    [app, notify],
  );

  if (!data) {
    return (
      <div className="sb-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <span className="sb-badge">{t.loading}</span>
      </div>
    );
  }

  const s = data.summary;
  const activeCount = scope === 'global' ? s.activeGlobalCount : s.activeWorkspaceCount;
  const budgetColor = s.budgetPercent > 100 ? 'var(--danger)' : s.budgetPercent > 75 ? 'var(--warn)' : 'var(--ok)';
  const topTools = Object.entries(s.toolCounts).sort((a, b) => b[1] - a[1]);
  const alertCount = (s.countsBySeverity.critical ?? 0) + (s.countsBySeverity.warn ?? 0);

  if (docked) {
    return (
      <div className="lg-stage">
        <div className="lg-edge-anchor">
          <div className="lg-dock">
            <button className="lg-ring-btn" onClick={() => setDocked(false)} title={t.expandFull}>
              <svg width="32" height="32" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="14" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.6" />
                <circle
                  cx="18"
                  cy="18"
                  r="14"
                  fill="none"
                  stroke={budgetColor}
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeDasharray={88}
                  strokeDashoffset={88 * (1 - Math.min(1, s.budgetPercent / 100))}
                  transform="rotate(-90 18 18)"
                />
              </svg>
              <span className="lg-ring-label">{s.budgetPercent > 99 ? '99+' : `${s.budgetPercent}%`}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="sb-shell">
      <header className="sb-header">
        <div className="sb-header-left">
          <span className="sb-title">{t.title}</span>
          <span className="sb-budget-pill" title={`${activeCount} active / ${s.totalSkills}`}>
            <span className="sb-budget-dot" style={{ background: budgetColor }} />
            <span className="sb-budget-num" style={{ color: budgetColor }}>{s.budgetPercent}%</span>
            <span className="sb-budget-sub">
              {s.activeEstimatedTokens}/{s.budgetLimitTokens}t · {activeCount}
            </span>
          </span>
        </div>

        <div className="sb-header-right">
          <div className="sb-seg" role="tablist">
            <button
              className={`sb-seg-btn ${scope === 'global' ? 'active' : ''}`}
              onClick={() => setScope('global')}
            >
              {t.scopeGlobal}
            </button>
            <button
              className={`sb-seg-btn ${scope === 'workspace' ? 'active' : ''}`}
              disabled={!data.workspacePath}
              onClick={() => setScope('workspace')}
            >
              {t.scopeWorkspace}
            </button>
          </div>
          <button className="sb-icon-btn" disabled={busy} onClick={() => void refresh(true)} title={t.refresh}>
            <RefreshSvg />
          </button>
          <button className="sb-icon-btn" onClick={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}>
            {locale === 'zh' ? 'EN' : '中'}
          </button>
          <button className="sb-icon-btn" onClick={() => setDocked(true)} title={t.collapseToEdge}>
            <DockSvg />
          </button>
        </div>
      </header>

      <nav className="sb-nav">
        <button className={`sb-tab ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
          <span>{t.tabSkills}</span>
          <span className="sb-tab-count">{s.totalSkills}</span>
        </button>
        <button className={`sb-tab ${tab === 'presets' ? 'active' : ''}`} onClick={() => setTab('presets')}>
          <span>{t.tabPresets}</span>
          {data.presets.length > 0 && <span className="sb-tab-count">{data.presets.length}</span>}
        </button>
        <button className={`sb-tab ${tab === 'hub' ? 'active' : ''}`} onClick={() => setTab('hub')}>
          <span>{t.tabHub}</span>
          {(data.hubSyncState?.syncRecords.length ?? 0) > 0 && (
            <span className="sb-tab-count">{data.hubSyncState!.syncRecords.length}</span>
          )}
        </button>
        <button className={`sb-tab ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
          <span>{t.tabAudit}</span>
          {alertCount > 0 && (
            <span className={`sb-tab-count ${(s.countsBySeverity.critical ?? 0) > 0 ? 'alert' : ''}`}>
              {alertCount}
            </span>
          )}
        </button>
        <button className={`sb-tab ${tab === 'vault' ? 'active' : ''}`} onClick={() => setTab('vault')}>
          <span>{t.tabVault}</span>
          {data.vaultSummary.archivableCount > 0 && (
            <span className="sb-tab-count">{data.vaultSummary.archivableCount}</span>
          )}
        </button>
        <button className={`sb-tab ${tab === 'eval' ? 'active' : ''}`} onClick={() => setTab('eval')}>
          <span>{t.tabEval}</span>
          {(data.evalHistory?.length ?? 0) > 0 && <span className="sb-tab-count">{data.evalHistory!.length}</span>}
        </button>
      </nav>

      <main className={`sb-body ${tab === 'skills' ? 'skills-mode' : ''}`}>
        {data.vaultSummary.archivableCount > 20 && tab !== 'vault' && (
          <div className="sb-banner">
            <span>
              ⚠ {t.overloadShort.replace('{n}', String(data.vaultSummary.archivableCount))} · {s.budgetPercent}%
            </span>
            <button className="sb-btn sm primary" onClick={() => setTab('vault')}>
              {t.goVault}
            </button>
          </div>
        )}

        {tab === 'skills' && (
          <>
            <div className="sb-toolbar">
              <div className="sb-search-box">
                <span className="sb-search-ico"><SearchSvg /></span>
                <input
                  ref={searchRef}
                  className="sb-input"
                  placeholder={t.searchPlaceholder}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setSelectedIdx(-1);
                  }}
                />
                {!search && <span className="sb-kbd">/</span>}
              </div>

              <select
                className="sb-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'risk' | 'rec')}
              >
                <option value="all">{t.secAll} ({s.totalSkills})</option>
                <option value="active">{t.secActive} ({activeCount})</option>
                <option value="rec">{t.secRecommended} ({data.recommendation.recommendedSkillIds.length})</option>
                <option value="risk">{t.secAttention}</option>
              </select>

              <select
                className="sb-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
              >
                <option value="name">{t.sortName}</option>
                <option value="newest">{t.sortNewest}</option>
                <option value="oldest">{t.sortOldest}</option>
                <option value="tokens">{t.sortTokens}</option>
                <option value="usage">{t.sortUsage}</option>
              </select>
            </div>

            <div className="sb-filter-rail">
              <button
                className={`sb-chip ${toolFilter === 'all' ? 'active' : ''}`}
                onClick={() => setToolFilter('all')}
              >
                <span>{t.allSources}</span>
                <span className="sb-chip-n">{s.totalSkills}</span>
              </button>
              {topTools.map(([tool, count]) => (
                <button
                  key={tool}
                  className={`sb-chip ${toolFilter === tool ? 'active' : ''}`}
                  onClick={() => setToolFilter(tool)}
                >
                  <span>{tool.replace(/^discovered:/, '')}</span>
                  <span className="sb-chip-n">{count}</span>
                </button>
              ))}
              {data.recommendation.recommendedSkillIds.length > 0 && (
                <button
                  className="sb-chip accent"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    const res = await callTool<{ hub?: HubData }>('toggle_skills', {
                      scope,
                      enableIds: data.recommendation.recommendedSkillIds,
                    });
                    if (res?.hub) setData(res.hub);
                    setBusy(false);
                  }}
                >
                  <span>+{t.enableRecommended}</span>
                  <span className="sb-chip-n">{data.recommendation.recommendedSkillIds.length}</span>
                </button>
              )}
            </div>

            {scope === 'global' && (data.plugins?.filter((p) => !p.isSelf).length ?? 0) > 0 && (
              <div className="sb-filter-rail">
                {data.plugins!
                  .filter((p) => !p.isSelf)
                  .map((p) => (
                    <button
                      key={p.name}
                      className={`sb-chip ${p.enabled ? 'accent' : ''}`}
                      disabled={busy}
                      onClick={() => void togglePlugin(p.name, !p.enabled)}
                      title={`${p.name} (${p.skillCount} · ~${p.estimatedTokens}t)`}
                    >
                      <span className={`sb-chip-dot ${p.enabled ? 'on' : ''}`} />
                      <span>{p.name}</span>
                      <span className="sb-chip-n">{p.skillCount}</span>
                    </button>
                  ))}
              </div>
            )}

            <VirtualSkillList
              skills={filteredSkills}
              scope={scope}
              busy={busy}
              t={t}
              selectedIndex={selectedIdx}
              onSelectIndex={setSelectedIdx}
              onOpenDetail={(id) => void openDetail(id)}
              onToggle={(sk, force) => void toggleSkill(sk, force)}
              onTogglePlugin={(pluginName, enable) => void togglePlugin(pluginName, enable)}
              onBorrow={(sk) => void borrowSkill(sk)}
            />
          </>
        )}

        {tab === 'presets' && (
          <PresetsTab
            data={data}
            scope={scope}
            t={t}
            busy={busy}
            onSavePreset={async (name, autoSignals) => {
              setBusy(true);
              const activeIds = data.skills
                .filter((sk) => (scope === 'global' ? sk.enabledGlobal : sk.enabledWorkspace))
                .map((sk) => sk.id);
              const res = await callTool<{ presets?: HubData['presets'] }>('app_save_preset', {
                id: `preset-${Date.now()}`,
                name,
                scope,
                skillIds: activeIds,
                autoSignals,
              });
              if (res?.presets) setData((d) => (d ? { ...d, presets: res.presets! } : d));
              notify(`✓ ${name}`);
              setBusy(false);
            }}
            onApplyPreset={async (presetId) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('apply_preset', { presetId });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
            onDeletePreset={async (presetId) => {
              setBusy(true);
              const res = await callTool<{ presets?: HubData['presets'] }>('app_delete_preset', { presetId });
              if (res?.presets) setData((d) => (d ? { ...d, presets: res.presets! } : d));
              setBusy(false);
            }}
            onToggleAutopilot={async (enabled, applyNow) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData; appliedPresetName?: string }>('app_autopilot_config', {
                enabled,
                applyNow,
              });
              if (res?.hub) setData(res.hub);
              notify(res?.appliedPresetName ? `AP → ${res.appliedPresetName}` : `AP ${enabled ? 'ON' : 'OFF'}`);
              setBusy(false);
            }}
            onExportPack={async (presetId) => {
              const res = await callTool<{ json?: string }>('app_export_skillpack', { presetId });
              return res?.json ?? null;
            }}
            onImportPack={async (packJson) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData; matchedIds?: string[] }>('app_import_skillpack', { packJson });
              if (res?.hub) setData(res.hub);
              notify(`✓ ${res?.matchedIds?.length ?? 0}`);
              setBusy(false);
            }}
            onGenerateLock={async () => {
              setBusy(true);
              const res = await callTool<{ lockfilePath?: string }>('app_lockfile_generate', {});
              if (res?.lockfilePath) notify(`✓ ${res.lockfilePath}`);
              setBusy(false);
            }}
            onVerifyLock={async () => {
              setBusy(true);
              const res = await callTool<{ check?: LockfileCheckResult }>('app_lockfile_verify', {});
              setBusy(false);
              return res?.check ?? null;
            }}
            onDetachScope={async () => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('app_detach_scope', { scope });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
          />
        )}

        {tab === 'hub' && (
          <HubSyncTab
            hubSyncState={data.hubSyncState}
            t={t}
            busy={busy}
            onPreviewUrl={async (url) => {
              setBusy(true);
              const res = await callTool<{ preview?: HubInstallPreview }>('app_hub_preview_url', { url });
              setBusy(false);
              return res?.preview ?? null;
            }}
            onInstallUrl={async (url, customName, allowHighRisk, syncTargets) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('app_hub_install_url', {
                url,
                customName,
                allowHighRisk,
                syncTargets,
              });
              if (res?.hub) setData(res.hub);
              notify(`✓ ${customName}`);
              setBusy(false);
            }}
            onUnsync={async (recordId) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('app_hub_unsync', { recordId });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
          />
        )}

        {tab === 'audit' && (
          <AuditTab
            data={data}
            scope={scope}
            t={t}
            busy={busy}
            onResolveConflicts={async () => {
              setBusy(true);
              const disableIds = data.conflictSuggestions.map((c) => c.disableSkillId);
              const res = await callTool<{ hub?: HubData }>('toggle_skills', { scope, disableIds });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
            onOpenDetail={(id) => void openDetail(id)}
            onDemoteCold={async (skillIds) => {
              mutationSeqRef.current += 1;
              setBusy(true);
              const res = await callTool<{ hub?: HubData; protectedNames?: string[]; totalDemoted?: number }>('app_demote_cold_skills', { skillIds, scope });
              if (res?.hub) setData(res.hub);
              if (res?.protectedNames && res.protectedNames.length > 0) {
                notify(`🔒 ${res.protectedNames.join(', ')}`);
              }
              setBusy(false);
            }}
            onAddRoot={async (root) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('app_manage_custom_roots', {
                customRoots: [...data.customRoots, root],
              });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
            onRemoveRoot={async (root) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('app_manage_custom_roots', {
                customRoots: data.customRoots.filter((r) => r !== root),
              });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
          />
        )}

        {tab === 'vault' && (
          <VaultTab
            data={data}
            t={t}
            busy={busy}
            measuringTokens={measuringTokens}
            lastImpact={lastImpact}
            onMeasureReal={async () => {
              setMeasuringTokens(true);
              const res = await callTool<{ tokenProbes?: HubData['tokenProbes'] }>('app_measure_real_tokens', {});
              if (res?.tokenProbes) setData((d) => (d ? { ...d, tokenProbes: res.tokenProbes } : d));
              setMeasuringTokens(false);
            }}
            onClearProbes={async (measuredAt) => {
              setBusy(true);
              const res = await callTool<{ tokenProbes?: HubData['tokenProbes'] }>('app_clear_token_probes', {
                ...(measuredAt ? { measuredAt } : {}),
              });
              if (res?.tokenProbes) setData((d) => (d ? { ...d, tokenProbes: res.tokenProbes } : d));
              setBusy(false);
            }}
            onArchiveDir={async (targetDir) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData; impact?: typeof lastImpact }>('app_vault_apply', {
                ...(targetDir ? { targetDir } : {}),
              });
              if (res?.hub) setData(res.hub);
              if (res?.impact) setLastImpact(res.impact);
              setBusy(false);
            }}
            onRollback={async (batchId) => {
              setBusy(true);
              const res = await callTool<{ hub?: HubData }>('app_vault_rollback', { batchId });
              if (res?.hub) setData(res.hub);
              setBusy(false);
            }}
          />
        )}

        {tab === 'eval' && (
          <EvalTab
            data={data}
            t={t}
            busy={busy}
            onRunEval={async (mode, skillIds, customPrompt) => {
              setBusy(true);
              const res = await callTool<{ history?: HubData['evalHistory'] }>('app_run_eval', {
                mode,
                skillIds,
                customPrompt,
              });
              if (res?.history) setData((d) => (d ? { ...d, evalHistory: res.history } : d));
              setBusy(false);
            }}
            onDeleteRun={async (runId) => {
              setBusy(true);
              const res = await callTool<{ history?: HubData['evalHistory'] }>('app_delete_eval_run', { runId });
              if (res?.history) setData((d) => (d ? { ...d, evalHistory: res.history } : d));
              setBusy(false);
            }}
          />
        )}
      </main>

      {detail && (
        <DetailDrawer
          key={detail.skill.canonicalId}
          detail={detail}
          t={t}
          busy={busy}
          onClose={() => setDetail(null)}
          onOpenFile={(p) => void openFile(p)}
          onOptimize={async (skillId) => {
            setBusy(true);
            const res = await callTool<{ candidate?: OptimizationCandidate }>('app_optimize_description', { skillId });
            setBusy(false);
            return res?.candidate ?? null;
          }}
          onApplyOptimize={async (skillId, optimizedDescription) => {
            setBusy(true);
            const res = await callTool<{ hub?: HubData }>('app_apply_optimization', { skillId, optimizedDescription, scope });
            if (res?.hub) setData(res.hub);
            notify('✓ Optimized');
            setBusy(false);
          }}
          onLoadDiff={async (skillId, otherPath) => {
            const res = await callTool<DiffPayload>('app_get_diff', { skillId, otherPath });
            return res ?? null;
          }}
          onSyncSkill={async (skillId, targets, mode) => {
            setBusy(true);
            const res = await callTool<{ hub?: HubData }>('app_hub_sync_skill', { skillId, targets, mode });
            if (res?.hub) setData(res.hub);
            notify(`✓ Synced (${targets.length})`);
            setBusy(false);
          }}
        />
      )}

      {toast && <div className="sb-toast">{toast}</div>}
    </div>
  );
};
