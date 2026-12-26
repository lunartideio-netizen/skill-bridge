import React, { useState } from 'react';
import type { DiffPayload, OptimizationCandidate, SkillDetailPayload, SyncTargetTool } from '../types.js';
import type { TMap } from '../i18n.js';

const SYNC_TOOLS: SyncTargetTool[] = ['claude', 'cursor', 'codex', 'windsurf', 'opencode', 'gemini-cli'];

interface Props {
  detail: SkillDetailPayload;
  t: TMap;
  busy: boolean;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onOptimize: (skillId: string) => Promise<OptimizationCandidate | null>;
  onApplyOptimize: (skillId: string, optimizedDescription: string) => Promise<void>;
  onLoadDiff: (skillId: string, otherPath: string) => Promise<DiffPayload | null>;
  onSyncSkill: (skillId: string, targets: SyncTargetTool[], mode: 'symlink' | 'copy') => Promise<void>;
}

export const DetailDrawer: React.FC<Props> = ({
  detail,
  t,
  busy,
  onClose,
  onOpenFile,
  onOptimize,
  onApplyOptimize,
  onLoadDiff,
  onSyncSkill,
}) => {
  const [tab, setTab] = useState<'raw' | 'adapted' | 'issues' | 'diff' | 'sync'>('raw');
  const [opt, setOpt] = useState<OptimizationCandidate | null>(null);
  const [optText, setOptText] = useState('');
  const [diff, setDiff] = useState<DiffPayload | null>(null);
  const [syncTargets, setSyncTargets] = useState<SyncTargetTool[]>([]);
  const [syncMode, setSyncMode] = useState<'symlink' | 'copy'>('symlink');

  const copies = detail.skill.divergentCopies ?? [];

  const handleOptimize = async () => {
    const res = await onOptimize(detail.skill.canonicalId);
    if (res) {
      setOpt(res);
      setOptText(res.optimizedDescription);
    }
  };

  const handleDiff = async (otherPath: string) => {
    const res = await onLoadDiff(detail.skill.canonicalId, otherPath);
    if (res) setDiff(res);
  };

  const toggleTarget = (tool: SyncTargetTool) => {
    setSyncTargets((prev) =>
      prev.includes(tool) ? prev.filter((x) => x !== tool) : [...prev, tool],
    );
  };

  return (
    <div className="sb-drawer-backdrop" onClick={onClose}>
      <aside className="sb-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="sb-card-head">
          <div className="sb-card-title" style={{ fontSize: 15 }}>
            <span>{detail.skill.name}</span>
          </div>
          <div className="sb-item-ctrl">
            <button className="sb-btn sm" onClick={() => onOpenFile(detail.skill.canonicalPath)}>
              {t.openFile}
            </button>
            <button className="sb-btn sm ghost" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className="sb-mono">{detail.skill.canonicalPath}</div>

        <div className="sb-pill-wrap">
          {detail.skill.sourceRefs.map((r, i) => (
            <span key={i} className="sb-badge tool">
              {r.tool} · {r.scope}
              {r.isSymlink ? ' ↗' : ''}
            </span>
          ))}
          {(detail.skill.permissions ?? []).map((p) => (
            <span key={p} className="sb-badge">{p.toUpperCase()}</span>
          ))}
          {detail.skill.installedAtMs ? (
            <span className="sb-badge">
              {t.installedOn} {new Date(detail.skill.installedAtMs).toISOString().slice(0, 10)}
            </span>
          ) : null}
          {detail.skill.mtimeMs ? (
            <span className="sb-badge">
              {t.updatedOn} {new Date(detail.skill.mtimeMs).toISOString().slice(0, 10)}
            </span>
          ) : null}
        </div>

        <div className="sb-nav" style={{ padding: 0, borderBottom: 'none' }}>
          <button className={`sb-tab ${tab === 'raw' ? 'active' : ''}`} onClick={() => setTab('raw')}>
            {t.detailRaw}
          </button>
          {detail.adaptedPreview && (
            <button className={`sb-tab ${tab === 'adapted' ? 'active' : ''}`} onClick={() => setTab('adapted')}>
              {t.detailAdapted}
            </button>
          )}
          <button className={`sb-tab ${tab === 'issues' ? 'active' : ''}`} onClick={() => setTab('issues')}>
            {t.detailIssues}
            <span className="sb-tab-count">{detail.issues.length}</span>
          </button>
          {copies.length > 0 && (
            <button
              className={`sb-tab ${tab === 'diff' ? 'active' : ''}`}
              onClick={() => {
                setTab('diff');
                if (!diff && copies[0]) void handleDiff(copies[0].path);
              }}
            >
              {t.detailDiff}
              <span className="sb-tab-count">{copies.length}</span>
            </button>
          )}
          <button className={`sb-tab ${tab === 'sync' ? 'active' : ''}`} onClick={() => setTab('sync')}>
            {t.detailSync}
          </button>
        </div>

        {tab === 'raw' && <pre className="sb-pre">{detail.rawContent}</pre>}
        {tab === 'adapted' && detail.adaptedPreview && <pre className="sb-pre">{detail.adaptedPreview}</pre>}

        {tab === 'issues' && (
          <div className="sb-stack">
            <div className="sb-item-line">
              <button className="sb-btn sm primary" disabled={busy} onClick={() => void handleOptimize()}>
                {t.optimizeBtn}
              </button>
              {opt && (
                <>
                  <span className="sb-badge ok">
                    {opt.tokensBefore}t → {opt.tokensAfter}t
                  </span>
                  <span className="sb-badge">
                    F1 {Math.round(opt.f1Before * 100)}% → {Math.round(opt.f1After * 100)}%
                  </span>
                </>
              )}
            </div>

            {opt && (
              <div className="sb-card">
                <textarea
                  className="sb-textarea"
                  rows={3}
                  value={optText}
                  onChange={(e) => setOptText(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    className="sb-btn sm primary"
                    disabled={busy || !optText.trim()}
                    onClick={() => void onApplyOptimize(detail.skill.canonicalId, optText)}
                  >
                    {t.applyOptimize}
                  </button>
                </div>
              </div>
            )}

            {detail.issues.length === 0 ? (
              <div><span className="sb-badge ok">{t.noIssues}</span></div>
            ) : (
              <div className="sb-list">
                {detail.issues.map((iss, i) => (
                  <div key={i} className="sb-item-row">
                    <div className="sb-item-main">
                      <div className="sb-item-line">
                        <span className={`sb-badge ${iss.severity === 'critical' ? 'danger' : iss.severity === 'warn' ? 'warn' : ''}`}>
                          {iss.code}
                        </span>
                        <span style={{ fontSize: 12 }}>{iss.message}</span>
                      </div>
                      {iss.evidence && <div className="sb-mono">{iss.evidence}</div>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'diff' && (
          <div className="sb-stack">
            <div className="sb-pill-wrap">
              {copies.map((c) => (
                <button
                  key={c.path}
                  className={`sb-chip ${diff?.rightPath === c.path ? 'active' : ''}`}
                  onClick={() => void handleDiff(c.path)}
                >
                  {c.tool} · {c.contentHash.slice(0, 7)}
                </button>
              ))}
            </div>
            {diff && (
              <div className="sb-diff-box">
                {diff.diff.map((d, idx) => (
                  <div key={idx} className={`sb-diff-line ${d.type}`}>
                    {d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : '  '}
                    {d.line}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'sync' && (
          <div className="sb-stack">
            <div className="sb-pill-wrap">
              {SYNC_TOOLS.map((tool) => (
                <button
                  key={tool}
                  className={`sb-chip ${syncTargets.includes(tool) ? 'active' : ''}`}
                  onClick={() => toggleTarget(tool)}
                >
                  {tool}
                </button>
              ))}
            </div>
            <div className="sb-form-row">
              <select
                className="sb-select"
                value={syncMode}
                onChange={(e) => setSyncMode(e.target.value as 'symlink' | 'copy')}
              >
                <option value="symlink">symlink</option>
                <option value="copy">copy</option>
              </select>
              <button
                className="sb-btn primary"
                disabled={busy || syncTargets.length === 0}
                onClick={() => void onSyncSkill(detail.skill.canonicalId, syncTargets, syncMode)}
              >
                {t.hubSyncBtn} ({syncTargets.length})
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
};
