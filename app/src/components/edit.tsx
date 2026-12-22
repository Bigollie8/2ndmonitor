import React, { useRef, useState } from 'react';
import type { TileType, TileInstance, Rect } from '../state/layout';
import {
  DEFAULT_LANDSCAPE_LAYOUT,
  DEFAULT_PORTRAIT_LAYOUT,
  DEFAULT_BUNDLE_TILE_RECT,
  clampRectFrac,
  moveRectFrac,
  SNAP_FRAC,
  useCanvas,
  useOrientation,
  getInstance,
  removeInstance,
  updateInstance,
} from '../state/layout';
import { TILE_META } from '../state/tileMeta';
import { shortcutLabel } from '../state/platform';
import { SHORTCUTS } from '../state/shortcuts';
import { usePanelDrag } from './panelDrag';
import { isBundleTile, bundleIdOf, BUNDLE_TILE_ICON } from '../tiles/tileRegistry';
import { useTileCatalog } from '../tiles/useTileCatalog';

export function EditModeOverlay({
  historyControls, accent, accent2, onExit, onRemove, onOpenLibrary,
  tiles, setTiles,
  selectedInstanceId, setSelectedInstanceId,
  snap, setSnap,
  showGuides, setShowGuides,
  showGrid, setShowGrid,
  onDismissHint,
  profileName,
  catalogRemoved,
  topInsetPx,
}: {
  historyControls?: React.ReactNode;
  accent: string;
  accent2: string;
  onExit: () => void;
  onRemove?: (instanceId: string) => void;
  /** Opens the unified content library (App owns it — same instance Settings
   *  and a missing bundle tile open) to add or remove tiles. Edit mode used
   *  to mount its own standalone tile picker here (the old TileLibrary
   *  component); now it just surfaces the one canonical catalog surface,
   *  which stacks fine on top of the edit overlay and closes independently
   *  via the Esc cascade in App.tsx. */
  onOpenLibrary: () => void;
  tiles: TileInstance[];
  setTiles: (next: TileInstance[]) => void;
  selectedInstanceId: string;
  setSelectedInstanceId: (id: string) => void;
  snap: boolean;
  setSnap: (enabled: boolean) => void;
  /** Guides and grid are owned and persisted by App (0.8.5). They used to be
   *  local state here, so every choice was forgotten the moment edit mode
   *  closed — you had to turn them off again on every visit. */
  showGuides: boolean;
  setShowGuides: (enabled: boolean) => void;
  showGrid: boolean;
  setShowGrid: (enabled: boolean) => void;
  /** Set until the shortcut hint has been dismissed once. */
  onDismissHint?: () => void;
  profileName: string;
  /** The catalog removal list — see state/removedContent.ts. */
  catalogRemoved: string[];
  /** Top reserved band in px — 0 when auto-hide frees the space (0.7.2 §2). */
  topInsetPx: number;
}) {

  // Labels/icons come from the shared registry — this used to be a third
  // hand-maintained copy of the tile metadata. A plain `Record<TileType, ...>`
  // built from `ALL_TILE_TYPES` (built-ins only) type-checks against the
  // `bundle:${string}` half of TileType but has no entries for it — a lookup
  // for a placed bundle tile would return `undefined` at runtime with no
  // compiler complaint. `labelFor` instead resolves a bundle tile against the
  // live catalog, falling back to the bundle id (never `undefined`) if the
  // catalog hasn't loaded yet or the bundle was uninstalled.
  const { entries: tileCatalog } = useTileCatalog(catalogRemoved);
  const labelFor = (type: TileType): string => {
    if (isBundleTile(type)) {
      const entry = tileCatalog.find((e) => e.type === type);
      return entry?.meta.label ?? bundleIdOf(type) ?? type;
    }
    return TILE_META[type].label;
  };

  const orientation = useOrientation();
  const canvas = useCanvas();
  const defaults = orientation === 'portrait' ? DEFAULT_PORTRAIT_LAYOUT : DEFAULT_LANDSCAPE_LAYOUT;

  const tileMap: Record<string, { rect: Rect; label: string; type: TileType }> = {};
  for (const inst of tiles) {
    tileMap[inst.instanceId] = { rect: inst.rect, label: labelFor(inst.type), type: inst.type };
  }

  const sel = tileMap[selectedInstanceId] ?? (tiles[0] ? { rect: tiles[0].rect, label: labelFor(tiles[0].type), type: tiles[0].type } : undefined);

  // A typed X/Y is a move, so it stops at the edges; a typed W/H is a resize,
  // so it is trimmed to what fits from where the tile stands.
  const setRect = (instanceId: string, r: Rect) => {
    const cur = getInstance(tiles, instanceId)?.rect;
    const clamp = cur && cur.w === r.w && cur.h === r.h ? moveRectFrac : clampRectFrac;
    setTiles(updateInstance(tiles, instanceId, { rect: clamp(r, canvas, topInsetPx) }));
  };

  const resetRect = (instanceId: string) => {
    const inst = getInstance(tiles, instanceId);
    if (!inst) return;
    // A bundle tile (`bundle:<id>`) has no compile-time entry in `defaults` —
    // fall back to the shared bundle default rect for this orientation.
    const rect = isBundleTile(inst.type) ? DEFAULT_BUNDLE_TILE_RECT[orientation] : defaults[inst.type];
    setTiles(updateInstance(tiles, instanceId, { rect }));
  };

  return (
    <div style={{
      position: 'absolute', inset: 0, zIndex: 50,
      background: 'rgba(8,9,12,0.25)',
      pointerEvents: 'none',
    }}>
      <div style={{ pointerEvents: 'auto' }}>
        <EditToolbar accent={accent}
          showGuides={showGuides} setShowGuides={setShowGuides}
          showGrid={showGrid} setShowGrid={setShowGrid}
          snap={snap} setSnap={setSnap}
          profileName={profileName}
          historyControls={historyControls}
          onExit={onExit}
          onPickerOpen={onOpenLibrary} />
      </div>
      {showGrid && <GridOverlay />}
      {showGuides && sel && <SmartGuides rect={sel.rect} accent={accent2} canvas={canvas} />}
      <div style={{ pointerEvents: 'auto' }}>
        {sel && selectedInstanceId && (
          <PropertiesPanel
            accent={accent}
            tile={{ rect: sel.rect, label: sel.label, kind: sel.type }}
            selectedInstanceId={selectedInstanceId}
            canvas={canvas}
            onChangeRect={(r) => setRect(selectedInstanceId, r)}
            onReset={() => resetRect(selectedInstanceId)}
            onRemove={
              onRemove
                ? () => {
                    onRemove(selectedInstanceId);
                    const next = tiles.find((t) => t.instanceId !== selectedInstanceId);
                    setSelectedInstanceId(next?.instanceId ?? '');
                  }
                : undefined
            }
          />
        )}
        <LayersPanel accent={accent} selectedInstanceId={selectedInstanceId} setSelectedInstanceId={setSelectedInstanceId} tiles={tiles} canvas={canvas} labelFor={labelFor} />
        {onDismissHint && <EditHint accent={accent} onDismiss={onDismissHint} />}
      </div>
    </div>
  );
}

/** The editing shortcuts, shown over the canvas until dismissed once. */
function EditHint({ accent, onDismiss }: { accent: string; onDismiss: () => void }) {
  return (
    <div style={{
      position: 'absolute', bottom: 48, left: '50%', transform: 'translateX(-50%)', width: 400, maxWidth: '95vw',
      padding: '12px 14px', borderRadius: 10,
      background: 'var(--surface-overlay, rgba(20,22,28,0.96))', backdropFilter: 'blur(20px)',
      border: '1px solid rgba(255,255,255,0.08)',
      boxShadow: '0 12px 40px rgba(0,0,0,0.5)', zIndex: 55,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#fff', flex: 1 }}>Drag a tile to move it, or its handles to resize</span>
        <button onClick={onDismiss} style={{
          padding: '5px 10px', fontSize: 10.5, fontWeight: 600, borderRadius: 6,
          background: `${accent}20`, color: accent, border: `1px solid ${accent}55`, cursor: 'pointer',
        }}>Got it</button>
      </div>
      {SHORTCUTS.filter((s) => s.group === 'Editing').map(({ id, combos, desc }) => (
        <div key={id} style={{ display: 'flex', gap: 12, padding: '3px 0', fontSize: 11 }}>
          <span style={{ width: 130, color: 'rgba(255,255,255,0.85)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>{shortcutLabel(combos[0])}</span>
          <span style={{ color: 'rgba(255,255,255,0.55)' }}>{desc}</span>
        </div>
      ))}
    </div>
  );
}

function EditToolbar({
  historyControls, accent, showGuides, setShowGuides, showGrid, setShowGrid, snap, setSnap, onExit, profileName, onPickerOpen,
}: {
  historyControls?: React.ReactNode;
  accent: string;
  showGuides: boolean;
  setShowGuides: (b: boolean) => void;
  showGrid: boolean;
  setShowGrid: (b: boolean) => void;
  snap: boolean;
  setSnap: (b: boolean) => void;
  onExit: () => void;
  profileName: string;
  onPickerOpen: () => void;
}) {
  return (
    <div style={{
      position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)',
      display: 'flex', flexWrap: 'wrap', justifyContent: 'center', width: 'max-content', maxWidth: '95vw', alignItems: 'center', gap: 4,
      padding: '6px 8px', borderRadius: 10,
      background: 'var(--surface-overlay, rgba(20,22,28,0.95))', backdropFilter: 'blur(20px)',
      border: '1px solid rgba(255,255,255,0.08)',
      boxShadow: '0 12px 40px rgba(0,0,0,0.5)', zIndex: 60,
    }}>
      {historyControls}
      <ToolBtn icon="+" label="Add tile" active={false} onClick={onPickerOpen} accent={accent} />
      <Divider />
      <ToolToggle label="Snap" active={snap} onClick={() => setSnap(!snap)} accent={accent} />
      <ToolToggle label="Grid" active={showGrid} onClick={() => setShowGrid(!showGrid)} accent={accent} />
      <ToolToggle label="Guides" active={showGuides} onClick={() => setShowGuides(!showGuides)} accent={accent} />
      <Divider />
      <span style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.45)', fontFamily: '"JetBrains Mono", ui-monospace, monospace', padding: '0 8px' }}>
        Editing · "{profileName}"
      </span>
      <Divider />
      <button onClick={onExit} style={{
        padding: '6px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
        background: accent, color: '#000', border: 'none', cursor: 'pointer',
      }}>Done</button>
    </div>
  );
}

function ToolBtn({ icon, label, active, onClick, accent }: { icon: string; label: string; active: boolean; onClick: () => void; accent: string }) {
  return (
    <button onClick={onClick} title={label} style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      width: 32, height: 32, borderRadius: 6, fontSize: 14,
      background: active ? `${accent}20` : 'transparent',
      color: active ? accent : 'rgba(255,255,255,0.65)',
      border: active ? `1px solid ${accent}55` : '1px solid transparent',
      cursor: 'pointer',
    }}>{icon}</button>
  );
}

function ToolToggle({ label, active, onClick, accent }: { label: string; active: boolean; onClick: () => void; accent: string }) {
  return (
    <button onClick={onClick} style={{
      padding: '6px 10px', fontSize: 10.5, fontWeight: 500, borderRadius: 6,
      background: active ? `${accent}20` : 'transparent',
      color: active ? accent : 'rgba(255,255,255,0.5)',
      border: active ? `1px solid ${accent}55` : '1px solid rgba(255,255,255,0.06)',
      cursor: 'pointer',
    }}>{label}</button>
  );
}

function Divider() {
  return <div style={{ width: 1, height: 20, background: 'rgba(255,255,255,0.08)', margin: '0 4px' }} />;
}

function GridOverlay() {
  return (
    <div style={{
      position: 'absolute', inset: 0,
      backgroundImage: `
        linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)
      `,
      backgroundSize: '40px 40px',
      pointerEvents: 'none', zIndex: 45,
    }} />
  );
}

function SmartGuides({ rect, accent, canvas }: { rect: Rect; accent: string; canvas: { w: number; h: number } }) {
  // rect is fractional; convert to canvas-pixel space for placement.
  const px = { x: rect.x * canvas.w, y: rect.y * canvas.h, w: rect.w * canvas.w, h: rect.h * canvas.h };
  const cx = px.x + px.w / 2;
  const cy = px.y + px.h / 2;
  const lineStyle: React.CSSProperties = {
    position: 'absolute', background: accent, pointerEvents: 'none',
    boxShadow: `0 0 6px ${accent}`, zIndex: 44,
  };
  return (
    <>
      <div style={{ ...lineStyle, left: cx - 0.5, top: 0, width: 1, height: '100%', opacity: 0.5 }} />
      <div style={{ ...lineStyle, top: cy - 0.5, left: 0, width: '100%', height: 1, opacity: 0.5 }} />
      <DistanceMarker x={px.x} y={0} w={0} h={px.y} accent={accent} value={px.y} orient="vertical" />
      <DistanceMarker x={px.x} y={px.y + px.h} w={0} h={canvas.h - px.y - px.h} accent={accent} value={canvas.h - px.y - px.h} orient="vertical" />
      <DistanceMarker x={0} y={px.y} w={px.x} h={0} accent={accent} value={px.x} orient="horizontal" />
      <DistanceMarker x={px.x + px.w} y={px.y} w={canvas.w - px.x - px.w} h={0} accent={accent} value={canvas.w - px.x - px.w} orient="horizontal" />
    </>
  );
}

function DistanceMarker({ x, y, w, h, accent, value, orient }: { x: number; y: number; w: number; h: number; accent: string; value: number; orient: 'vertical' | 'horizontal' }) {
  const labelStyle: React.CSSProperties = {
    position: 'absolute', padding: '2px 6px',
    background: accent, color: '#000', fontSize: 10, fontWeight: 600,
    borderRadius: 3, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    pointerEvents: 'none', zIndex: 46,
  };
  if (orient === 'vertical') {
    return (
      <>
        <div style={{ position: 'absolute', left: x + 20, top: y, width: 1, height: h, background: accent, opacity: 0.6, zIndex: 44 }} />
        <div style={{ ...labelStyle, left: x + 28, top: y + h / 2 - 9 }}>{Math.round(value)}</div>
      </>
    );
  }
  return (
    <>
      <div style={{ position: 'absolute', left: x, top: y + 20, height: 1, width: w, background: accent, opacity: 0.6, zIndex: 44 }} />
      <div style={{ ...labelStyle, left: x + w / 2 - 16, top: y + 28 }}>{Math.round(value)}</div>
    </>
  );
}

function PropertiesPanel({
  accent, tile, selectedInstanceId, canvas, onChangeRect, onReset, onRemove,
}: {
  accent: string;
  tile: { rect: Rect; label: string; kind: TileType };
  selectedInstanceId: string;
  canvas: { w: number; h: number };
  onChangeRect: (r: Rect) => void;
  onReset?: () => void;
  onRemove?: () => void;
}) {
  const drag = usePanelDrag();
  return (
    <div ref={drag.panelRef} style={{
      position: 'absolute', top: 80, right: 16, width: 280,
      maxHeight: 'calc(100% - 100px)',
      borderRadius: 10,
      background: 'var(--surface-overlay, rgba(20,22,28,0.96))', backdropFilter: 'blur(20px)',
      border: '1px solid rgba(255,255,255,0.08)',
      boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
      zIndex: 55, overflow: 'hidden', display: 'flex', flexDirection: 'column',
      ...drag.panelStyle,
    }}>
      <div {...drag.handleProps} style={{ padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.06)', display: 'flex', alignItems: 'center', gap: 8, ...drag.handleProps.style }}>
        <div style={{ width: 8, height: 8, background: accent, borderRadius: 2 }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: '#fff' }}>{tile.label}</span>
        <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', fontFamily: '"JetBrains Mono", ui-monospace, monospace', marginLeft: 'auto' }}>{tile.kind} · {selectedInstanceId.slice(0, 8)}</span>
      </div>
      <div style={{ overflow: 'auto', padding: '4px 0' }}>
        <PropSection title="Position & size">
          <PropRow label="X"><PropNum key={selectedInstanceId} label="X position in pixels" v={tile.rect.x * canvas.w} cell={SNAP_FRAC * canvas.w} onChange={(px) => onChangeRect({ ...tile.rect, x: px / canvas.w })} /></PropRow>
          <PropRow label="Y"><PropNum key={selectedInstanceId} label="Y position in pixels" v={tile.rect.y * canvas.h} cell={SNAP_FRAC * canvas.h} onChange={(px) => onChangeRect({ ...tile.rect, y: px / canvas.h })} /></PropRow>
          <PropRow label="W"><PropNum key={selectedInstanceId} label="Width in pixels" v={tile.rect.w * canvas.w} cell={SNAP_FRAC * canvas.w} onChange={(px) => onChangeRect({ ...tile.rect, w: px / canvas.w })} /></PropRow>
          <PropRow label="H"><PropNum key={selectedInstanceId} label="Height in pixels" v={tile.rect.h * canvas.h} cell={SNAP_FRAC * canvas.h} onChange={(px) => onChangeRect({ ...tile.rect, h: px / canvas.h })} /></PropRow>
        </PropSection>
      </div>
      <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: 8, display: 'flex', gap: 6 }}>
        <button
          onClick={onReset}
          disabled={!onReset}
          title="Restore this tile to its default position and size"
          style={{
            flex: 1, padding: '7px', fontSize: 10.5, fontWeight: 600,
            background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.75)',
            border: '1px solid rgba(255,255,255,0.1)', borderRadius: 5,
            cursor: onReset ? 'pointer' : 'not-allowed',
          }}
        >Reset</button>
        <button
          onClick={onRemove}
          disabled={!onRemove}
          title={onRemove ? 'Remove this tile (add it back from the content library)' : 'This tile cannot be removed here'}
          style={{
            flex: 1, padding: '7px', fontSize: 10.5, fontWeight: 600,
            background: 'rgba(239,68,68,0.1)', color: onRemove ? '#fca5a5' : 'rgba(239,68,68,0.4)',
            border: '1px solid rgba(239,68,68,0.2)', borderRadius: 5,
            cursor: onRemove ? 'pointer' : 'not-allowed',
          }}
        >Remove</button>
      </div>
    </div>
  );
}

function PropSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ padding: '8px 14px', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
      <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 8, fontWeight: 600 }}>{title}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{children}</div>
    </div>
  );
}

function PropRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ width: 70, fontSize: 10.5, color: 'rgba(255,255,255,0.45)' }}>{label}</span>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>{children}</div>
    </div>
  );
}

/** A px field that keeps what is being typed to itself: the tile changes once,
 *  on Enter, on leaving the field, or when a held Up/Down is let go. Committing
 *  every keystroke clamped half-typed numbers (8 on the way to 800 became 200)
 *  and made each one an undo step. */
export function PropNum({ v, onChange, label, cell }: {
  v: number;
  onChange: (n: number) => void;
  /** Accessible name; the visible label is a single letter. */
  label: string;
  /** One snap cell in px: the Shift+Up/Down step. */
  cell: number;
}) {
  // null = not editing, show the live value. Mirrored in a ref because Esc and
  // Enter read it back (through blur) before React has re-rendered.
  const [draft, setDraftState] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const setDraft = (next: string | null) => { draftRef.current = next; setDraftState(next); };
  const commit = () => {
    const n = parseInt(draftRef.current ?? '', 10);
    setDraft(null);
    // An empty or unchanged field leaves the tile alone: its real position is
    // fractional, so writing back the rounded number would shift it.
    if (Number.isFinite(n) && n !== Math.round(v)) onChange(n);
  };
  return (
    <>
      <input
        type="text"
        inputMode="numeric"
        aria-label={label}
        value={draft ?? String(Math.round(v))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') {
            // Revert and leave the field; edit mode itself stays open.
            e.stopPropagation();
            setDraft(null);
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const typed = parseInt(draftRef.current ?? '', 10);
            const step = (e.shiftKey ? cell : 1) * (e.key === 'ArrowUp' ? 1 : -1);
            setDraft(String(Math.round((Number.isFinite(typed) ? typed : v) + step)));
          }
        }}
        onKeyUp={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') commit(); }}
        style={{
          flex: 1, fontSize: 11, padding: '4px 6px', borderRadius: 4,
          background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)',
          color: '#fff', fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          width: '100%',
        }}
      />
      <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.35)' }}>px</span>
    </>
  );
}

function EmToggle({ on, accent }: { on: boolean; accent: string }) {
  const [checked, setChecked] = useState(on);
  return (
    <button onClick={() => setChecked(!checked)} style={{
      width: 28, height: 16, borderRadius: 8,
      background: checked ? accent : 'rgba(255,255,255,0.1)',
      border: 'none', position: 'relative', cursor: 'pointer',
    }}>
      <div style={{
        position: 'absolute', top: 2, left: checked ? 14 : 2,
        width: 12, height: 12, borderRadius: 6, background: '#fff',
        transition: 'left .15s',
      }} />
    </button>
  );
}

function LayersPanel({ accent, selectedInstanceId, setSelectedInstanceId, tiles, canvas, labelFor }: {
  accent: string;
  selectedInstanceId: string;
  setSelectedInstanceId: (id: string) => void;
  tiles: TileInstance[];
  canvas: { w: number; h: number };
  labelFor: (type: TileType) => string;
}) {
  // A bundle tile (`bundle:<id>`) has no entry in TILE_META — it shares the
  // same fallback glyph the tile registry synthesizes for it.
  const kindIcon = (type: TileType): string => (isBundleTile(type) ? BUNDLE_TILE_ICON : TILE_META[type].icon);
  const drag = usePanelDrag();
  return (
    <div ref={drag.panelRef} style={{
      position: 'absolute', bottom: 16, left: 16, width: 240,
      borderRadius: 10, overflow: 'hidden',
      background: 'var(--surface-overlay, rgba(20,22,28,0.96))', backdropFilter: 'blur(20px)',
      border: '1px solid rgba(255,255,255,0.08)',
      boxShadow: '0 12px 40px rgba(0,0,0,0.5)', zIndex: 55,
      ...drag.panelStyle,
    }}>
      <div {...drag.handleProps} style={{ padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.06)', display: 'flex', alignItems: 'center', gap: 8, ...drag.handleProps.style }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: '#fff' }}>Layers</span>
        <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.4)', fontFamily: '"JetBrains Mono", ui-monospace, monospace', marginLeft: 'auto' }}>{tiles.length} tiles</span>
      </div>
      <div style={{ padding: 6 }}>
        {tiles.map((inst) => {
          const isSelected = selectedInstanceId === inst.instanceId;
          return (
            <button key={inst.instanceId} onClick={() => setSelectedInstanceId(inst.instanceId)} style={{
              width: '100%', display: 'flex', alignItems: 'center', gap: 8,
              padding: '6px 8px', borderRadius: 5, border: 'none', cursor: 'pointer',
              background: isSelected ? `${accent}25` : 'transparent',
              color: isSelected ? '#fff' : 'rgba(255,255,255,0.7)',
              textAlign: 'left',
            }}>
              <span style={{ fontSize: 11 }}>{kindIcon(inst.type)}</span>
              <span style={{ fontSize: 11, flex: 1 }}>{inst.name ?? labelFor(inst.type)}</span>
              <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
                {Math.round(inst.rect.w * canvas.w)}×{Math.round(inst.rect.h * canvas.h)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
