// Works out how tiles travel when the layout changes under them (Auto-fit,
// Undo, Restore, add, remove). Pure; useTileMotion plays the result.
//
// The geometry is the committed layout, before and after. Nothing is measured
// from the page, where a tile may still be on its way from the last change.
import type { Rect } from './layout';

/** Changes smaller than this are not worth a movement. */
const MIN_PX = 0.75;
/** The last tile to set off does so this long after the first. */
const STAGGER_MS = 120;
const STAGGER_STEP_MS = 20;

export interface TileMove { id: string; dx: number; dy: number; sx: number; sy: number; delay: number }

export function planTileMotion(
  before: ReadonlyMap<string, Rect>, after: ReadonlyMap<string, Rect>, canvas: { w: number; h: number },
  /** Moved by hand, so it is already where it belongs. */
  held?: string | null,
): { moves: TileMove[]; entering: { id: string; delay: number }[] } {
  const moves: TileMove[] = [];
  const entering: { id: string; delay: number }[] = [];
  const order = [...after].sort(([, a], [, b]) => a.y - b.y || a.x - b.x);
  for (const [id, to] of order) {
    const from = before.get(id);
    if (!from) { entering.push({ id, delay: 0 }); continue; }
    if (id === held || !(to.w > 0) || !(to.h > 0)) continue;
    const dx = (from.x - to.x) * canvas.w;
    const dy = (from.y - to.y) * canvas.h;
    const dw = (from.w - to.w) * canvas.w;
    const dh = (from.h - to.h) * canvas.h;
    if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dw), Math.abs(dh)) < MIN_PX) continue;
    moves.push({ id, dx, dy, sx: from.w / to.w, sy: from.h / to.h, delay: 0 });
  }
  for (const list of [moves, entering]) {
    const step = list.length > 1 ? Math.min(STAGGER_STEP_MS, STAGGER_MS / (list.length - 1)) : 0;
    list.forEach((m, i) => { m.delay = i * step; });
  }
  return { moves, entering };
}

export interface LeavingTile<T> { tile: T; index: number }

/** The tiles to render: the layout's, plus those still on their way out, each
 *  at the index it had. Moving a tile in the list would reload any frame in it. */
export function withLeaving<T extends { instanceId: string }>(tiles: T[], leaving: LeavingTile<T>[]): T[] {
  const extra = leaving.filter(({ tile }) => !tiles.some((t) => t.instanceId === tile.instanceId));
  if (extra.length === 0) return tiles;
  const out = [...tiles];
  for (const { tile, index } of [...extra].sort((a, b) => a.index - b.index)) out.splice(Math.min(index, out.length), 0, tile);
  return out;
}
