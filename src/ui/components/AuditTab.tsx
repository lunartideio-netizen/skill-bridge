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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {data.conflictSuggestions.length > 0 && (
        <div className="sb-card" style={{ marginBottom: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>{t.secAttention} ({data.conflictSuggestions.length})</strong>
            <button className="sb-btn sm primary" disabled={busy} onClick={() => void onResolveConflicts()}>
              {t.resolveConflicts}
            </button>
          </div>
          {data.conflictSuggestions.slice(0, 10).map((c, i) => (
            <div key={i} className="sb-row" style={{ marginBottom: 6 }}>
              <div className="sb-row-main">
                <div className="sb-row-head">
                  <span className="sb-badge ok">{c.keepName}</span>
                  <span>⇄</span>
                  <span className="sb-badge warn">{c.disableName}</span>
                  {c.similarity !== undefined && (
                    <span className="sb-badge">{Math.round(c.similarity * 100)}%</span>
                  )}
                </div>
              </div>
              <button className="sb-btn sm" onClick={() => onOpenDetail(c.disableSkillId)}>
                {t.optimizeBtn}
              </button>
            </div>
          ))}
        </div>
      )}

      {coldSkills.length > 0 && (
        <div className="sb-card" style={{ marginBottom: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div className="sb-row-head">
              <strong>{t.coldTitle}</strong>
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
          {coldSkills.slice(0, 8).map((c) => (
            <div key={c.skillId} className="sb-row" style={{ marginBottom: 5 }}>
              <div className="sb-row-head">
                <span className="sb-name">{c.name}</span>
                <span className="sb-badge">{c.estimatedTokens}t</span>
                <span className="sb-badge">{c.daysInactive}d</span>
              </div>
              <button className="sb-btn sm" disabled={busy} onClick={() => void onDemoteCold([c.skillId])}>
                {t.demoteCold}
              </button>
            </div>
          ))}
        </div>
      )}

      {riskSkills.length > 0 && (
        <div className="sb-card" style={{ marginBottom: 0 }}>
          <div className="sb-row-head" style={{ marginBottom: 8 }}>
            <strong>Security</strong>
            <span className="sb-badge danger">{data.summary.countsBySeverity.critical ?? 0}</span>
            <span className="sb-badge warn">{data.summary.countsBySeverity.warn ?? 0}</span>
          </div>
          {riskSkills.slice(0, 12).map((s) => (
            <div key={s.id} className="sb-row" style={{ marginBottom: 5, cursor: 'pointer' }} onClick={() => onOpenDetail(s.id)}>
              <div className="sb-row-head">
                <span className="sb-name">{s.name}</span>
                {s.issueCodes.slice(0, 3).map((c) => (
                  <span key={c} className={`sb-badge ${c === 'SECURITY_HIGH' ? 'danger' : 'warn'}`}>{c}</span>
                ))}
              </div>
              <span className="sb-badge">{s.tokens}t</span>
            </div>
          ))}
        </div>
      )}

      <div className="sb-card" style={{ marginBottom: 0 }}>
        <div className="sb-row-head" style={{ marginBottom: 8 }}>
          <strong>{t.customRootsTitle}</strong>
          <span className="sb-badge">{data.customRoots.length}</span>
        </div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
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
        {data.customRoots.map((r) => (
          <div key={r} className="sb-row" style={{ marginBottom: 4 }}>
            <span className="sb-path">{r}</span>
            <button className="sb-btn sm" disabled={busy} onClick={() => void onRemoveRoot(r)}>
              {t.delete}
            </button>
          </div>
        ))}
      </div>

      <div className="sb-card" style={{ marginBottom: 0 }}>
        <div className="sb-row-head">
          <strong>{t.diagnosticsTitle}</strong>
          <span className="sb-badge">{data.diagnostics.scannedRootCount} roots</span>
          <span className="sb-badge">{data.diagnostics.durationMs}ms</span>
          <span className="sb-badge">skip {data.diagnostics.skippedCount}</span>
          <span className="sb-badge">broken {data.diagnostics.brokenSymlinks.length}</span>
          <span className="sb-badge">err {data.diagnostics.parseErrors.length}</span>
        </div>
      </div>
    </div>
  );
};
