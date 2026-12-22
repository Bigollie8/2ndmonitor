import test from 'node:test';
import assert from 'node:assert/strict';
import { addDrawn, createVizCost, recentCost, takeCost } from './vizCost';
import * as debug from './debug';

test('viz cost: rate and handler time over whole seconds', () => {
  const c = createVizCost('a', 0);
  for (let i = 0; i < 90; i++) addDrawn(c, { ms: i % 2 ? 1 : 3, level: 1, scale: 0.85 }, 1920, 1080, i * (1000 / 30));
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
  assert.deepEqual([r.level, r.scale], [1, 0.85]);
  assert.deepEqual([later.gpuMs, later.level, later.scale], [null, null, null], 'nor does it repeat old figures');
});

test('viz cost: the session log takes each stretch once', () => {
  const c = createVizCost('a', 0);
  for (let i = 0; i < 60; i++) addDrawn(c, { ms: 2, gpuMs: 4, level: 1, scale: 0.85 }, 100, 50, i * 33);
  assert.deepEqual(takeCost(c, 2000, 2000), {
    name: 'a', fps: 30, partial: false, ms: 2, maxMs: 2, gpuMs: 4, level: 1, scale: 0.85, width: 100, height: 50,
  });
  const next = takeCost(c, 2000, 4000);
  assert.deepEqual([next.fps, next.partial], [0, false], 'drew nothing');
  assert.equal(next.ms, null);
  assert.deepEqual([next.gpuMs, next.level, next.scale], [null, null, null], 'a held picture has no current figures');
  addDrawn(c, { ms: 1, gpuMs: 6, level: 2, scale: 0.7 }, 100, 50, 4100);
  const again = takeCost(c, 2000, 6000);
  assert.deepEqual([again.gpuMs, again.level, again.scale], [6, 2, 0.7], 'they return with the next picture');
});

/** Draw at `fps` from `from` until `to`. */
function drawAt(c: ReturnType<typeof createVizCost>, fps: number, from: number, to: number) {
  for (let i = 0; from + i * (1000 / fps) < to - 1e-6; i++) {
    addDrawn(c, { ms: 1, gpuMs: 4, level: 1, scale: 0.85 }, 1, 1, from + i * (1000 / fps));
  }
}

test('viz cost: a steady rate is a rate, however low', () => {
  for (const fps of [60, 30, 12, 3]) for (const phase of [0, 0.5, 0.95]) {
    const c = createVizCost('a', 0);
    drawAt(c, fps, (phase * 1000) / fps, 10_000);
    takeCost(c, 2000, 10_000);
    drawAt(c, fps, 10_000 + (phase * 1000) / fps, 12_000);
    const r = takeCost(c, 2000, 12_000);
    assert.equal(r.partial, false, `${fps} fps, phase ${phase}`);
    assert.ok(Math.abs(r.fps! - fps) <= 0.5, `${fps} fps read as ${r.fps}`);
  }
});

test('viz cost: a surface that did not draw the whole interval has no rate', () => {
  const cases: [string, [number, number, number][]][] = [
    ['resumed 0.4 s before the tick', [[60, 11_600, 12_000]]],
    ['stopped 0.5 s in', [[60, 10_000, 10_500]]],
    ['held for a second in the middle', [[60, 10_000, 10_500], [60, 11_500, 12_000]]],
    ['held, with two redraws for a resize', [[60, 11_000, 11_030]]],
    ['held, with redraws at both ends', [[60, 10_010, 10_020], [60, 11_980, 11_990]]],
    ['idling at 12 fps, then stopped', [[12, 10_000, 11_400]]],
  ];
  for (const [why, runs] of cases) {
    const c = createVizCost('a', 0);
    drawAt(c, 60, 9000, 10_000);
    takeCost(c, 2000, 10_000);
    for (const [fps, from, to] of runs) drawAt(c, fps, from, to);
    const r = takeCost(c, 2000, 12_000);
    assert.deepEqual([r.fps, r.partial], [null, true], why);
    assert.deepEqual([r.ms, r.maxMs, r.gpuMs, r.level, r.scale], [1, 1, 4, 1, 0.85], `${why}: per-frame figures stand`);
    drawAt(c, 60, 12_000, 14_000);
    const next = takeCost(c, 2000, 14_000);
    assert.deepEqual([next.fps, next.partial], [60, false], `${why}: the next full interval is measured`);
  }
});

test('viz cost: a new surface follows the same rule', () => {
  for (const [born, partial] of [[8000, false], [8200, false], [8300, true], [9000, true], [9800, true]] as const) {
    const c = createVizCost('a', born);
    drawAt(c, 60, born, 10_000);
    const r = takeCost(c, 2000, 10_000);
    assert.equal(r.partial, partial, `born ${born - 8000} ms in`);
    assert.equal(r.fps === null, partial);
  }
});

test('viz cost: the HUD does not average a pause into a rate either', () => {
  const c = createVizCost('a', 0);
  drawAt(c, 60, 0, 10_000);
  assert.deepEqual([recentCost(c, 10_100).fps, recentCost(c, 10_100).partial], [60, false]);
  drawAt(c, 60, 13_000, 15_000);
  assert.deepEqual([recentCost(c, 15_100).fps, recentCost(c, 15_100).partial], [null, true], 'resumed');
  drawAt(c, 60, 15_000, 20_000);
  assert.equal(recentCost(c, 20_100).fps, 60, 'five full seconds later');
  assert.equal(recentCost(c, 22_100).partial, true, 'stopped');
  const fresh = createVizCost('b', 20_200);
  drawAt(fresh, 60, 20_200, 22_000);
  assert.ok(Math.abs(recentCost(fresh, 22_000).fps! - 60) < 0.5, 'a new one is rated over its own time');
});

test('viz cost: whatever a bundle sends, the figures stay sane and small', () => {
  const c = createVizCost('a', 0);
  const junk = [null, undefined, 7, 'x', {}, { ms: NaN }, { ms: -5 }, { ms: '9' }, { ms: { valueOf: () => 9 } },
    { ms: Infinity, gpuMs: -1, level: 1e9, scale: 1e9 }];
  junk.forEach((m, i) => addDrawn(c, m, 1, 1, i * 100));
  const r = takeCost(c, 1000, 1000);
  assert.equal(r.fps, junk.length);
  assert.equal(r.ms, 0);
  assert.deepEqual([r.gpuMs, r.level, r.scale], [0, 99, 8]);
  addDrawn(c, { ms: 1e12, gpuMs: 1e12 }, 1, 1, 10);
  assert.equal(takeCost(c, 1000, 2000).maxMs, 10_000);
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
