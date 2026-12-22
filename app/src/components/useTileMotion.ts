import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Rect, TileInstance } from '../state/layout';
import { animate, DUR, EASE } from '../state/motion';
import { planTileMotion, withLeaving, type LeavingTile } from '../state/tileMotion';

const LEAVE_MS = 140;
const LEAVE_ANIM_MS = 130;
/** A hand-made change is committed right after `hold`; this only stops an old
 *  one from swallowing a later movement. */
const HOLD_MS = 250;

const frameOf = (id: string) => document.querySelector<HTMLElement>(`[data-tile-id="${CSS.escape(id)}"]`);

/** Makes layout changes visible: tiles glide to their new places, new ones pop
 *  in with a short accent ring, removed ones shrink away.
 *
 *  Only `transform` moves. The real geometry changes once, up front, so every
 *  canvas resizes once and the content must size itself from layout
 *  (clientWidth), never from getBoundingClientRect, which includes the
 *  transform. */
export function useTileMotion({ tiles, rectOf, canvas, scope, accent, off, snaps }: {
  tiles: TileInstance[];
  /** Where a tile is painted, as fractions of the canvas. */
  rectOf: (tile: TileInstance) => Rect;
  canvas: { w: number; h: number };
  /** Changes when tiles jump for a reason that is not an edit: another profile,
   *  orientation or window size. Nothing travels across a change of scope. */
  scope: string;
  accent: string;
  off: boolean;
  /** Tiles that must not travel (the video, whose native window cannot follow). */
  snaps: (tile: TileInstance) => boolean;
}): { shown: TileInstance[]; hold: (id: string) => void } {
  const committed = useRef<{ scope: string; tiles: TileInstance[]; rects: Map<string, Rect> } | null>(null);
  const held = useRef<{ id: string; at: number } | null>(null);
  const [leaving, setLeaving] = useState<LeavingTile<TileInstance>[]>([]);
  const hold = useCallback((id: string) => { held.current = { id, at: performance.now() }; }, []);

  // Read during render on purpose: a tile dropped from the layout must still be
  // in this very render, or React unmounts it before it can leave.
  const last = committed.current;
  const sameScope = !off && last?.scope === scope;
  const gone = !sameScope ? [] : last.tiles
    .map((tile, index) => ({ tile, index }))
    .filter(({ tile }) => !snaps(tile) && !tiles.some((t) => t.instanceId === tile.instanceId));

  useLayoutEffect(() => {
    const rects = new Map(tiles.map((t) => [t.instanceId, rectOf(t)]));
    committed.current = { scope, tiles, rects };
    if (!sameScope) { setLeaving((l) => (l.length ? [] : l)); return; }
    // Undone while still leaving: the same element is a normal tile again.
    for (const { tile } of leaving) {
      if (!rects.has(tile.instanceId)) continue;
      const el = frameOf(tile.instanceId);
      el?.toggleAttribute('inert', false);
      el?.getAnimations().forEach((a) => a.cancel());
    }

    const direct = held.current && performance.now() - held.current.at < HOLD_MS ? held.current.id : null;
    held.current = null;
    const { moves, entering } = planTileMotion(last.rects, rects, canvas, direct);
    const snapped = new Set(tiles.filter(snaps).map((t) => t.instanceId));
    for (const m of moves) {
      if (snapped.has(m.id)) continue;
      animate(frameOf(m.id), [
        { transformOrigin: '0 0', transform: `translate(${m.dx}px, ${m.dy}px) scale(${m.sx}, ${m.sy})` },
        { transformOrigin: '0 0', transform: 'none' },
      ], { duration: 240, delay: m.delay, easing: EASE.out, fill: 'backwards' });
    }
    for (const e of entering) {
      if (snapped.has(e.id)) continue;
      const el = frameOf(e.id);
      animate(el, [{ transform: 'scale(.96)' }, { transform: 'none' }], { duration: 200, delay: e.delay, easing: EASE.out, fill: 'backwards' });
      // Not for a whole layout at once: then there is nothing to find.
      if (entering.length <= 3) {
        animate(el, [{ boxShadow: `0 0 0 2px ${accent}, 0 0 40px -8px ${accent}` }, { boxShadow: `0 0 0 2px ${accent}00, 0 0 40px -8px ${accent}00` }],
          { duration: DUR.ambient, easing: EASE.in });
      }
    }

    if (gone.length === 0) return;
    for (const { tile } of gone) {
      const el = frameOf(tile.instanceId);
      el?.toggleAttribute('inert', true);
      animate(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: LEAVE_ANIM_MS, easing: EASE.in, fill: 'forwards' });
    }
    setLeaving((l) => [...l, ...gone]);
    setTimeout(() => setLeaving((l) => l.filter((x) => !gone.includes(x))), LEAVE_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a changed layout moves tiles
  }, [tiles, scope, off]);

  return { shown: sameScope ? withLeaving(tiles, [...leaving, ...gone]) : tiles, hold };
}
