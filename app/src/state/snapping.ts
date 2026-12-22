/** Magnetic alignment for dragging and resizing tiles: the lines a tile can
 *  stick to, and what to draw while it does. Pure; TileFrame runs it on every
 *  pointer move and the guides overlay in components/edit.tsx draws the result.
 *
 *  Everything inside works in canvas pixels, because "8 px away" has to mean
 *  the same distance on both axes. */
import {
  CHROME_BOTTOM_PX, SNAP_FRAC, isBackdrop, moveRectFrac, renderRectFrac, resizeRectFrac, snapFrac,
  type Rect, type ResizeEdge, type TileInstance,
} from './layout';

/** How near a line has to be to catch a tile, and to let it go again. The
 *  difference is what makes it feel magnetic instead of jittery. */
const CATCH_PX = 8;
const RELEASE_PX = 12;
/** The gap the starter layouts are drawn with. */
const STANDARD_GAP_PX = 14;
/** Tiles further apart than this are not "next to" each other. */
const MAX_GAP_PX = 60;

export interface Neighbour {
  rect: Rect;
  /** A visualizer that other tiles sit on: worth lining up with, but nothing
   *  keeps a gap to it. */
  backdrop: boolean;
}

/** What the tile `movingId` can line up with: every other tile, where it is
 *  drawn. The moving tile does not count as sitting on a visualizer, or a
 *  visualizer would stop being a neighbour as soon as you dragged over it. */
export function neighboursOf(
  movingId: string, tiles: TileInstance[], canvas: { w: number; h: number }, topInsetPx: number,
): Neighbour[] {
  const others = tiles.filter((t) => t.instanceId !== movingId);
  return others.map((t) => ({ rect: renderRectFrac(t.rect, canvas, topInsetPx), backdrop: isBackdrop(t, others) }));
}

export interface SnapContext {
  others: Neighbour[];
  canvas: { w: number; h: number };
  topInsetPx: number;
}

type Axis = 'x' | 'y';
/** Which part of the moving tile sits on a line. */
type Part = 'start' | 'middle' | 'end';

interface Target {
  part: Part;
  at: number;
  kind: 'edge' | 'middle' | 'gap' | 'size' | 'canvas';
}

/** The alignment in force on each axis, fed back in on the next move. */
export interface SnapHold { x: Target | null; y: Target | null }

/** In canvas px. A `line` runs across `axis` at `at`, between `from` and `to`
 *  on the other axis. A `gap` spans `from` to `to` along `axis`, drawn at `at`
 *  on the other one. */
export interface Guide { kind: 'line' | 'gap'; axis: Axis; at: number; from: number; to: number }

export interface Snapped { rect: Rect; guides: Guide[]; hold: SnapHold }

/** One axis of a box. */
interface Span { start: number; end: number }
interface Box { x: Span; y: Span; backdrop: boolean }

const cross = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x');
const middle = (s: Span) => (s.start + s.end) / 2;
const partOf = (s: Span, part: Part) => (part === 'start' ? s.start : part === 'end' ? s.end : middle(s));
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

function toBox(r: Rect, canvas: { w: number; h: number }, backdrop = false): Box {
  return {
    x: { start: r.x * canvas.w, end: (r.x + r.w) * canvas.w },
    y: { start: r.y * canvas.h, end: (r.y + r.h) * canvas.h },
    backdrop,
  };
}

interface Gap { size: number; from: number; to: number; at: number }

/** The gaps between tiles that sit directly next to each other along `axis`. */
function gapsBetween(boxes: Box[], axis: Axis): Gap[] {
  const tiles = boxes.filter((b) => !b.backdrop);
  const out: Gap[] = [];
  for (const a of tiles) {
    for (const b of tiles) {
      const size = b[axis].start - a[axis].end;
      if (a === b || size < 1 || size > MAX_GAP_PX) continue;
      const [p, q] = [a[cross(axis)], b[cross(axis)]];
      if (!overlaps(p, q)) continue;
      out.push({ size, from: a[axis].end, to: b[axis].start, at: (Math.max(p.start, q.start) + Math.min(p.end, q.end)) / 2 });
    }
  }
  return out;
}

/** The nearest tile on each side of `me` along `axis`. */
function besides(me: Box, boxes: Box[], axis: Axis): { before: Box | null; after: Box | null } {
  let before: Box | null = null;
  let after: Box | null = null;
  const centre = middle(me[axis]);
  for (const b of boxes) {
    if (b.backdrop || !overlaps(me[cross(axis)], b[cross(axis)])) continue;
    if (middle(b[axis]) < centre) {
      if (!before || b[axis].end > before[axis].end) before = b;
    } else if (!after || b[axis].start < after[axis].start) after = b;
  }
  return { before, after };
}

function targetsFor(me: Box, boxes: Box[], axis: Axis, parts: Part[], ctx: SnapContext): Target[] {
  const out: Target[] = [];
  const add = (part: Part, at: number, kind: Target['kind']) => { if (parts.includes(part)) out.push({ part, at, kind }); };
  const limit = axis === 'x' ? ctx.canvas.w : ctx.canvas.h;
  const lo = axis === 'x' ? 0 : ctx.topInsetPx;
  const hi = axis === 'x' ? limit : limit - CHROME_BOTTOM_PX;
  add('start', lo, 'canvas');
  add('end', hi, 'canvas');
  add('middle', limit / 2, 'middle');

  const gaps = [...new Set([STANDARD_GAP_PX, ...gapsBetween(boxes, axis).map((g) => Math.round(g.size * 2) / 2)])];
  const resizing = !parts.includes('middle');
  for (const b of boxes) {
    const span = b[axis];
    for (const edge of [span.start, span.end]) { add('start', edge, 'edge'); add('end', edge, 'edge'); }
    add('middle', middle(span), 'middle');
    if (resizing) {
      add('end', me[axis].start + span.end - span.start, 'size');
      add('start', me[axis].end - span.end + span.start, 'size');
    }
    if (b.backdrop || !overlaps(me[cross(axis)], b[cross(axis)])) continue;
    for (const gap of gaps) { add('start', span.end + gap, 'gap'); add('end', span.start - gap, 'gap'); }
  }
  const { before, after } = besides(me, boxes, axis);
  // Only where it fits: a tile lying on its neighbour has no gap to sit in.
  if (before && after && after[axis].start - before[axis].end >= me[axis].end - me[axis].start) add('middle', (before[axis].end + after[axis].start) / 2, 'gap');
  return out;
}

const sameTarget = (a: Target, b: Target | null) => b !== null && a.part === b.part && a.kind === b.kind && Math.abs(a.at - b.at) < 0.5;

function pick(span: Span, targets: Target[], held: Target | null): Target | null {
  let best: Target | null = null;
  let bestScore = Infinity;
  for (const t of targets) {
    const distance = Math.abs(partOf(span, t.part) - t.at);
    const isHeld = sameTarget(t, held);
    if (distance > (isHeld ? RELEASE_PX : CATCH_PX)) continue;
    // On a tie an edge or a gap says more than a middle or a matching size.
    const score = distance - (isHeld ? RELEASE_PX - CATCH_PX : 0) + (t.kind === 'middle' || t.kind === 'size' ? 0.5 : 0);
    if (score < bestScore) { bestScore = score; best = t; }
  }
  return best;
}

/** What to draw for the alignment that ended up in force on `axis`. */
function guidesFor(me: Box, boxes: Box[], axis: Axis, target: Target): Guide[] {
  const other = cross(axis);
  const on = (a: number, b: number) => Math.abs(a - b) < 0.75;
  if (target.kind === 'gap') {
    const { before, after } = besides(me, boxes, axis);
    const own = gapsBetween([me, ...[before, after].filter((b) => b !== null)], axis)
      .filter((g) => on(g.to, me[axis].start) || on(g.from, me[axis].end));
    const size = target.part === 'middle' && before ? me[axis].start - before[axis].end
      : target.part === 'start' && before ? me[axis].start - before[axis].end
        : after ? after[axis].start - me[axis].end : 0;
    // Centred between neighbours further apart than gapsBetween looks.
    if (target.part === 'middle' && before && after && size > MAX_GAP_PX) {
      const at = middle(me[other]);
      return [
        { kind: 'gap', axis, at, from: before[axis].end, to: me[axis].start },
        { kind: 'gap', axis, at, from: me[axis].end, to: after[axis].start },
      ];
    }
    const equal = gapsBetween(boxes, axis).filter((g) => on(g.size, size)).slice(0, 3);
    return [...own.filter((g) => on(g.size, size)), ...equal].map(({ at, from, to }) => ({ kind: 'gap', axis, at, from, to }));
  }
  const at = partOf(me[axis], target.part);
  const aligned = boxes.filter((b) => (target.kind === 'size'
    ? on(b[axis].end - b[axis].start, me[axis].end - me[axis].start)
    : target.kind === 'middle' ? on(middle(b[axis]), at) : on(b[axis].start, at) || on(b[axis].end, at)));
  if (target.kind === 'size') {
    // Equal sizes share no line: mark the span of each tile instead.
    return [me, ...aligned.slice(0, 2)].map((b) => ({ kind: 'gap', axis, at: middle(b[other]), from: b[axis].start, to: b[axis].end }));
  }
  const spans = [me, ...aligned].map((b) => b[other]);
  return [{
    kind: 'line', axis, at,
    from: Math.min(...spans.map((s) => s.start)), to: Math.max(...spans.map((s) => s.end)),
  }];
}

/** Drop alignments the canvas edge or minimum size overruled, and draw the rest. */
function finish(rect: Rect, boxes: Box[], hold: SnapHold, ctx: SnapContext): Snapped {
  const me = toBox(rect, ctx.canvas);
  const guides: Guide[] = [];
  const kept: SnapHold = { x: null, y: null };
  for (const axis of ['x', 'y'] as const) {
    const t = hold[axis];
    if (!t || Math.abs(partOf(me[axis], t.part) - t.at) > 0.75) continue;
    kept[axis] = t;
    guides.push(...guidesFor(me, boxes, axis, t));
  }
  return { rect, guides, hold: kept };
}

/** Place a dragged tile. `raw` is where the pointer alone would put it. */
export function snapMove(raw: Rect, ctx: SnapContext, held: SnapHold): Snapped {
  const boxes = ctx.others.map((o) => toBox(o.rect, ctx.canvas, o.backdrop));
  const me = toBox(raw, ctx.canvas);
  const next = { ...raw };
  const hold: SnapHold = { x: null, y: null };
  for (const axis of ['x', 'y'] as const) {
    const t = pick(me[axis], targetsFor(me, boxes, axis, ['start', 'middle', 'end'], ctx), held[axis]);
    hold[axis] = t;
    const size = axis === 'x' ? ctx.canvas.w : ctx.canvas.h;
    next[axis] = t ? raw[axis] + (t.at - partOf(me[axis], t.part)) / size : snapFrac(raw[axis]);
  }
  return finish(moveRectFrac(next, ctx.canvas, ctx.topInsetPx), boxes, hold, ctx);
}

/** Resize from `orig` by the pointer's travel. Only the held edges move. */
export function snapResize(orig: Rect, edge: ResizeEdge, dx: number, dy: number, ctx: SnapContext, held: SnapHold): Snapped {
  const boxes = ctx.others.map((o) => toBox(o.rect, ctx.canvas, o.backdrop));
  // Neighbours are judged by where the tile is now, not where it started.
  const me = toBox(resizeRectFrac(orig, edge, dx, dy, ctx.canvas, { snap: false, topInsetPx: ctx.topInsetPx }), ctx.canvas);
  const hold: SnapHold = { x: null, y: null };
  const rect = resizeRectFrac(orig, edge, dx, dy, ctx.canvas, {
    topInsetPx: ctx.topInsetPx,
    snap: (v, axis) => {
      const part: Part = edge.includes(axis === 'x' ? 'w' : 'n') ? 'start' : 'end';
      const size = axis === 'x' ? ctx.canvas.w : ctx.canvas.h;
      const at = v * size;
      const t = pick({ start: at, end: at }, targetsFor(me, boxes, axis, [part], ctx), held[axis]);
      hold[axis] = t;
      return t ? t.at / size : snapFrac(v);
    },
  });
  return finish(rect, boxes, hold, ctx);
}

/** The grid step in px on each axis: SNAP_FRAC is a share of each side, so the
 *  cells are not square. */
export function gridSnap(canvas: { w: number; h: number }): { x: number; y: number } {
  return { x: SNAP_FRAC * canvas.w, y: SNAP_FRAC * canvas.h };
}

