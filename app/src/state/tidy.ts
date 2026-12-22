/** Tidy up a dashboard: keep the arrangement the user made, but give it even
 *  gaps, shared edges and no overlaps.
 *
 *  A layout people build by hand is nearly always columns of rows of columns.
 *  `split` finds that structure by cutting between tiles where they overlap
 *  least, and `place` rebuilds it with every part sized in proportion to what
 *  it has now, so a big tile stays the big one. */
import {
  CHROME_BOTTOM_PX, CHROME_TOP_PX, MIN_SIZE_PX, SNAP_FRAC,
  arrangeTiles, findEmptyRect, moveRectFrac, rectsOverlap, renderRectFrac,
  type Rect, type TileInstance,
} from './layout';

/** Between tiles and around the outside, in px. */
const GAP = 14;
/** Neighbours this close in size were meant to be the same size. */
const SAME_SIZE = 0.15;
/** Overlap that still counts as a clean cut, as a share of the area. */
const CLEAN = 0.02;
/** Over a backdrop, a space wider than this (px) was left on purpose. */
const OPEN_SPACE = 60;
/** Overlap beyond which position says nothing about the order. */
const PILED = 0.45;

type Axis = 'x' | 'y';
interface Size { w: number; h: number }
interface Item { index: number; rect: Rect }
type Node = { item: Item } | { axis: Axis; parts: Node[]; weights: number[]; gaps: number[] };

const lenKey = (axis: Axis) => (axis === 'x' ? 'w' : 'h');
const start = (r: Rect, axis: Axis) => r[axis];
const end = (r: Rect, axis: Axis) => r[axis] + r[lenKey(axis)];

const bounds = (items: Item[], axis: Axis) => ({
  from: Math.min(...items.map((i) => start(i.rect, axis))),
  to: Math.max(...items.map((i) => end(i.rect, axis))),
});

interface Cuts { axis: Axis; order: Item[]; at: number[]; cost: number }

/** The places to cut across `axis`: every clean one, or else the least bad. */
function cutsAlong(items: Item[], axis: Axis, length: number): Cuts {
  const mid = (i: Item) => start(i.rect, axis) + i.rect[lenKey(axis)] / 2;
  const order = [...items].sort((a, b) => mid(a) - mid(b) || a.index - b.index);
  const costs = order.slice(1).map((_, i) =>
    (bounds(order.slice(0, i + 1), axis).to - bounds(order.slice(i + 1), axis).from) / length);
  const cost = Math.min(...costs);
  const clean = costs.flatMap((c, i) => (c <= CLEAN ? [i + 1] : []));
  return { axis, order, cost, at: clean.length > 0 ? clean : [costs.indexOf(cost) + 1] };
}

function split(items: Item[], area: Size, keepSpace: boolean): Node {
  if (items.length === 1) return { item: items[0]! };
  const [x, y] = [cutsAlong(items, 'x', area.w), cutsAlong(items, 'y', area.h)];
  let cuts = x.cost <= y.cost ? x : y;
  if (cuts.cost > PILED) {
    // A pile: share the area out evenly instead of reading meaning into it.
    cuts = area.w >= area.h ? x : y;
    cuts = { ...cuts, at: [Math.ceil(items.length / 2)] };
  }
  const { axis, order, at } = cuts;
  const groups = [0, ...at].map((from, i) => order.slice(from, at[i] ?? order.length));
  let weights = groups.map((g) => { const b = bounds(g, axis); return b.to - b.from; });
  if (cuts.cost > PILED) weights = groups.map((g) => g.length);
  const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
  if (weights.every((w) => Math.abs(w - mean) <= mean * SAME_SIZE)) weights = weights.map(() => 1);
  const gaps = groups.slice(1).map((g, i) => {
    const space = bounds(g, axis).from - bounds(groups[i]!, axis).to;
    return keepSpace && space > OPEN_SPACE ? space : GAP;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  const key = lenKey(axis);
  return {
    axis, weights, gaps,
    parts: groups.map((g, i) => split(g, { ...area, [key]: area[key] * weights[i]! / total }, keepSpace)),
  };
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function minSize(node: Node, axis: Axis): number {
  if ('item' in node) return MIN_SIZE_PX[lenKey(axis)];
  const sizes = node.parts.map((p) => minSize(p, axis));
  return node.axis === axis
    ? sum(sizes) + sum(node.gaps)
    : Math.max(...sizes);
}

/** Share `room` by weight, giving nobody less than its minimum. */
function share(room: number, weights: number[], mins: number[]): number[] {
  const fixed = new Set<number>();
  for (;;) {
    const left = room - [...fixed].reduce((a, i) => a + mins[i]!, 0);
    const open = weights.reduce((a, w, i) => (fixed.has(i) ? a : a + w), 0);
    const sizes = weights.map((w, i) => (fixed.has(i) ? mins[i]! : left * w / open));
    const short = sizes.findIndex((s, i) => !fixed.has(i) && s < mins[i]!);
    if (short === -1 || fixed.size === weights.length - 1) return sizes;
    fixed.add(short);
  }
}

function place(node: Node, area: Rect, out: Map<number, Rect>): void {
  if ('item' in node) { out.set(node.item.index, area); return; }
  const { axis, parts } = node;
  const key = lenKey(axis);
  const sizes = share(area[key] - sum(node.gaps), node.weights, parts.map((p) => minSize(p, axis)));
  let at = area[axis];
  parts.forEach((part, i) => {
    place(part, { ...area, [axis]: at, [key]: sizes[i]! }, out);
    at += sizes[i]! + (node.gaps[i] ?? 0);
  });
}

/** A visualizer with tiles sitting on it is a backdrop, not a neighbour. */
function isBackdrop(tile: TileInstance, tiles: TileInstance[]): boolean {
  return tile.type === 'viz' && tiles.some(({ rect: r, type }) => type !== 'viz'
    && rectsOverlap(tile.rect, { x: r.x + r.w / 2, y: r.y + r.h / 2, w: 1e-9, h: 1e-9 }));
}

/** The box around `items`, kept inside `limit`. */
function within(items: Item[], limit: Rect): Rect {
  const [x, y] = [bounds(items, 'x'), bounds(items, 'y')];
  const left = Math.max(limit.x, x.from);
  const top = Math.max(limit.y, y.from);
  return {
    x: left, y: top,
    w: Math.min(limit.x + limit.w, x.to) - left, h: Math.min(limit.y + limit.h, y.to) - top,
  };
}

/** Throws, like `arrangeTiles`, when the tiles cannot all fit. */
export function tidyTiles(tiles: TileInstance[], canvas: Size, topInsetPx: number = CHROME_TOP_PX): TileInstance[] {
  const items = tiles.flatMap((t, index): Item[] => {
    if (isBackdrop(t, tiles)) return [];
    const r = renderRectFrac(t.rect, canvas, topInsetPx);
    return [{ index, rect: { x: r.x * canvas.w, y: r.y * canvas.h, w: r.w * canvas.w, h: r.h * canvas.h } }];
  });
  if (items.length === 0) return tiles;
  const canvasArea = {
    x: GAP, y: topInsetPx + GAP,
    w: canvas.w - 2 * GAP, h: canvas.h - topInsetPx - CHROME_BOTTOM_PX - 2 * GAP,
  };
  // Tiles normally fill the canvas. Over a backdrop they only line up where
  // they are: filling it would cover the visualizer they were set around.
  const overBackdrop = items.length < tiles.length;
  const area = overBackdrop ? within(items, canvasArea) : canvasArea;
  const tree = split(items, area, overBackdrop);
  const placed = new Map<number, Rect>();
  if (minSize(tree, 'x') <= area.w && minSize(tree, 'y') <= area.h) {
    place(tree, area, placed);
    for (const [i, r] of placed) placed.set(i, { x: r.x / canvas.w, y: r.y / canvas.h, w: r.w / canvas.w, h: r.h / canvas.h });
  } else {
    // Too many tiles for the shape they are in; the plain grid packs tighter.
    const grid = arrangeTiles(items.map((i) => tiles[i.index]!), canvas, canvas.w >= canvas.h ? 'landscape' : 'portrait', topInsetPx);
    items.forEach((item, i) => placed.set(item.index, grid[i]!.rect));
  }
  return tiles.map((t, i) => (placed.has(i) ? { ...t, rect: placed.get(i)! } : t));
}

/** Where a new tile goes. If its usual size has no free space, a smaller one is
 *  tried, down to the minimum. `fits` is false when it had to land on others. */
export function placeNewTile(
  taken: Rect[], preferred: Rect, canvas: Size, topInsetPx: number = CHROME_TOP_PX,
): { rect: Rect; fits: boolean } {
  const free = (r: Rect) => !taken.some((t) => rectsOverlap(r, t));
  for (const scale of [1, 0.85, 0.7, 0.55, 0]) {
    const w = Math.max(preferred.w * scale, Math.min(preferred.w, MIN_SIZE_PX.w / canvas.w));
    const h = Math.max(preferred.h * scale, Math.min(preferred.h, MIN_SIZE_PX.h / canvas.h));
    const rect = findEmptyRect(taken, { ...preferred, w, h }, canvas, topInsetPx);
    if (free(rect)) return { rect, fits: true };
  }
  // Step away from anything already dropped in this exact spot.
  let rect = preferred;
  for (let n = 0; n < 8 && taken.some((t) => Math.abs(t.x - rect.x) < 1e-6 && Math.abs(t.y - rect.y) < 1e-6); n++) {
    rect = moveRectFrac({ ...rect, x: rect.x + 2 * SNAP_FRAC, y: rect.y + 2 * SNAP_FRAC }, canvas, topInsetPx);
  }
  return { rect, fits: false };
}
