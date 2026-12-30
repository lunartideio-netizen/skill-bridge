import React, { useEffect, useRef, useState } from 'react';
import type { CompactSkill } from '../types.js';
import type { TMap } from '../i18n.js';

interface Props {
  skills: CompactSkill[];
  scope: 'global' | 'workspace';
  busy: boolean;
  t: TMap;
  selectedIndex: number;
  onSelectIndex: (idx: number) => void;
  onOpenDetail: (id: string) => void;
  onToggle: (skill: CompactSkill, forceHighRisk?: boolean) => void;
  onTogglePlugin: (pluginName: string, enable: boolean) => void;
  onBorrow: (skill: CompactSkill) => void;
}

const ITEM_STRIDE = 88;
const ITEM_GAP = 8;
const OVERSCAN = 8;

const PERM_LABEL: Record<string, string> = {
  write: 'W',
  shell: 'SH',
  network: 'NET',
  browser: 'WEB',
};

export const VirtualSkillList: React.FC<Props> = ({
  skills,
  scope,
  busy,
  t,
  selectedIndex,
  onSelectIndex,
  onOpenDetail,
  onToggle,
  onTogglePlugin,
  onBorrow,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setViewportHeight(el.clientHeight || 520);
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || selectedIndex < 0) return;
    const itemTop = selectedIndex * ITEM_STRIDE;
    const itemBottom = itemTop + ITEM_STRIDE;
    if (itemTop < el.scrollTop) {
      el.scrollTop = itemTop;
    } else if (itemBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = itemBottom - el.clientHeight;
    }
  }, [selectedIndex]);

  if (skills.length === 0) {
    return <div className="sb-empty">{t.empty}</div>;
  }

  const totalHeight = skills.length * ITEM_STRIDE;
  const startIdx = Math.max(0, Math.floor(scrollTop / ITEM_STRIDE) - OVERSCAN);
  const endIdx = Math.min(skills.length, Math.ceil((scrollTop + viewportHeight) / ITEM_STRIDE) + OVERSCAN);
  const visible = skills.slice(startIdx, endIdx);

  return (
    <div
      ref={containerRef}
      className="sb-vlist"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        {visible.map((s, offset) => {
          const idx = startIdx + offset;
          const active = scope === 'global' ? s.enabledGlobal : s.enabledWorkspace;
          const isNativeWs = scope === 'workspace' && s.mountMode === 'native-workspace';
          const isNativeGlobal = scope === 'global' && s.mountMode === 'native-global';
          const isPluginSkill = scope === 'global' && Boolean(s.pluginName);
          const isSelfPlugin = isPluginSkill && s.pluginName!.toLowerCase() === 'skill-bridge';
          const isCrit = s.risk === 'critical';
          const isSelected = idx === selectedIndex;
          const perms = (s.permissions ?? [])
            .filter((p) => p !== 'read')
            .map((p) => PERM_LABEL[p] ?? p);

          return (
            <div
              key={s.id}
              className={`sb-vrow ${isSelected ? 'selected' : ''} ${active ? 'is-active' : ''}`}
              style={{ top: idx * ITEM_STRIDE, height: ITEM_STRIDE - ITEM_GAP }}
              onClick={() => {
                onSelectIndex(idx);
                onOpenDetail(s.id);
              }}
            >
              <div className="sb-vrow-left">
                <div className="sb-vrow-top">
                  <span className="sb-name">{s.name}</span>
                  {isCrit && <span className="sb-badge danger">RISK</span>}
                  {s.divergentCount > 0 && <span className="sb-badge warn">DIFF</span>}
                  {s.useCount > 0 && <span className="sb-badge ok">×{s.useCount}</span>}
                </div>

                <div className="sb-desc">{s.description || '—'}</div>

                <div className="sb-meta-line">
                  <span className="sb-meta-tool">
                    {s.pluginName ? `${t.pluginFixed}: ${s.pluginName}` : (s.tools[0] ?? 'local')}
                    {!s.pluginName && s.tools.length > 1 ? ` +${s.tools.length - 1}` : ''}
                  </span>
                  {isNativeGlobal && <span>{t.nativeFixed}</span>}
                  <span>{s.tokens}t</span>
                  {s.installedAt && <span>{s.installedAt}</span>}
                  {perms.length > 0 && <span className="sb-meta-perm">{perms.join(' · ')}</span>}
                </div>
              </div>

              <div className="sb-vrow-right" onClick={(e) => e.stopPropagation()}>
                <button
                  className="sb-btn sm ghost"
                  disabled={busy || isCrit}
                  onClick={() => onBorrow(s)}
                >
                  {t.borrowNow}
                </button>
                {isNativeWs ? (
                  <span className="sb-badge ok">{t.nativeFixed}</span>
                ) : isSelfPlugin ? (
                  <span className="sb-badge tool">{t.selfLocked}</span>
                ) : isPluginSkill ? (
                  <button
                    className={`sb-switch ${active ? 'on' : ''}`}
                    role="switch"
                    aria-checked={active}
                    aria-label={`${s.pluginName}`}
                    title={`${s.pluginName}`}
                    disabled={busy}
                    onClick={() => onTogglePlugin(s.pluginName!, !active)}
                  />
                ) : isCrit && !active ? (
                  <button
                    className="sb-btn sm danger"
                    disabled={busy}
                    onClick={() => onToggle(s, true)}
                  >
                    {t.unlockEnable}
                  </button>
                ) : (
                  <button
                    className={`sb-switch ${active ? 'on' : ''}`}
                    role="switch"
                    aria-checked={active}
                    aria-label={s.name}
                    disabled={busy}
                    onClick={() => onToggle(s, false)}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
