import React, { useState } from 'react';
import type { HubInstallPreview, HubState, SyncTargetTool } from '../types.js';
import type { TMap } from '../i18n.js';

const SYNC_TOOLS: SyncTargetTool[] = ['claude', 'cursor', 'codex', 'windsurf', 'opencode', 'gemini-cli'];

interface Props {
  hubSyncState?: HubState;
  t: TMap;
  busy: boolean;
  onPreviewUrl: (url: string) => Promise<HubInstallPreview | null>;
  onInstallUrl: (url: string, customName: string, allowHighRisk: boolean, syncTargets: SyncTargetTool[]) => Promise<void>;
  onUnsync: (recordId: string) => Promise<void>;
}

export const HubSyncTab: React.FC<Props> = ({
  hubSyncState,
  t,
  busy,
  onPreviewUrl,
  onInstallUrl,
  onUnsync,
}) => {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<HubInstallPreview | null>(null);
  const [customName, setCustomName] = useState('');
  const [syncTargets, setSyncTargets] = useState<SyncTargetTool[]>([]);

  const toggleTarget = (tool: SyncTargetTool) => {
    setSyncTargets((prev) =>
      prev.includes(tool) ? prev.filter((x) => x !== tool) : [...prev, tool],
    );
  };

  const handlePreview = async () => {
    if (!url.trim()) return;
    const res = await onPreviewUrl(url.trim());
    if (res) {
      setPreview(res);
      setCustomName(res.suggestedName);
    }
  };

  const handleInstall = async (allowHighRisk = false) => {
    if (!preview) return;
    await onInstallUrl(preview.sourceUrl, customName.trim() || preview.suggestedName, allowHighRisk, syncTargets);
    setPreview(null);
    setUrl('');
  };

  const records = hubSyncState?.syncRecords ?? [];
  const installed = hubSyncState?.installedFromUrl ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="sb-card" style={{ marginBottom: 0 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="sb-input"
            placeholder={t.hubUrlPlaceholder}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handlePreview();
            }}
          />
          <button className="sb-btn primary" disabled={busy || !url.trim()} onClick={() => void handlePreview()}>
            {t.hubPreview}
          </button>
        </div>

        {preview && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="sb-row-head">
              <input
                className="sb-input"
                style={{ maxWidth: 200 }}
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
              />
              <span className="sb-badge">{preview.estimatedTokens}t</span>
              {preview.permissions.map((p) => (
                <span key={p} className={`sb-perm ${p}`}>{p.toUpperCase()}</span>
              ))}
              {preview.blockedHighRisk ? (
                <span className="sb-badge danger">RISK ({preview.issues.length})</span>
              ) : (
                <span className="sb-badge ok">PASS</span>
              )}
            </div>

            {preview.issues.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {preview.issues.map((iss, i) => (
                  <div key={i} className="sb-path" style={{ color: 'var(--lg-danger)' }}>
                    [{iss.code}] {iss.message}
                  </div>
                ))}
              </div>
            )}

            <div className="sb-sync-grid">
              {SYNC_TOOLS.map((tool) => (
                <button
                  key={tool}
                  className={`sb-btn sm ${syncTargets.includes(tool) ? 'primary' : ''}`}
                  onClick={() => toggleTarget(tool)}
                >
                  +{tool}
                </button>
              ))}
              {preview.blockedHighRisk ? (
                <button className="sb-btn sm danger" disabled={busy} onClick={() => void handleInstall(true)}>
                  {t.unlockEnable}
                </button>
              ) : (
                <button className="sb-btn sm primary" disabled={busy} onClick={() => void handleInstall(false)}>
                  {t.hubInstall}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {records.length > 0 && (
        <div className="sb-card" style={{ marginBottom: 0 }}>
          <div className="sb-row-head" style={{ marginBottom: 8 }}>
            <strong>{t.hubSyncTitle}</strong>
            <span className="sb-badge">{records.length}</span>
          </div>
          {records.map((r) => (
            <div key={r.id} className="sb-row" style={{ marginBottom: 6 }}>
              <div className="sb-row-main">
                <div className="sb-row-head">
                  <span className="sb-name">{r.skillName}</span>
                  <span className="sb-badge tool">{r.targetTool}</span>
                  <span className="sb-badge">{r.mode}</span>
                </div>
                <div className="sb-path">{r.targetPath}</div>
              </div>
              <button className="sb-btn sm" disabled={busy} onClick={() => void onUnsync(r.id)}>
                {t.hubUnsync}
              </button>
            </div>
          ))}
        </div>
      )}

      {installed.length > 0 && (
        <div className="sb-card" style={{ marginBottom: 0 }}>
          <div className="sb-row-head" style={{ marginBottom: 8 }}>
            <strong>Hub</strong>
            <span className="sb-badge">{installed.length}</span>
          </div>
          {installed.map((item) => (
            <div key={item.name} className="sb-row" style={{ marginBottom: 6 }}>
              <div className="sb-row-main">
                <div className="sb-row-head">
                  <span className="sb-name">{item.name}</span>
                  <span className="sb-badge">{item.installedAt.slice(0, 10)}</span>
                </div>
                <div className="sb-path">{item.sourceUrl}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
