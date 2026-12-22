import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeNewTile, tidyTiles } from './tidy';
import { CHROME_BOTTOM_PX, CHROME_TOP_PX, MIN_SIZE_PX, rectsOverlap, type Rect, type TileInstance, type TileType } from './layout';
import { STARTER_TILE_SETS, starterTiles, type StarterKind } from './starterProfiles';

const HD = { w: 1920, h: 1080 };
const tile = (id: string, x: number, y: number, w: number, h: number, type: TileType = 'clock', c = HD): TileInstance =>
  ({ instanceId: id, type, rect: { x: x / c.w, y: y / c.h, w: w / c.w, h: h / c.h } });
const px = (t: TileInstance, c = HD) => ({ x: t.rect.x * c.w, y: t.rect.y * c.h, w: t.rect.w * c.w, h: t.rect.h * c.h });
const by = (tiles: TileInstance[], id: string) => px(tiles.find((t) => t.instanceId === id)!);
const near = (a: number, b: number, slack = 0.01) => assert.ok(Math.abs(a - b) <= slack, `${a} != ${b}`);

function assertSound(tiles: TileInstance[], c: { w: number; h: number }, top = CHROME_TOP_PX) {
  tiles.forEach((t, i) => {
    const r = px(t, c);
    assert.ok(r.x >= 0 && r.x + r.w <= c.w + 0.01, 'inside sideways');
    assert.ok(r.y >= top - 0.01 && r.y + r.h <= c.h - CHROME_BOTTOM_PX + 0.01, 'inside the bars');
    assert.ok(r.w >= MIN_SIZE_PX.w - 0.01 && r.h >= MIN_SIZE_PX.h - 0.01, 'not below the minimum');
    for (const o of tiles.slice(i + 1)) assert.equal(rectsOverlap(t.rect, o.rect), false, `${t.type} over ${o.type}`);
  });
}

test('tidying a starter dashboard keeps its shape: nothing swaps places or loses its size', () => {
  for (const kind of Object.keys(STARTER_TILE_SETS) as StarterKind[]) {
    for (const [orientation, c] of [['landscape', HD], ['portrait', { w: 1080, h: 1920 }]] as const) {
      const before = starterTiles(kind, orientation);
      const after = tidyTiles(before, c);
      assertSound(kind === 'chill' ? after.filter((t) => t.type !== 'viz') : after, c);
      assert.deepEqual(after.map((t) => t.instanceId), before.map((t) => t.instanceId));
      for (const [i, t] of after.entries()) {
        const [a, b] = [px(before[i]!, c), px(t, c)];
        near(a.x + a.w / 2, b.x + b.w / 2, 60);
        near(a.y + a.h / 2, b.y + b.h / 2, 60);
        assert.ok(b.w / a.w > 0.85 && b.w / a.w < 1.2, `${kind} ${t.type} width ${a.w} -> ${b.w}`);
      }
      assert.deepEqual(tidyTiles(after, c).map((t) => Object.values(px(t, c)).map(Math.round)),
        after.map((t) => Object.values(px(t, c)).map(Math.round)), 'tidying twice changes nothing');
    }
  }
});

test('a roughly placed dashboard becomes even columns around its big tile', () => {
  const after = tidyTiles([
    tile('hero', 40, 80, 1180, 900), tile('a', 1260, 95, 600, 300), tile('b', 1291, 430, 540, 280), tile('c', 1250, 744, 610, 250),
  ], HD);
  assertSound(after, HD);
  const [hero, a, b, c] = ['hero', 'a', 'b', 'c'].map((id) => by(after, id)) as [Rect, Rect, Rect, Rect];
  assert.ok(hero.w > 1.7 * a.w, 'the big tile stays big');
  near(a.x, b.x); near(b.x, c.x); near(a.w, b.w); near(b.w, c.w);
  near(b.y - (a.y + a.h), c.y - (b.y + b.h));
  near(a.y, hero.y); near(c.y + c.h, hero.y + hero.h);
});

test('overlapping tiles are pulled apart', () => {
  assertSound(tidyTiles([
    tile('a', 100, 100, 600, 400), tile('b', 500, 300, 600, 400), tile('c', 500, 300, 600, 400), tile('d', 1300, 100, 400, 800),
  ], HD), HD);
  assertSound(tidyTiles(Array.from({ length: 9 }, (_, i) => tile(`t${i}`, 700, 400, 500, 300)), HD), HD);
});

test('a visualizer behind other tiles stays behind them', () => {
  const viz = tile('viz', 0, 56, 1920, 992, 'viz');
  const after = tidyTiles([viz, tile('a', 60, 100, 500, 400), tile('b', 700, 120, 500, 380)], HD);
  assert.deepEqual(by(after, 'viz'), px(viz));
  assertSound(after.filter((t) => t.type !== 'viz'), HD);
  // They line up where they are instead of spreading out over it.
  near(by(after, 'a').w, 500, 15);
  near(by(after, 'b').x + by(after, 'b').w, 1200);
  near(by(after, 'a').y, by(after, 'b').y);
});

test('the band of a hidden top bar is used, and too many tiles is an error', () => {
  const [t] = tidyTiles([tile('a', 100, 100, 600, 400)], HD, 0);
  assert.ok(px(t!).y < CHROME_TOP_PX);
  assert.throws(() => tidyTiles([tile('a', 0, 0, 600, 400)], { w: 150, h: 150 }), /Not enough room/);
});

const full = (gap: Rect): Rect[] => [
  { x: 0, y: 0, w: 1, h: gap.y }, { x: 0, y: gap.y + gap.h, w: 1, h: 1 - gap.y - gap.h },
  { x: 0, y: gap.y, w: gap.x, h: gap.h }, { x: gap.x + gap.w, y: gap.y, w: 1 - gap.x - gap.w, h: gap.h },
];

test('a new tile shrinks to use the space that is there', () => {
  const hole = { x: 0.5, y: 0.5, w: 0.25, h: 0.25 };
  const placed = placeNewTile(full(hole), { x: 0.1, y: 0.1, w: 0.3, h: 0.3 }, HD);
  assert.equal(placed.fits, true);
  assert.ok(placed.rect.w < 0.25 && placed.rect.w >= 0.2, 'as large as fits');
  for (const o of full(hole)) assert.equal(rectsOverlap(placed.rect, o), false);
});

test('with no space at all, two new tiles do not land exactly on each other', () => {
  const taken: Rect[] = [{ x: 0, y: 0, w: 1, h: 1 }];
  const want = { x: 0.4, y: 0.5, w: 0.3, h: 0.2 };
  const first = placeNewTile(taken, want, HD);
  const second = placeNewTile([...taken, first.rect], want, HD);
  assert.equal(first.fits, false);
  assert.deepEqual(first.rect, want);
  assert.ok(Math.abs(second.rect.x - first.rect.x) > 0.01 && Math.abs(second.rect.y - first.rect.y) > 0.01);
});
