import React, { useState } from 'react';
import type { HubData } from '../types.js';
import type { TMap } from '../i18n.js';

interface Props {
  data: HubData;
  scope: 'global' | 'workspace';
  t: TMap;
  busy: boolean;
  onResolveConflicts: () => Promise<void>;
  onOpenDetail: (id: string) => void;
  onDemoteCold: (skillIds: string[]) => Promise<void>;
  onAddRoot: (root: string) => Promise<void>;
  onRemoveRoot: (root: string) => Promise<void>;
}

export const AuditTab: React.FC<Props> = ({
  data,
  t,
  busy,
  onResolveConflicts,
  onOpenDetail,
  onDemoteCold,
  onAddRoot,
  onRemoveRoot,
}) => {
  const [newRoot, setNewRoot] = useState('');
  const coldSkills = data.coldSkills ?? [];
  const riskSkills = data.skills.filter((s) => s.risk === 'critical' || s.risk === 'warn');

  return (
    <div className="sb-stack">
      {data.conflictSuggestions.length > 0 && (
        <section className="sb-card">
          <div className="sb-card-head">
            <div className="sb-card-title">
              <span>{t.secAttention}</span>
              <span className="sb-badge warn">{data.conflictSuggestions.length}</span>
            </div>
            <button className="sb-btn sm primary" disabled={busy} onClick={() => void onResolveConflicts()}>
              {t.resolveConflicts}
            </button>
          </div>
          <div className="sb-list">
            {data.conflictSuggestions.slice(0, 10).map((c, i) => (
              <div key={i} className="sb-item-row">
                <div className="sb-item-main">
                  <div className="sb-item-line">
                    <span className="sb-badge ok">{c.keepName}</span>
                    <span className="sb-num">⇄</span>
                    <span className="sb-badge warn">{c.disableName}</span>
                    {c.similarity !== undefined && (
                      <span className="sb-num">{Math.round(c.similarity * 100)}%</span>
                    )}
                  </div>
                </div>
                <div className="sb-item-ctrl">
                  <button className="sb-btn sm" onClick={() => onOpenDetail(c.disableSkillId)}>
                    {t.optimizeBtn}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {coldSkills.length > 0 && (
        <section className="sb-card">
          <div className="sb-card-head">
            <div className="sb-card-title">
              <span>{t.coldTitle}</span>
              <span className="sb-badge warn">{coldSkills.length}</span>
            </div>
            <button
              className="sb-btn sm primary"
              disabled={busy}
              onClick={() => void onDemoteCold(coldSkills.map((c) => c.skillId))}
            >
              {t.demoteCold} ({coldSkills.length})
            </button>
          </div>
          <div className="sb-list">
            {coldSkills.slice(0, 8).map((c) => (
              <div key={c.skillId} className="sb-item-row">
                <div className="sb-item-main">
                  <div className="sb-item-line">
                    <span className="sb-name">{c.name}</span>
                    <span className="sb-num">{c.estimatedTokens}t</span>
                    <span className="sb-num">{c.daysInactive}d</span>
                  </div>
                </div>
                <div className="sb-item-ctrl">
                  <button className="sb-btn sm" disabled={busy} onClick={() => void onDemoteCold([c.skillId])}>
                    {t.demoteCold}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {riskSkills.length > 0 && (
        <section className="sb-card">
          <div className="sb-card-head">
            <div className="sb-card-title">
              <span>Security</span>
              <span className="sb-badge danger">{data.summary.countsBySeverity.critical ?? 0}</span>
              <span className="sb-badge warn">{data.summary.countsBySeverity.warn ?? 0}</span>
            </div>
          </div>
          <div className="sb-list">
            {riskSkills.slice(0, 15).map((s) => (
              <div
                key={s.id}
                className="sb-item-row clickable"
                onClick={() => onOpenDetail(s.id)}
              >
                <div className="sb-item-main">
                  <div className="sb-item-line">
                    <span className="sb-name">{s.name}</span>
                    {s.issueCodes.slice(0, 2).map((c) => (
                      <span key={c} className={`sb-badge ${c === 'SECURITY_HIGH' ? 'danger' : 'warn'}`}>
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="sb-item-ctrl">
                  <span className="sb-num">{s.tokens}t</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="sb-card">
        <div className="sb-card-head">
          <div className="sb-card-title">
            <span>{t.customRootsTitle}</span>
            <span className="sb-badge">{data.customRoots.length}</span>
          </div>
        </div>
        <div className="sb-form-row">
          <input
            className="sb-input"
            placeholder={t.addRootPlaceholder}
            value={newRoot}
            onChange={(e) => setNewRoot(e.target.value)}
          />
          <button
            className="sb-btn primary"
            disabled={busy || !newRoot.trim()}
            onClick={async () => {
              await onAddRoot(newRoot.trim());
              setNewRoot('');
            }}
          >
            {t.add}
          </button>
        </div>
        {data.customRoots.length > 0 && (
          <div className="sb-list">
            {data.customRoots.map((r) => (
              <div key={r} className="sb-item-row">
                <span className="sb-mono">{r}</span>
                <button className="sb-btn sm" disabled={busy} onClick={() => void onRemoveRoot(r)}>
                  {t.delete}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="sb-card">
        <div className="sb-card-head">
          <div className="sb-card-title">
            <span>{t.diagnosticsTitle}</span>
            <span className="sb-badge">{data.diagnostics.scannedRootCount} roots</span>
            <span className="sb-badge">{data.diagnostics.durationMs}ms</span>
            <span className="sb-badge">skip {data.diagnostics.skippedCount}</span>
            <span className="sb-badge">broken {data.diagnostics.brokenSymlinks.length}</span>
            <span className="sb-badge">err {data.diagnostics.parseErrors.length}</span>
          </div>
        </div>
      </section>
    </div>
  );
};
