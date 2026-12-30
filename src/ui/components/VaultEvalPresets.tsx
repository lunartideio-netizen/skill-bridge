import React, { useState } from 'react';
import type { HubData, LockfileCheckResult } from '../types.js';
import type { TMap } from '../i18n.js';

interface PresetsProps {
  data: HubData;
  scope: 'global' | 'workspace';
  t: TMap;
  busy: boolean;
  onSavePreset: (name: string, signals: string[]) => Promise<void>;
  onApplyPreset: (id: string) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onToggleAutopilot: (enabled: boolean, applyNow?: boolean) => Promise<void>;
  onExportPack: (presetId: string) => Promise<string | null>;
  onImportPack: (json: string) => Promise<void>;
  onGenerateLock: () => Promise<void>;
  onVerifyLock: () => Promise<LockfileCheckResult | null>;
  onDetachScope: () => Promise<void>;
}

export const PresetsTab: React.FC<PresetsProps> = ({
  data,
  t,
  busy,
  onSavePreset,
  onApplyPreset,
  onDeletePreset,
  onToggleAutopilot,
  onExportPack,
  onImportPack,
  onGenerateLock,
  onVerifyLock,
  onDetachScope,
}) => {
  const [name, setName] = useState('');
  const [signals, setSignals] = useState('');
  const [packIo, setPackIo] = useState('');
  const [showPackBox, setShowPackBox] = useState(false);
  const [lockCheck, setLockCheck] = useState<LockfileCheckResult | null>(null);

  const apEnabled = Boolean(data.autopilot?.enabled);

  return (
    <div className="sb-stack">
      <section className="sb-card">
        <div className="sb-card-head">
          <div className="sb-card-title">
            <span>{t.autopilot}</span>
            <span className={`sb-badge ${apEnabled ? 'ok' : ''}`}>{apEnabled ? 'ON' : 'OFF'}</span>
            {data.recommendation.workspaceSignals.slice(0, 4).map((sig) => (
              <span key={sig} className="sb-badge tool">{sig}</span>
            ))}
            {data.autopilotMatch && (
              <span className="sb-badge ok">→ {data.autopilotMatch.preset.name}</span>
            )}
          </div>
          <button
            className={`sb-switch ${apEnabled ? 'on' : ''}`}
            role="switch"
            aria-checked={apEnabled}
            aria-label={t.autopilot}
            disabled={busy}
            onClick={() => void onToggleAutopilot(!apEnabled, !apEnabled)}
          />
        </div>
      </section>

      <section className="sb-card">
        <div className="sb-form-row">
          <input
            className="sb-input"
            placeholder={t.presetName}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="sb-input"
            placeholder={t.presetSignals}
            value={signals}
            onChange={(e) => setSignals(e.target.value)}
          />
          <button
            className="sb-btn primary"
            disabled={busy || !name.trim()}
            onClick={async () => {
              const sigs = signals.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
              await onSavePreset(name.trim(), sigs);
              setName('');
              setSignals('');
            }}
          >
            {t.saveCurrentPreset}
          </button>
        </div>

        {data.presets.length > 0 && (
          <div className="sb-list">
            {data.presets.map((p) => (
              <div key={p.id} className="sb-item-row">
                <div className="sb-item-main">
                  <div className="sb-item-line">
                    <span className="sb-name">{p.name}</span>
                    <span className="sb-badge">{p.scope}</span>
                    <span className="sb-num">{p.skillIds.length}</span>
                    {(p.autoSignals ?? []).map((s) => (
                      <span key={s} className="sb-badge tool">{s}</span>
                    ))}
                  </div>
                </div>
                <div className="sb-item-ctrl">
                  <button className="sb-btn sm primary" disabled={busy} onClick={() => void onApplyPreset(p.id)}>
                    {t.apply}
                  </button>
                  <button
                    className="sb-btn sm"
                    disabled={busy}
                    onClick={async () => {
                      const json = await onExportPack(p.id);
                      if (json) {
                        setPackIo(json);
                        setShowPackBox(true);
                      }
                    }}
                  >
                    {t.exportPack}
                  </button>
                  <button className="sb-btn sm ghost" disabled={busy} onClick={() => void onDeletePreset(p.id)}>
                    {t.delete}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="sb-card">
        <div className="sb-pill-wrap">
          <button className="sb-btn sm" onClick={() => setShowPackBox((v) => !v)}>
            {t.importPack}
          </button>
          <button className="sb-btn sm" disabled={busy || !data.workspacePath} onClick={() => void onGenerateLock()}>
            {t.lockGenerate}
          </button>
          <button
            className="sb-btn sm"
            disabled={busy || !data.workspacePath}
            onClick={async () => {
              const res = await onVerifyLock();
              if (res) setLockCheck(res);
            }}
          >
            {t.lockVerify}
          </button>
          <button className="sb-btn sm danger" disabled={busy} onClick={() => void onDetachScope()}>
            {t.detachScope}
          </button>
        </div>

        {lockCheck && (
          <div className="sb-item-line">
            <span className={`sb-badge ${lockCheck.passed ? 'ok' : 'danger'}`}>
              {lockCheck.passed ? 'PASS' : 'FAIL'}
            </span>
            <span className="sb-num">
              {lockCheck.totalEstimatedTokens}/{lockCheck.budgetLimitTokens}t
            </span>
            {lockCheck.missing.length > 0 && <span className="sb-badge danger">miss {lockCheck.missing.length}</span>}
            {lockCheck.hashMismatch.length > 0 && <span className="sb-badge warn">drift {lockCheck.hashMismatch.length}</span>}
            {lockCheck.highRiskBlocked.length > 0 && <span className="sb-badge danger">risk {lockCheck.highRiskBlocked.length}</span>}
          </div>
        )}

        {showPackBox && (
          <div className="sb-stack" style={{ gap: 8 }}>
            <textarea
              className="sb-textarea"
              rows={5}
              value={packIo}
              onChange={(e) => setPackIo(e.target.value)}
              placeholder="{ version: 1, name: ..., skills: [...] }"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className="sb-btn sm primary"
                disabled={busy || !packIo.trim()}
                onClick={async () => {
                  await onImportPack(packIo);
                  setShowPackBox(false);
                }}
              >
                {t.importPack}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

interface VaultProps {
  data: HubData;
  t: TMap;
  busy: boolean;
  measuringTokens: boolean;
  lastImpact: {
    archivedCount: number;
    protectedSkippedCount: number;
    beforeActiveCount: number;
    afterActiveCount: number;
    beforeEstimatedTokens: number;
    afterEstimatedTokens: number;
  } | null;
  onMeasureReal: () => Promise<void>;
  onClearProbes: (measuredAt?: string) => Promise<void>;
  onArchiveDir: (targetDir?: string) => Promise<void>;
  onRollback: (batchId: string) => Promise<void>;
}

export const VaultTab: React.FC<VaultProps> = ({
  data,
  t,
  busy,
  measuringTokens,
  lastImpact,
  onMeasureReal,
  onClearProbes,
  onArchiveDir,
  onRollback,
}) => {
  const probes = data.tokenProbes ?? [];
  const latest = probes[0];
  const baseline = probes.length >= 2 ? probes[probes.length - 1] : undefined;
  const deltaBaseline = latest && baseline ? latest.inputTokens - baseline.inputTokens : null;

  return (
    <div className="sb-stack">
      <section className="sb-card">
        <div className="sb-card-head">
          <div className="sb-card-title">
            <span>{t.realTokenTitle}</span>
            {latest && <span className="sb-badge ok">{latest.inputTokens.toLocaleString()} ctx</span>}
            {deltaBaseline !== null && (
              <span className={`sb-badge ${deltaBaseline <= 0 ? 'ok' : 'warn'}`}>
                {deltaBaseline > 0 ? `+${deltaBaseline.toLocaleString()}` : deltaBaseline.toLocaleString()}
              </span>
            )}
          </div>
          <div className="sb-item-ctrl">
            {probes.length > 0 && (
              <button
                className="sb-btn sm ghost"
                disabled={busy || measuringTokens}
                onClick={() => void onClearProbes(undefined)}
              >
                {t.delete}
              </button>
            )}
            <button className="sb-btn sm primary" disabled={busy || measuringTokens} onClick={() => void onMeasureReal()}>
              {measuringTokens ? t.measuringTokens : t.measureRealBtn}
            </button>
          </div>
        </div>

        {probes.length > 0 && (
          <div className="sb-list">
            {probes.slice(0, 6).map((p) => (
              <div key={p.measuredAt} className="sb-item-row">
                <div className="sb-item-line">
                  <span className="sb-mono">{p.label}</span>
                  {(p.cacheReadTokens ?? 0) > 0 && (
                    <span className="sb-badge">cache {p.cacheReadTokens!.toLocaleString()}</span>
                  )}
                </div>
                <div className="sb-item-ctrl">
                  <span className="sb-num" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                    {p.inputTokens.toLocaleString()}
                  </span>
                  <span className="sb-num">{(p.durationMs / 1000).toFixed(1)}s</span>
                  <button
                    className="sb-btn sm ghost"
                    disabled={busy || measuringTokens}
                    onClick={() => void onClearProbes(p.measuredAt)}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {lastImpact && (
        <div className="sb-banner ok">
          <div className="sb-item-line">
            <strong>{t.archiveImpactTitle}</strong>
            <span className="sb-badge ok">-{lastImpact.archivedCount}</span>
            <span className="sb-num">
              {lastImpact.beforeActiveCount} → {lastImpact.afterActiveCount}
            </span>
            <span className="sb-badge ok">
              {lastImpact.beforeEstimatedTokens}t → {lastImpact.afterEstimatedTokens}t
            </span>
            {lastImpact.protectedSkippedCount > 0 && (
              <span className="sb-badge warn">🔒 {lastImpact.protectedSkippedCount}</span>
            )}
          </div>
        </div>
      )}

      <section className="sb-card">
        <div className="sb-card-head">
          <div className="sb-card-title">
            <span>Vault</span>
            <span className="sb-badge">{data.vaultSummary.archivableCount}</span>
            {data.vaultSummary.protectedCount > 0 && (
              <span className="sb-badge warn">🔒 {data.vaultSummary.protectedCount}</span>
            )}
            <span className="sb-num">~{data.vaultSummary.estimatedTokens}t</span>
          </div>
          <button
            className="sb-btn sm primary"
            disabled={busy || data.vaultSummary.archivableCount === 0}
            onClick={() => void onArchiveDir(undefined)}
          >
            {t.vaultArchiveAll}
          </button>
        </div>

        <div className="sb-list">
          {(data.vaultSummary.directories ?? []).map((d) => (
            <div key={d.sourceDir} className="sb-item-row">
              <div className="sb-item-main">
                <div className="sb-item-line">
                  <span className="sb-name">{d.label}</span>
                  <span className="sb-badge">{d.archivableCount}</span>
                  {d.protectedCount > 0 && <span className="sb-badge warn">🔒 {d.protectedCount}</span>}
                  <span className="sb-num">~{d.estimatedTokens}t</span>
                </div>
              </div>
              <div className="sb-item-ctrl">
                <button
                  className="sb-btn sm"
                  disabled={busy || d.archivableCount === 0}
                  onClick={() => void onArchiveDir(d.sourceDir)}
                >
                  {t.vaultArchiveDir}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {data.vaultSummary.existingBatches.length > 0 && (
        <section className="sb-card">
          <div className="sb-card-head">
            <div className="sb-card-title">
              <span>{t.vaultBatches}</span>
              <span className="sb-badge">{data.vaultSummary.existingBatches.length}</span>
            </div>
          </div>
          <div className="sb-list">
            {data.vaultSummary.existingBatches.map((b) => (
              <div key={b.batchId} className="sb-item-row">
                <div className="sb-item-main">
                  <div className="sb-item-line">
                    <span className="sb-name">{b.batchId}</span>
                    <span className="sb-badge">{b.itemCount}</span>
                  </div>
                  <div className="sb-mono">{b.sourceDir}</div>
                </div>
                <div className="sb-item-ctrl">
                  <button className="sb-btn sm" disabled={busy} onClick={() => void onRollback(b.batchId)}>
                    {t.vaultRollback}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

interface EvalProps {
  data: HubData;
  t: TMap;
  busy: boolean;
  onRunEval: (mode: 'l2-sim' | 'l2-llm' | 'l3-ab', skillIds: string[], customPrompt?: string) => Promise<void>;
  onDeleteRun: (runId: string) => Promise<void>;
}

export const EvalTab: React.FC<EvalProps> = ({ data, t, busy, onRunEval, onDeleteRun }) => {
  const [mode, setMode] = useState<'l2-sim' | 'l2-llm' | 'l3-ab'>('l2-sim');
  const [selected, setSelected] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');

  const togglePick = (id: string) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 3 ? [...prev, id] : prev,
    );
  };

  return (
    <div className="sb-stack">
      <section className="sb-card">
        <div className="sb-card-head">
          <div className="sb-pill-wrap">
            {(['l2-sim', 'l2-llm', 'l3-ab'] as const).map((m) => (
              <button
                key={m}
                className={`sb-chip ${mode === m ? 'active' : ''}`}
                disabled={m !== 'l2-sim' && !data.evalEnv?.agyAvailable}
                onClick={() => setMode(m)}
              >
                {m === 'l2-sim' ? t.evalModeL2Sim : m === 'l2-llm' ? t.evalModeL2Llm : t.evalModeL3Ab}
              </button>
            ))}
          </div>
          {data.evalEnv?.agyVersion && <span className="sb-badge ok">agy {data.evalEnv.agyVersion}</span>}
        </div>

        <div className="sb-pill-wrap" style={{ maxHeight: 120, overflowY: 'auto' }}>
          {data.skills.slice(0, 60).map((s) => (
            <button
              key={s.id}
              className={`sb-chip ${selected.includes(s.id) ? 'active' : ''}`}
              onClick={() => togglePick(s.id)}
            >
              {s.name}
            </button>
          ))}
        </div>

        <div className="sb-form-row">
          <input
            className="sb-input"
            placeholder={t.evalCustomPrompt}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button
            className="sb-btn primary"
            disabled={busy || selected.length === 0}
            onClick={() => void onRunEval(mode, selected, prompt.trim() || undefined)}
          >
            {t.evalRun} ({selected.length}/3)
          </button>
        </div>
      </section>

      {(data.evalHistory ?? []).map((run) => (
        <section key={run.runId} className="sb-card">
          <div className="sb-card-head">
            <div className="sb-card-title">
              <span>{run.mode.toUpperCase()}</span>
              <span className="sb-num">{run.createdAt.slice(0, 16).replace('T', ' ')}</span>
            </div>
            <button className="sb-btn sm ghost" disabled={busy} onClick={() => void onDeleteRun(run.runId)}>
              {t.delete}
            </button>
          </div>
          <div className="sb-list">
            {run.results.map((r) => (
              <div key={r.skillId} className="sb-item-row">
                <div className="sb-item-line">
                  <span className="sb-name">{r.skillName}</span>
                  <span
                    className={`sb-badge ${
                      r.verdict === 'recommended' ? 'ok' : r.verdict === 'negative-impact' ? 'danger' : 'warn'
                    }`}
                  >
                    {r.verdict === 'recommended'
                      ? t.verdictRecommended
                      : r.verdict === 'negative-impact'
                        ? t.verdictNegative
                        : t.verdictTuning}
                  </span>
                </div>
                <div className="sb-item-ctrl">
                  {r.f1 !== undefined && <span className="sb-num">F1 {Math.round(r.f1 * 100)}%</span>}
                  {r.tokenDelta !== undefined && (
                    <span className="sb-num">
                      {r.tokenDelta > 0 ? `+${r.tokenDelta}` : r.tokenDelta}t
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};
