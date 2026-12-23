import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Rect, ResizeEdge } from '../state/layout';
import { TileBoxContext } from '../phone/tileBox';
import { Icon } from './Icon';
import { animate, DUR, EASE } from '../state/motion';
import { CHROME_TOP_PX, moveRectFrac, resizeRectFrac } from '../state/layout';
import { snapMove, snapResize, type Guide, type Neighbour, type SnapHold } from '../state/snapping';
import { setTileGesture } from '../state/tileGesture';

type Mode =
  | { kind: 'idle' }
  | { kind: 'move'; pointerId: number; startX: number; startY: number; orig: Rect | null }
  | { kind: 'resize'; pointerId: number; startX: number; startY: number; orig: Rect | null; edge: ResizeEdge };

function pointerToFraction(e: PointerEvent | React.PointerEvent): { x: number; y: number } {
  const root = document.querySelector<HTMLElement>('[data-canvas-root]');
  if (!root) return { x: 0, y: 0 };
  const r = root.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / r.width,
    y: (e.clientY - r.top) / r.height,
  };
}

function getCanvasPx(): { w: number; h: number } {
  const root = document.querySelector<HTMLElement>('[data-canvas-root]');
  if (!root) return { w: window.innerWidth, h: window.innerHeight };
  const r = root.getBoundingClientRect();
  return { w: r.width, h: r.height };
}

/** How long a tile takes to open large and to go back. */
export const ENLARGE_MS = DUR.base;
/** Above the scrim App puts over the other tiles, below the bars (10). */
const ENLARGED_Z = 9;

export function TileFrame({
  id, rect, editing, selected, onSelect, onChange, accent, children, snap: snapEnabled = true,
  neighbours, topInsetPx = CHROME_TOP_PX, suppressBackdropBlur = false, highlight = false, enlarged = false, onToggleEnlarged,
}: {
  id: string;
  rect: Rect;
  editing: boolean;
  selected: boolean;
  /** True when this tile overlaps an animating surface (a viz tile) and
   *  its backdrop blur must switch off — see the perf comment on the root
   *  style (0.9.13). */
  suppressBackdropBlur?: boolean;
  /** Briefly outlined so the user can find what they just added (App). */
  highlight?: boolean;
  /** Open large: `rect` is then the large one, and nothing about it is saved. */
  enlarged?: boolean;
  onToggleEnlarged?: () => void;
  onSelect: () => void;
  onChange: (next: Rect) => void;
  accent: string;
  children: React.ReactNode;
  snap?: boolean;
  /** The other tiles as shown, for alignment. Read once per gesture. */
  neighbours?: () => Neighbour[];
  topInsetPx?: number;
}) {
  const modeRef = useRef<Mode>({ kind: 'idle' });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Read live inside the global pointermove closure — the effect attaches once
  // per `editing` change, so closure-captured props would go stale on toggle.
  const snapRef = useRef(snapEnabled);
  snapRef.current = snapEnabled;
  const neighboursRef = useRef(neighbours);
  neighboursRef.current = neighbours;
  const topInsetRef = useRef(topInsetPx);
  topInsetRef.current = topInsetPx;
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const [, force] = useState(0);

  const elRef = useRef<HTMLDivElement>(null);
  /** Rect being dragged/resized right now. Non-null ONLY between pointerdown
   *  and pointerup. While set, the element's geometry is written straight to
   *  its inline style and NO React state is touched — committing per
   *  pointermove re-rendered every tile in the profile and repainted every map
   *  canvas, ~4 repaints per mouse move (0.7.3 P1). */
  const liveRectRef = useRef<Rect | null>(null);
  /** What this gesture can line up with, and what it is lined up with now. */
  const snapStateRef = useRef<{ others: Neighbour[]; hold: SnapHold }>({ others: [], hold: { x: null, y: null } });

  const applyRectToDom = (r: Rect) => {
    const el = elRef.current;
    if (!el) return;
    el.style.left = `${r.x * 100}%`;
    el.style.top = `${r.y * 100}%`;
    el.style.width = `${r.w * 100}%`;
    el.style.height = `${r.h * 100}%`;
  };

  // Opening large and going back: the real size is set at once, so a canvas
  // inside resizes once, and a transform plays the way there.
  const shownRef = useRef({ rect, enlarged });
  useLayoutEffect(() => {
    const from = shownRef.current;
    shownRef.current = { rect, enlarged };
    if (from.enlarged === enlarged) return;
    const c = getCanvasPx();
    const start = `translate(${(from.rect.x - rect.x) * c.w}px, ${(from.rect.y - rect.y) * c.h}px) scale(${from.rect.w / rect.w}, ${from.rect.h / rect.h})`;
    animate(
      elRef.current,
      [{ transform: start, transformOrigin: '0 0', zIndex: ENLARGED_Z }, { transform: 'none', transformOrigin: '0 0', zIndex: ENLARGED_Z }],
      { duration: ENLARGE_MS, easing: EASE.out },
    );
  });
  const box = useMemo(() => {
    if (!enlarged) return null;
    const c = getCanvasPx();
    return { w: rect.w * c.w, h: rect.h * c.h };
  }, [enlarged, rect.w, rect.h]);
  const onDoubleClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (editing || !onToggleEnlarged || !target.closest('[data-tile-header]') || target.closest(INTERACTIVE_SELECTOR)) return;
    window.getSelection()?.removeAllRanges(); // the title the double-click selected
    onToggleEnlarged();
  };

  useEffect(() => {
    if (!editing) return;
    const onMove = (e: PointerEvent) => {
      const m = modeRef.current;
      if (m.kind === 'idle' || e.pointerId !== m.pointerId) return;
      if (!m.orig) {
        // First move of the gesture. The rect is read here, not at pointerdown,
        // because the press itself can commit a number still being typed for
        // this tile. Capturing here too leaves a plain click on its own target.
        m.orig = rectRef.current;
        // Grabbed while still gliding from an Auto-fit or Undo: land now.
        elRef.current?.getAnimations().forEach((a) => a.cancel());
        snapStateRef.current = { others: neighboursRef.current?.() ?? [], hold: { x: null, y: null } };
        try { elRef.current?.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      }
      const orig = m.orig;
      const p = pointerToFraction(e);
      const canvasPx = getCanvasPx();
      const free = !snapRef.current || e.altKey;
      const topInset = topInsetRef.current;
      const dx = p.x - m.startX;
      const dy = p.y - m.startY;
      const moved = { ...orig, x: orig.x + dx, y: orig.y + dy };
      let next: Rect;
      let guides: Guide[] = [];
      if (free) {
        next = m.kind === 'move'
          ? moveRectFrac(moved, canvasPx, topInset)
          : resizeRectFrac(orig, m.edge, dx, dy, canvasPx, { snap: false, topInsetPx: topInset });
        snapStateRef.current.hold = { x: null, y: null };
      } else {
        const { others, hold } = snapStateRef.current;
        const ctx = { others, canvas: canvasPx, topInsetPx: topInset };
        const snapped = m.kind === 'move' ? snapMove(moved, ctx, hold) : snapResize(orig, m.edge, dx, dy, ctx, hold);
        snapStateRef.current.hold = snapped.hold;
        next = snapped.rect;
        guides = snapped.guides;
      }
      liveRectRef.current = next;
      applyRectToDom(next);
      setTileGesture({ kind: m.kind, rect: next, guides, pointer: { x: p.x * canvasPx.w, y: p.y * canvasPx.h } });
    };
    const onUp = (e: PointerEvent) => {
      const m = modeRef.current;
      if (m.kind === 'idle' || e.pointerId !== m.pointerId) return;
      const live = liveRectRef.current;
      modeRef.current = { kind: 'idle' };
      liveRectRef.current = null;
      setTileGesture(null);
      // One commit for the whole gesture. React re-renders with the same
      // geometry already written to the DOM, so there is no visual snap.
      if (live) onChangeRef.current(live);
      force((n) => n + 1);
    };
    /** Abandon the gesture and put the tile back. The DOM is written directly
     *  because React still believes the committed rect is what it shows. */
    const cancel = () => {
      if (modeRef.current.kind === 'idle') return;
      modeRef.current = { kind: 'idle' };
      if (!liveRectRef.current) return;
      liveRectRef.current = null;
      setTileGesture(null);
      applyRectToDom(rectRef.current);
      force((n) => n + 1);
    };
    // Also fires after every normal pointerup, but onUp has gone idle by then.
    const onLost = (e: PointerEvent) => {
      const m = modeRef.current;
      if (m.kind !== 'idle' && e.pointerId === m.pointerId) cancel();
    };
    // Esc drops the drag, not edit mode: capture phase, ahead of App's handler.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || modeRef.current.kind === 'idle') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onLost);
    window.addEventListener('lostpointercapture', onLost);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onLost);
      window.removeEventListener('lostpointercapture', onLost);
      window.removeEventListener('keydown', onKey, true);
      cancel();
    };
  }, [editing]);

  /** Leave a focused edit-panel field first, so what was typed there commits to
   *  the tile it was typed for, and the arrow keys nudge again. */
  const blurField = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const startMove = (e: React.PointerEvent) => {
    blurField();
    onSelect();
    const p = pointerToFraction(e);
    modeRef.current = { kind: 'move', pointerId: e.pointerId, startX: p.x, startY: p.y, orig: null };
    force((n) => n + 1);
    e.preventDefault();
  };

  /** Pointerdown on the tile body in edit mode. We skip drag-start when the
   *  click landed on an interactive element so users can configure tiles
   *  in-place (e.g., type a Twitch channel, pick a stock ticker, click a
   *  Stream Deck cell). Clicks on plain body chrome still grab the tile.
   *  The selector covers native form controls plus common ARIA roles used
   *  by custom components (e.g., the volume Slider's role="slider"). */
  const INTERACTIVE_SELECTOR =
    'button, input, textarea, select, a, label, [contenteditable], ' +
    '[role="button"], [role="slider"], [role="tab"], [role="link"], ' +
    '[role="checkbox"], [role="switch"], [role="menuitem"], ' +
    '[data-no-drag]';
  const startMoveOnFrame = (e: React.PointerEvent) => {
    // Primary button only: a right- or middle-press is not a drag.
    if (!editing || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) {
      if (!elRef.current?.contains(document.activeElement)) blurField();
      onSelect();
      return;
    }
    startMove(e);
  };
  const startResize = (edge: ResizeEdge) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    blurField();
    onSelect();
    const p = pointerToFraction(e);
    modeRef.current = { kind: 'resize', pointerId: e.pointerId, startX: p.x, startY: p.y, orig: null, edge };
    force((n) => n + 1);
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={elRef}
      data-tile-id={id}
      data-tile-editing={editing ? '' : undefined}
      onPointerDown={startMoveOnFrame}
      onDoubleClick={onDoubleClick}
      style={{
        position: 'absolute',
        // Contain every tile's INTERNAL z-indexes (0.9.12). The frame has no
        // z-index of its own, so without this it creates no stacking
        // context — and any positioned child with zIndex > 0 (the viz hero
        // stacks its overlay/lyrics/transport at zIndex 1–5) escapes into
        // the canvas-root context and paints ABOVE every z-auto sibling
        // tile regardless of DOM order. That defeated 0.9.8's paintOrder()
        // and was the real "new tiles still hide behind the visualizer"
        // mechanism. isolation creates the context with no other side
        // effects; sibling stacking is now purely DOM order again.
        isolation: 'isolate',
        zIndex: enlarged ? ENLARGED_Z : undefined,
        // Tiles are see-through; the ones behind must not show in a large one.
        background: enlarged ? '#0d0f14' : undefined,
        // Perf (0.9.13): a tile whose backdrop contains an ANIMATING surface
        // forces the compositor to re-blur its whole backdrop-filter region
        // every frame — measured at ~+75% of a core for eight glass tiles
        // over one animating canvas, vs ~free over static content. App flags
        // tiles that overlap a visualizer rect; their glass blur switches
        // off via the same CSS var the themes use. Non-overlapping tiles
        // keep the exact glass look.
        ...(suppressBackdropBlur ? ({ '--tile-blur': 'none' } as React.CSSProperties) : null),
        // Render from the live rect while a gesture is in flight: an unrelated
        // App re-render mid-drag would otherwise snap the tile back to the
        // last committed rect.
        left: `${(liveRectRef.current ?? rect).x * 100}%`,
        top: `${(liveRectRef.current ?? rect).y * 100}%`,
        width: `${(liveRectRef.current ?? rect).w * 100}%`,
        height: `${(liveRectRef.current ?? rect).h * 100}%`,
        outline: (editing && selected) || highlight ? `2px solid ${accent}` : 'none',
        outlineOffset: 2,
        borderRadius: 14,
        boxShadow: (editing && selected) || highlight ? `0 0 0 1px ${accent}55, 0 0 40px -8px ${accent}aa` : 'none',
        transition: 'outline-color var(--dur-fast), box-shadow var(--dur-fast)',
        userSelect: editing ? 'none' : 'auto',
        cursor: editing ? 'grab' : 'auto',
      }}
    >
      <TileBoxContext.Provider value={box}>{children}</TileBoxContext.Provider>
      {!editing && onToggleEnlarged && (
        <button
          className="tile-enlarge"
          onClick={onToggleEnlarged}
          aria-pressed={enlarged}
          aria-label="Open this tile large"
          title={enlarged ? 'Back to its place (Esc)' : 'Open large'}
          style={{
            // In the middle of the header, which titles and badges leave free.
            position: 'absolute', top: 5, left: '50%', transform: 'translateX(-50%)', zIndex: 6,
            width: 40, height: 20, padding: 0, borderRadius: 6, cursor: 'pointer', fontSize: 12, lineHeight: '18px',
            background: 'rgba(8,9,12,0.8)', color: 'rgba(255,255,255,0.85)', border: '1px solid rgba(255,255,255,0.15)',
          }}
        ><Icon name={enlarged ? 'x' : 'maximize'} size={13} /></button>
      )}
      {editing && (
        <>
          {selected && (
            <>
              <Handle accent={accent} edge="nw" onDown={startResize('nw')} />
              <Handle accent={accent} edge="ne" onDown={startResize('ne')} />
              <Handle accent={accent} edge="sw" onDown={startResize('sw')} />
              <Handle accent={accent} edge="se" onDown={startResize('se')} />
              <Handle accent={accent} edge="n"  onDown={startResize('n')} />
              <Handle accent={accent} edge="s"  onDown={startResize('s')} />
              <Handle accent={accent} edge="e"  onDown={startResize('e')} />
              <Handle accent={accent} edge="w"  onDown={startResize('w')} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function Handle({
  accent, edge, onDown,
}: {
  accent: string;
  edge: ResizeEdge;
  onDown: (e: React.PointerEvent) => void;
}) {
  const pos: React.CSSProperties = (() => {
    switch (edge) {
      case 'nw': return { top: -6, left: -6, cursor: 'nwse-resize' };
      case 'ne': return { top: -6, right: -6, cursor: 'nesw-resize' };
      case 'sw': return { bottom: -6, left: -6, cursor: 'nesw-resize' };
      case 'se': return { bottom: -6, right: -6, cursor: 'nwse-resize' };
      case 'n':  return { top: -6, left: '50%', transform: 'translateX(-50%)', cursor: 'ns-resize' };
      case 's':  return { bottom: -6, left: '50%', transform: 'translateX(-50%)', cursor: 'ns-resize' };
      case 'e':  return { right: -6, top: '50%', transform: 'translateY(-50%)', cursor: 'ew-resize' };
      case 'w':  return { left: -6, top: '50%', transform: 'translateY(-50%)', cursor: 'ew-resize' };
    }
  })();
  return (
    <div
      onPointerDown={onDown}
      style={{
        position: 'absolute', width: 12, height: 12, zIndex: 6,
        background: '#06070a', border: `2px solid ${accent}`, borderRadius: 2,
        ...pos,
      }}
    />
  );
}
