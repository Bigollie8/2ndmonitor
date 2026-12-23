// The hub on a phone (Hub Remote). Replaces the desktop canvas, top bar and
// status bar when the UI runs in the phone shell: a slim header and a
// scrolling, reflowing list of tiles (see phoneLayout.ts). Folded / narrow:
// one column. Wide (unfolded Duo, landscape): two halves split at the fold,
// widened by the hinge on dual-screen devices.
import { prefersReducedMotion } from '../state/motion';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { TileType } from '../state/layout';
import type { TileEntry } from '../tiles/tileRegistry';
import {
  ROW_PX, SIZE_LABELS, SPLIT_MIN_WIDTH, addTile, hingeGapPx, isConfigurable, moveTile, removeTile, setTileSize, splitHalves,
  type PhoneTile, type PhoneTileSize,
} from './phoneLayout';
import { PhoneTileBox } from './tileBox';
import { Glyph, Icon } from '../components/Icon';
import { postToShell, routeLabel } from './env';

export interface PhoneDashboardProps {
  accent: string;
  profiles: { id: string; name: string; color: string }[];
  activeProfileId: string;
  onSelectProfile: (id: string) => void;
  onManageProfiles: () => void;
  tiles: PhoneTile[];
  setTiles: (next: PhoneTile[]) => void;
  /** `editing` shows the tile's own settings. */
  renderTile: (tile: PhoneTile, editing: boolean) => ReactNode;
  catalog: TileEntry[];
  newId: () => string;
  editMode: boolean;
  setEditMode: (on: boolean) => void;
  menu: { label: string; onClick: () => void }[];
}

const GAP = 10;
const PAD = 10;

function useViewport() {
  const read = () => {
    const segs = (window as unknown as { viewport?: { segments?: DOMRect[] } }).viewport?.segments
      ?? (window.visualViewport as unknown as { segments?: DOMRect[] } | null)?.segments;
    return { w: window.innerWidth, hinge: hingeGapPx(segs ? [...segs] : null) };
  };
  const [vp, setVp] = useState(read);
  useEffect(() => {
    const on = () => setVp(read());
    window.addEventListener('resize', on);
    window.visualViewport?.addEventListener('resize', on);
    return () => { window.removeEventListener('resize', on); window.visualViewport?.removeEventListener('resize', on); };
  }, []);
  return vp;
}

export function PhoneDashboard(p: PhoneDashboardProps) {
  const { accent, tiles, editMode } = p;
  const vp = useViewport();
  const split = vp.w >= SPLIT_MIN_WIDTH;
  const halves = useMemo(() => (split ? splitHalves(tiles) : [tiles]), [split, tiles]);
  const [sheet, setSheet] = useState<null | 'add' | 'profiles' | 'menu'>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [configId, setConfigId] = useState<string | null>(null);
  const configuring = editMode ? tiles.find((t) => t.instanceId === configId) : undefined;
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  const active = p.profiles.find((x) => x.id === p.activeProfileId);

  // The shell may load the page again from another address; not mid-edit.
  useEffect(() => { postToShell({ type: 'editing', on: editMode }); }, [editMode]);

  // Reorder by dragging a tile's handle: the tile under the finger becomes the
  // drop target; the list updates live so the page reflows as you move.
  const startDrag = (id: string) => (e: React.PointerEvent) => {
    e.preventDefault();
    setDragId(id);
    let last = 0;
    let scrollTimer: number | null = null;
    const scroller = document.querySelector('[data-phone-scroll]') as HTMLElement | null;
    const move = (ev: PointerEvent) => {
      const edge = 70;
      if (scrollTimer) { clearInterval(scrollTimer); scrollTimer = null; }
      if (scroller && (ev.clientY < edge || ev.clientY > window.innerHeight - edge)) {
        const dir = ev.clientY < edge ? -1 : 1;
        scrollTimer = window.setInterval(() => scroller.scrollBy(0, dir * 14), 16);
      }
      if (Date.now() - last < 90) return;
      const el = document.elementsFromPoint(ev.clientX, ev.clientY)
        .find((n) => (n as HTMLElement).dataset?.phoneTile && (n as HTMLElement).dataset.phoneTile !== id) as HTMLElement | undefined;
      if (!el) return;
      const list = tilesRef.current;
      const from = list.findIndex((t) => t.instanceId === id);
      const to = list.findIndex((t) => t.instanceId === el.dataset.phoneTile);
      if (from < 0 || to < 0) return;
      last = Date.now();
      p.setTiles(moveTile(list, from, to));
    };
    const up = () => {
      if (scrollTimer) clearInterval(scrollTimer);
      setDragId(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const card = (t: PhoneTile) => {
    const style: CSSProperties = {
      position: 'relative', isolation: 'isolate', borderRadius: 14, overflow: 'hidden', minWidth: 0,
      gridColumn: t.size === 's' ? 'span 1' : 'span 2',
      gridRow: t.size === 'l' ? 'span 2' : 'span 1',
      opacity: dragId === t.instanceId ? 0.55 : 1,
      outline: editMode ? `1px solid ${dragId === t.instanceId ? accent : 'rgba(255,255,255,0.14)'}` : 'none',
      transition: 'opacity var(--dur-fast)',
    };
    return (
      <div key={t.instanceId} data-phone-tile={t.instanceId} style={style}>
        <div style={{ position: 'absolute', inset: 0, pointerEvents: editMode ? 'none' : 'auto' }}>
          {/* While its settings are open the tile lives there; it mounts here
              again afterwards, which picks up what changed. */}
          {t !== configuring && <PhoneTileBox type={t.type}>{p.renderTile(t, false)}</PhoneTileBox>}
        </div>
        {editMode && <EditOverlay
          tile={t} accent={accent} label={labelFor(p.catalog, t.type)}
          onGrip={startDrag(t.instanceId)}
          onSize={(s) => p.setTiles(setTileSize(tiles, t.instanceId, s))}
          onConfigure={isConfigurable(t.type) ? () => setConfigId(t.instanceId) : undefined}
          onRemove={() => p.setTiles(removeTile(tiles, t.instanceId))}
        />}
      </div>
    );
  };

  const half = (list: PhoneTile[], i: number) => (
    <div key={i} style={{
      flex: 1, minWidth: 0, display: 'grid', gap: GAP, alignContent: 'start',
      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridAutoRows: ROW_PX, gridAutoFlow: 'row dense',
    }}>
      {list.map(card)}
      {editMode && i === halves.length - 1 && (
        <button onClick={() => setSheet('add')} style={{ ...addBtn, gridColumn: 'span 2' }}>+ Add tile</button>
      )}
    </div>
  );

  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface-canvas, #06070a)' }}>
      <header style={{
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8,
        padding: `calc(env(safe-area-inset-top, 0px) + 8px) ${PAD + 4}px 8px`,
        borderBottom: '1px solid var(--hairline, rgba(255,255,255,0.06))',
      }}>
        <button onClick={() => setSheet('profiles')} style={headerBtn} aria-label="Switch profile">
          <span style={{ width: 9, height: 9, borderRadius: 3, background: active?.color ?? accent }} />
          <span style={{ fontSize: 16, fontWeight: 700, color: '#fff' }}>{active?.name ?? 'Profile'}</span>
          <Icon name="chevron-down" size={14} style={{ color: 'var(--text-muted)' }} />
        </button>
        <div style={{ flex: 1 }} />
        <button onClick={() => p.setEditMode(!editMode)} style={{
          ...pill, background: editMode ? accent : 'rgba(255,255,255,0.06)', color: editMode ? '#000' : 'rgba(255,255,255,0.85)',
        }}>{editMode ? 'Done' : <><Icon name="pencil" size={13} /> Edit</>}</button>
        <button onClick={() => setSheet('menu')} style={{ ...pill, padding: '7px 11px' }} aria-label="More"><Icon name="ellipsis" size={16} /></button>
      </header>

      <div data-phone-scroll style={{
        flex: 1, overflowY: 'auto', overflowX: 'hidden', WebkitOverflowScrolling: 'touch',
        padding: `${PAD}px ${PAD}px calc(env(safe-area-inset-bottom, 0px) + ${PAD + 8}px)`,
      }}>
        {tiles.length === 0 && !editMode ? (
          <div style={{ padding: '60px 20px', textAlign: 'center', color: 'rgba(255,255,255,0.6)', fontSize: 14, lineHeight: 1.6 }}>
            This profile has no tiles yet.
            <div style={{ marginTop: 14 }}>
              <button onClick={() => { p.setEditMode(true); setSheet('add'); }} style={{ ...pill, background: accent, color: '#000' }}>Add a tile</button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: split ? Math.max(GAP * 2, vp.hinge + GAP * 2) : 0 }}>
            {halves.map(half)}
          </div>
        )}
      </div>

      {configuring && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 30, display: 'flex', flexDirection: 'column',
          background: '#0b0c10', padding: 'env(safe-area-inset-top, 0px) 0 env(safe-area-inset-bottom, 0px)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: `8px ${PAD + 4}px` }}>
            <span style={{ flex: 1, fontSize: 16, fontWeight: 700, color: '#fff' }}>{labelFor(p.catalog, configuring.type)}</span>
            <button onClick={() => setConfigId(null)} style={{ ...pill, background: accent, color: '#000' }}>Done</button>
          </div>
          <div style={{ flex: 1, minHeight: 0, maxHeight: 520, margin: PAD, position: 'relative', isolation: 'isolate', borderRadius: 14, overflow: 'hidden' }}>
            <PhoneTileBox type={configuring.type}>{p.renderTile(configuring, true)}</PhoneTileBox>
          </div>
        </div>
      )}
      {sheet === 'add' && (
        <Sheet title="Add a tile" onClose={() => setSheet(null)}>
          {p.catalog.map((e) => {
            const placed = tiles.some((t) => t.type === e.type);
            const disabled = placed && !e.meta.multiInstance;
            return (
              <button key={e.type} disabled={disabled} onClick={() => {
                p.setTiles(addTile(tiles, { instanceId: p.newId(), type: e.type }));
                setSheet(null);
                requestAnimationFrame(() => {
                  const sc = document.querySelector('[data-phone-scroll]');
                  sc?.scrollTo({ top: sc.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
                });
              }} style={{ ...row, opacity: disabled ? 0.4 : 1 }}>
                <span style={{ width: 28, textAlign: 'center', fontSize: 16, color: accent }}><Glyph value={e.meta.icon} size={20} /></span>
                <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                  <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: '#fff' }}>{e.meta.label}</span>
                  <span style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.meta.description}</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{disabled ? 'Added' : '+'}</span>
              </button>
            );
          })}
        </Sheet>
      )}
      {sheet === 'profiles' && (
        <Sheet title="Profiles" onClose={() => setSheet(null)}>
          {p.profiles.map((pr) => (
            <button key={pr.id} onClick={() => { p.onSelectProfile(pr.id); setSheet(null); }} style={row}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: pr.color }} />
              <span style={{ flex: 1, textAlign: 'left', fontSize: 15, fontWeight: pr.id === p.activeProfileId ? 700 : 500, color: '#fff' }}>{pr.name}</span>
              {pr.id === p.activeProfileId && <span style={{ color: accent }}>✓</span>}
            </button>
          ))}
          <button onClick={() => { setSheet(null); p.onManageProfiles(); }} style={{ ...row, color: 'rgba(255,255,255,0.7)', fontSize: 14 }}>Manage profiles…</button>
        </Sheet>
      )}
      {sheet === 'menu' && (
        <Sheet title={routeLabel(location.hostname)} onClose={() => setSheet(null)}>
          {p.menu.map((m) => (
            <button key={m.label} onClick={() => { setSheet(null); m.onClick(); }} style={{ ...row, fontSize: 15, color: '#fff' }}>{m.label}</button>
          ))}
        </Sheet>
      )}
    </div>
  );
}

function labelFor(catalog: TileEntry[], type: TileType): string {
  return catalog.find((e) => e.type === type)?.meta.label ?? type;
}

function EditOverlay({ tile, accent, label, onGrip, onSize, onConfigure, onRemove }: {
  tile: PhoneTile; accent: string; label: string;
  onGrip: (e: React.PointerEvent) => void; onSize: (s: PhoneTileSize) => void; onConfigure?: () => void; onRemove: () => void;
}) {
  return (
    <div style={{
      position: 'absolute', inset: 0, zIndex: 20, display: 'flex', flexDirection: 'column',
      background: 'rgba(6,7,10,0.55)',
    }}>
      <div onPointerDown={onGrip} style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '10px 10px', touchAction: 'none', cursor: 'grab',
        background: 'rgba(12,13,18,0.85)', borderBottom: '1px solid rgba(255,255,255,0.08)',
      }}>
        <span style={{ fontSize: 16, color: 'rgba(255,255,255,0.6)', letterSpacing: -2 }} aria-hidden>⋮⋮</span>
        <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      </div>
      <div style={{ flex: 1 }} />
      <div style={{ display: 'flex', gap: 6, padding: 8, justifyContent: 'center', alignItems: 'center' }}>
        {(['s', 'm', 'l'] as const).map((s) => (
          <button key={s} onClick={() => onSize(s)} aria-label={`Size ${SIZE_LABELS[s]}`} style={{
            minWidth: 38, padding: '7px 0', borderRadius: 8, fontSize: 13, fontWeight: 700,
            background: tile.size === s ? accent : 'rgba(255,255,255,0.08)',
            color: tile.size === s ? '#000' : 'rgba(255,255,255,0.85)',
            border: '1px solid rgba(255,255,255,0.12)',
          }}>{SIZE_LABELS[s]}</button>
        ))}
        {onConfigure && (
          <button onClick={onConfigure} aria-label={`Set up ${label}`} style={{
            minWidth: 38, padding: '7px 0', borderRadius: 8, fontSize: 14, fontWeight: 700,
            background: 'rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.85)', border: '1px solid rgba(255,255,255,0.12)',
          }}><Icon name="settings" size={16} /></button>
        )}
        <button onClick={onRemove} aria-label="Remove tile" style={{
          minWidth: 38, padding: '7px 0', borderRadius: 8, fontSize: 14, fontWeight: 700,
          background: 'rgba(239,68,68,0.16)', color: '#fca5a5', border: '1px solid rgba(239,68,68,0.3)',
        }}><Icon name="x" size={16} /></button>
      </div>
    </div>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{
      position: 'fixed', inset: 0, zIndex: 4000, background: 'rgba(0,0,0,0.5)',
      display: 'flex', flexDirection: 'column', justifyContent: 'flex-end',
    }}>
      <div style={{
        maxHeight: '75vh', overflowY: 'auto', borderRadius: '18px 18px 0 0',
        // Solid on purpose: the theme's overlay color is translucent glass.
        background: '#15171d', border: '1px solid rgba(255,255,255,0.08)',
        padding: '8px 8px calc(env(safe-area-inset-bottom, 0px) + 12px)', width: '100%', maxWidth: 560, margin: '0 auto',
      }}>
        <div style={{ width: 36, height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.2)', margin: '4px auto 8px' }} />
        {title && <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)', padding: '4px 12px 8px', letterSpacing: 0.4 }}>{title}</div>}
        {children}
      </div>
    </div>
  );
}

const headerBtn: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, background: 'transparent', border: 'none', padding: '6px 4px', cursor: 'pointer',
};
const pill: CSSProperties = {
  padding: '7px 14px', fontSize: 14, fontWeight: 600, borderRadius: 999, cursor: 'pointer',
  background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.85)', border: '1px solid rgba(255,255,255,0.1)',
};
const row: CSSProperties = {
  width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '13px 12px', borderRadius: 10,
  background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left',
};
const addBtn: CSSProperties = {
  height: 64, borderRadius: 14, border: '1px dashed rgba(255,255,255,0.25)', background: 'transparent',
  color: 'rgba(255,255,255,0.75)', fontSize: 15, fontWeight: 600, cursor: 'pointer',
};
