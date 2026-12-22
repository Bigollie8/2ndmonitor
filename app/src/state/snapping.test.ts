import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gridSnap, neighboursOf, snapMove, snapResize, type Neighbour, type SnapContext, type SnapHold } from './snapping';
import { CHROME_BOTTOM_PX, CHROME_TOP_PX, SNAP_FRAC } from './layout';
import { starterTiles } from './starterProfiles';

const canvas = { w: 1920, h: 1080 };
const px = (x: number, y: number, w: number, h: number) =>
  ({ x: x / canvas.w, y: y / canvas.h, w: w / canvas.w, h: h / canvas.h });
const ctx = (...tiles: (ReturnType<typeof px> | Neighbour)[]): SnapContext => ({
  canvas, topInsetPx: CHROME_TOP_PX,
  others: tiles.map((t) => ('rect' in t ? t : { rect: t, backdrop: false })),
});
const NONE: SnapHold = { x: null, y: null };
const near = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 0.01, `${what} ${a} != ${b}`);
const X = (r: { x: number }) => r.x * canvas.w;
const Y = (r: { y: number }) => r.y * canvas.h;

test('a tile dragged near a neighbour lines up with its edge, at a gap from it', () => {
  // Neighbour ends at x=713; its top is y=303. Both are off the snap grid.
  const s = snapMove(px(730, 309, 400, 250), ctx(px(313, 303, 400, 300)), NONE);
  near(X(s.rect), 727, 'x sits 14 px to the right');
  near(Y(s.rect), 303, 'tops line up');
  near(s.rect.w * canvas.w, 400, 'width is untouched');
  assert.ok(s.guides.some((g) => g.kind === 'gap' && g.axis === 'x' && Math.round(g.to - g.from) === 14));
  assert.ok(s.guides.some((g) => g.kind === 'line' && g.axis === 'y' && Math.round(g.at) === 303));
});

test('the gap already used on this dashboard is offered, not just the standard one', () => {
  // Two tiles 22 px apart; drop a third after them.
  const s = snapMove(px(1047, 300, 300, 300), ctx(px(100, 300, 450, 300), px(572, 300, 450, 300)), NONE);
  near(X(s.rect), 572 + 450 + 22);
  // Both equal gaps are pointed out.
  assert.equal(s.guides.filter((g) => g.kind === 'gap').length, 2);
});

test('a tile can be centred between two neighbours', () => {
  const s = snapMove(px(746, 300, 500, 300), ctx(px(140, 300, 500, 300), px(1340, 300, 500, 300)), NONE);
  near(X(s.rect), 740);
  assert.deepEqual(s.guides.filter((g) => g.kind === 'gap').map((g) => Math.round(g.to - g.from)), [100, 100]);
});

test('away from everything it falls back to the grid', () => {
  const s = snapMove(px(1003, 611, 300, 200), ctx(px(100, 100, 200, 140)), NONE);
  near(s.rect.x / SNAP_FRAC, Math.round(s.rect.x / SNAP_FRAC));
  near(s.rect.y / SNAP_FRAC, Math.round(s.rect.y / SNAP_FRAC));
  assert.deepEqual(s.guides, []);
});

test('a held alignment lets go later than it catches', () => {
  const c = ctx(px(313, 303, 400, 300));
  const away = (d: number) => px(1100, 303 + d, 400, 300);
  const caught = snapMove(away(7), c, NONE);
  near(Y(caught.rect), 303);
  near(Y(snapMove(away(11), c, caught.hold).rect), 303, 'still held at 11 px');
  assert.notEqual(Math.round(Y(snapMove(away(11), c, NONE).rect)), 303, 'would not be caught at 11 px');
  assert.notEqual(Math.round(Y(snapMove(away(13), c, caught.hold).rect)), 303, 'released at 13 px');
});

test('a backdrop offers its edges but no gap', () => {
  const viz = px(313, 303, 400, 300);
  const s = snapMove(px(728, 700, 300, 200), ctx({ rect: viz, backdrop: true }), NONE);
  assert.ok(!s.guides.some((g) => g.kind === 'gap'));
  near(X(snapMove(px(716, 700, 300, 200), ctx({ rect: viz, backdrop: true }), NONE).rect), 713);
});

test('a visualizer beside a tile keeps a gap, one under other tiles does not', () => {
  const dragged = (kind: 'work' | 'chill') => {
    const tiles = starterTiles(kind, 'landscape');
    const viz = tiles.find((t) => t.type === 'viz')!;
    const moving = tiles.find((t) => t.type === 'clock')!;
    return { viz, others: neighboursOf(moving.instanceId, tiles, canvas, CHROME_TOP_PX) };
  };
  const work = dragged('work');
  const vizLeft = work.viz.rect.x * canvas.w;
  const vizTop = work.viz.rect.y * canvas.h;
  // Only the visualizer as a neighbour, so nothing else can explain the catch.
  const beside = (others: Neighbour[]) => {
    const viz = others.filter((o) => o.rect.w * o.rect.h === Math.max(...others.map((b) => b.rect.w * b.rect.h)));
    return snapMove(px(vizLeft - 300 - 18, vizTop + 100, 300, 200), ctx(...viz), NONE);
  };
  assert.deepEqual(work.others.map((o) => o.backdrop), work.others.map(() => false));
  const s = beside(work.others);
  near(X(s.rect), vizLeft - 300 - 14);
  assert.equal(s.hold.x?.kind, 'gap');

  const chill = dragged('chill');
  assert.equal(chill.others.filter((o) => o.backdrop).length, 1);
});

test('the dragged tile does not turn the visualizer under it into a backdrop', () => {
  const tiles = [
    { instanceId: 'v', type: 'viz' as const, rect: px(100, 100, 900, 600) },
    { instanceId: 'c', type: 'clock' as const, rect: px(300, 300, 300, 200) },
  ];
  assert.equal(neighboursOf('c', tiles, canvas, CHROME_TOP_PX)[0]!.backdrop, false);
  // Over the visualizer there is no gap to its neighbour to be centred in.
  const s = snapMove(px(870, 311, 300, 200), ctx(px(100, 100, 900, 600), px(1050, 100, 400, 600)), NONE);
  assert.ok(!(s.hold.x?.kind === 'gap' && s.hold.x.part === 'middle'));
});

test('tiles never leave the canvas for an alignment', () => {
  const s = snapMove(px(1700, 900, 400, 300), ctx(), NONE);
  near(X(s.rect), 1520);
  near(Y(s.rect), 1080 - CHROME_BOTTOM_PX - 300);
});

test('resizing moves only the held edge, and can match a neighbour width', () => {
  const orig = px(1003, 611, 300, 200);
  const other = px(100, 100, 437, 200);
  const s = snapResize(orig, 'e', 134 / canvas.w, 0.3, ctx(other), NONE);
  near(X(s.rect), 1003);
  near(s.rect.w * canvas.w, 437, 'same width as the other tile');
  near(s.rect.h * canvas.h, 200);
  const bottom = snapResize(px(700, 100, 300, 160), 's', 0, 44 / canvas.h, ctx(other), NONE);
  near((bottom.rect.y + bottom.rect.h) * canvas.h, 300, 'bottoms line up');
});

test('the drawn grid is the grid tiles land on', () => {
  const g = gridSnap(canvas);
  near(g.x, SNAP_FRAC * 1920);
  near(g.y, SNAP_FRAC * 1080);
});
