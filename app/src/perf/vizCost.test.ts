import test from 'node:test';
import assert from 'node:assert/strict';
import { addDrawn, createVizCost, recentCost, takeCost } from './vizCost';
import * as debug from './debug';

test('viz cost: rate and handler time over whole seconds', () => {
  const c = createVizCost('a', 0);
  for (let i = 0; i < 90; i++) addDrawn(c, { ms: i % 2 ? 1 : 3 }, 1920, 1080, i * (1000 / 30));
  const r = recentCost(c, 3000);
  assert.equal(r.fps, 30);
  assert.equal(r.ms, 2);
  assert.equal(r.maxMs, 3);
  assert.deepEqual([r.width, r.height], [1920, 1080]);
  assert.equal(r.gpuMs, null);
  assert.equal(recentCost(c, 3500).fps, 30, 'the second still running does not drag it down');
  const later = recentCost(c, 60_000);
  assert.equal(later.fps, 0, 'a held picture costs nothing');
  assert.equal(later.ms, null);
});

test('viz cost: the session log takes each stretch once', () => {
  const c = createVizCost('a', 0);
  for (let i = 0; i < 60; i++) addDrawn(c, { ms: 2, gpuMs: 4, level: 1, scale: 0.85 }, 100, 50, i * 33);
  assert.deepEqual(takeCost(c, 2000), {
    name: 'a', fps: 30, ms: 2, maxMs: 2, gpuMs: 4, level: 1, scale: 0.85, width: 100, height: 50,
  });
  const next = takeCost(c, 2000);
  assert.equal(next.fps, 0);
  assert.equal(next.ms, null);
});

test('viz cost: whatever a bundle sends, the figures stay sane and small', () => {
  const c = createVizCost('a', 0);
  const junk = [null, undefined, 7, 'x', {}, { ms: NaN }, { ms: -5 }, { ms: '9' }, { ms: { valueOf: () => 9 } },
    { ms: Infinity, gpuMs: -1, level: 1e9, scale: 1e9 }];
  for (const m of junk) addDrawn(c, m, 1, 1, 10);
  const r = takeCost(c, 1000);
  assert.equal(r.fps, junk.length);
  assert.equal(r.ms, 0);
  assert.deepEqual([r.gpuMs, r.level, r.scale], [0, 99, 8]);
  addDrawn(c, { ms: 1e12, gpuMs: 1e12 }, 1, 1, 10);
  assert.equal(takeCost(c, 1000).maxMs, 10_000);
  for (let i = 0; i < 50_000; i++) addDrawn(c, { ms: 0 }, 1, 1, i);
  assert.equal(c.seconds.length, 6, 'a flood of answers takes no more memory');
});

test('debug: visualizer costs are kept only while perf debug is on', () => {
  const key = {};
  debug.recordVizCost(key, 'a', { ms: 1 }, 10, 10);
  debug.enable();
  try {
    assert.deepEqual(debug.getSnapshot().vizCosts, []);
    debug.recordVizCost(key, 'a', { ms: 1 }, 10, 10);
    debug.recordVizCost({}, 'a', { ms: 1 }, 20, 20);
    assert.equal(debug.getSnapshot().vizCosts.length, 2, 'same bundle, two surfaces');
    assert.equal(debug.collectSessionSample().viz?.length, 2);
    debug.recordVizCost(key, 'b', { ms: 1 }, 10, 10);
    assert.deepEqual(debug.getSnapshot().vizCosts.map((c) => c.name).sort(), ['a', 'b'], 'a switch starts afresh');
    debug.dropVizCost(key);
    assert.equal(debug.getSnapshot().vizCosts.length, 1);
  } finally {
    debug.disable();
  }
  assert.deepEqual(debug.getSnapshot().vizCosts, []);
});
