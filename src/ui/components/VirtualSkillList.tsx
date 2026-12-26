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
  onBorrow: (skill: CompactSkill) => void;
}

const ITEM_HEIGHT = 76;
const OVERSCAN = 8;

const PERM_LABEL: Record<string, string> = {
  read: 'R',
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
  onBorrow,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(460);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setViewportHeight(el.clientHeight || 460);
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
    const itemTop = selectedIndex * ITEM_HEIGHT;
    const itemBottom = itemTop + ITEM_HEIGHT;
    if (itemTop < el.scrollTop) {
      el.scrollTop = itemTop;
    } else if (itemBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = itemBottom - el.clientHeight;
    }
  }, [selectedIndex]);

  if (skills.length === 0) {
    return <div className="sb-empty-line">{t.empty}</div>;
  }

  const totalHeight = skills.length * ITEM_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(skills.length, Math.ceil((scrollTop + viewportHeight) / ITEM_HEIGHT) + OVERSCAN);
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
          const isNative =
            (scope === 'global' && s.mountMode === 'native-global') ||
            (scope === 'workspace' && s.mountMode === 'native-workspace');
          const isCrit = s.risk === 'critical';
          const isSelected = idx === selectedIndex;

          return (
            <div
              key={s.id}
              className={`sb-vrow ${isSelected ? 'selected' : ''}`}
              style={{ top: idx * ITEM_HEIGHT, height: ITEM_HEIGHT - 6 }}
              onClick={() => onSelectIndex(idx)}
              onDoubleClick={() => onOpenDetail(s.id)}
            >
              <div className="sb-row-main" onClick={() => onOpenDetail(s.id)}>
                <div className="sb-row-head">
                  <span className="sb-name">{s.name}</span>
                  {s.tools.slice(0, 2).map((tool) => (
                    <span key={tool} className="sb-badge tool">{tool}</span>
                  ))}
                  {s.tools.length > 2 && <span className="sb-badge">+{s.tools.length - 2}</span>}
                  {s.permissions?.filter((p) => p !== 'read').slice(0, 3).map((p) => (
                    <span key={p} className={`sb-perm ${p}`}>{PERM_LABEL[p] ?? p}</span>
                  ))}
                  <span className="sb-badge">{s.tokens}t</span>
                  {s.installedAt && <span className="sb-badge">{s.installedAt}</span>}
                  {s.useCount > 0 && <span className="sb-badge ok">×{s.useCount}</span>}
                  {s.divergentCount > 0 && <span className="sb-badge warn">DIFF</span>}
                  {isCrit && <span className="sb-badge danger">RISK</span>}
                </div>
                <div className="sb-desc-1line">{s.description || '—'}</div>
              </div>
              <div className="sb-row-ctrl">
                <button
                  className="sb-btn sm"
                  disabled={busy || isCrit}
                  onClick={(e) => {
                    e.stopPropagation();
                    onBorrow(s);
                  }}
                >
                  {t.borrowNow}
                </button>
                {isNative ? (
                  <span className="sb-badge ok">{t.nativeFixed}</span>
                ) : isCrit && !active ? (
                  <button
                    className="sb-btn sm danger"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggle(s, true);
                    }}
                  >
                    {t.unlockEnable}
                  </button>
                ) : (
                  <button
                    className={`sb-btn sm ${active ? 'primary' : ''}`}
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggle(s, false);
                    }}
                  >
                    {active ? t.disable : t.enable}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
