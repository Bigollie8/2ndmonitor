import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTileMotion, withLeaving } from './tileMotion';

const canvas = { w: 1000, h: 500 };
const rects = (o: Record<string, [number, number, number, number]>) =>
  new Map(Object.entries(o).map(([id, [x, y, w, h]]) => [id, { x, y, w, h }]));

test('a moved and resized tile starts from where it was, in pixels and ratios', () => {
  const plan = planTileMotion(rects({ a: [0, 0, 0.2, 0.2] }), rects({ a: [0.5, 0.2, 0.4, 0.1] }), canvas);
  assert.deepEqual(plan.moves, [{ id: 'a', dx: -500, dy: -100, sx: 0.5, sy: 2, delay: 0 }]);
  assert.deepEqual(plan.entering, []);
});

test('a tile that did not visibly move is left alone', () => {
  const plan = planTileMotion(rects({ a: [0, 0, 0.2, 0.2] }), rects({ a: [0.0004, 0, 0.2, 0.2] }), canvas);
  assert.deepEqual(plan.moves, []);
});

test('the tile under the pointer is already where it belongs', () => {
  const plan = planTileMotion(rects({ a: [0, 0, 0.2, 0.2], b: [0.5, 0, 0.2, 0.2] }),
    rects({ a: [0.1, 0, 0.2, 0.2], b: [0.6, 0, 0.2, 0.2] }), canvas, 'a');
  assert.deepEqual(plan.moves.map((m) => m.id), ['b']);
});

test('many tiles set off top to bottom, and the last within 120 ms', () => {
  const before: Record<string, [number, number, number, number]> = {};
  const after: Record<string, [number, number, number, number]> = {};
  for (let i = 0; i < 20; i++) { before[`t${i}`] = [0, 0, 0.1, 0.05]; after[`t${i}`] = [0.5, (19 - i) * 0.05, 0.1, 0.05]; }
  const { moves } = planTileMotion(rects(before), rects(after), canvas);
  assert.equal(moves[0]!.id, 't19');
  assert.equal(moves[0]!.delay, 0);
  assert.ok(Math.max(...moves.map((m) => m.delay)) <= 120);
});

test('a tile that was not there before is entering', () => {
  const plan = planTileMotion(rects({}), rects({ a: [0, 0, 0.2, 0.2] }), canvas);
  assert.deepEqual(plan.entering, [{ id: 'a', delay: 0 }]);
});

test('a leaving tile keeps its place in the list, so nothing else is re-inserted', () => {
  const t = (instanceId: string) => ({ instanceId });
  assert.deepEqual(withLeaving([t('a'), t('c')], [{ tile: t('b'), index: 1 }]).map((x) => x.instanceId), ['a', 'b', 'c']);
  assert.deepEqual(withLeaving([], [{ tile: t('b'), index: 3 }]).map((x) => x.instanceId), ['b']);
  // Put back by Undo before it finished leaving.
  assert.deepEqual(withLeaving([t('b')], [{ tile: t('b'), index: 0 }]).map((x) => x.instanceId), ['b']);
});
