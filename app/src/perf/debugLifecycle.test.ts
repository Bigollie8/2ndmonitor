import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import * as debug from './debug';
test('perf toggle stops collection and preserves attribution of already mounted surfaces', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let callback!: ResizeObserverCallback;
  class RO { constructor(cb: ResizeObserverCallback) { callback = cb; } }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    ResizeObserver: RO, addEventListener() {}, removeEventListener() {},
  } });
  function Probe() { debug.useRegisterSurface('test-surface'); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); });
  try {
    await act(async () => debug.enable());
    assert.deepEqual(debug.getSnapshot().surfaces, ['test-surface']);
    new window.ResizeObserver(() => {});
    callback([{} as ResizeObserverEntry], {} as ResizeObserver);
    assert.equal(debug.getSnapshot().roFiresLast5s, 1);
    debug.recordAppResources(7.5, 256);
    t.mock.timers.tick(2000);
    assert.equal(debug.getSessionLog()?.size, 1);
    assert.equal(debug.getSessionLog()?.last()?.cpu, 7.5);
    assert.equal(debug.getSessionLog()?.last()?.ramMb, 256);
    await act(async () => debug.disable());
    callback([{} as ResizeObserverEntry], {} as ResizeObserver);
    t.mock.timers.tick(2000);
    assert.equal(debug.getSnapshot().roFiresLast5s, 0);
    assert.equal(debug.getSessionLog(), null);
    await act(async () => debug.enable());
    assert.deepEqual(debug.getSnapshot().surfaces, ['test-surface']);
  } finally {
    await act(async () => debug.disable());
    await act(async () => tree.unmount());
    Reflect.deleteProperty(globalThis, 'window');
  }
});

/** Perf debug on, with a clock and an interval timer the test moves. */
function withClock(t: import('node:test').TestContext, body: (at: (ms: number) => void) => void) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  debug.enable();
  try { body((ms) => { const by = ms - now; now = ms; t.mock.timers.tick(by); }); } finally { debug.disable(); }
}
const newest = () => debug.getSnapshot().newest;
const picture = (key: object, name: string, seq: number) => {
  debug.recordVizTick(key, name, performance.now());
  debug.recordVizSent(key, name, seq, 10, 20);
  debug.recordVizCost(key, name, { seq, ms: 1, ran: 1, threw: 0 });
};

test('12. perf debug off: no call records anything', () => {
  const key = {};
  picture(key, 'a', 1);
  debug.dropVizCost(key, 'a');
  debug.clearSessionLog();
  const s = debug.collectSessionSample();
  assert.deepEqual([s.viz, s.vizRows, newest(), debug.getSessionLog()], [[], 0, null, null]);
});

test('12. nothing recorded before perf debug was switched off is there when it is on again', t => {
  const [a, b] = [{}, {}];
  withClock(t, () => { picture(a, 'a', 1); picture(b, 'b', 1); debug.dropVizCost(b, 'b'); });
  debug.enable();
  try { assert.equal(debug.collectSessionSample().vizRows, 0); } finally { debug.disable(); }
});

test('9, 10. first row, last row, a new bundle in the same surface, and Clear', t => withClock(t, (at) => {
  const [stays, goes] = [{}, {}];
  // By hand, before the timer's own 2 s are up.
  const tick = (ms: number) => { at(ms); debug.getSessionLog()!.tick(); };
  at(1500); picture(stays, 'stays', 1); picture(goes, 'goes', 1);
  at(2200); picture(goes, 'goes', 2); debug.dropVizCost(goes, 'goes');
  assert.equal(newest(), null, 'no row before the first sample');
  tick(2800);
  const rows = newest()!.viz!;
  assert.deepEqual(rows.map((r) => [r.id, r.name, r.elapsedMs, r.answered, r.removed]), [[1, 'stays', 1300, 1, false], [2, 'goes', 700, 2, true]]);
  assert.equal(rows, debug.getSessionLog()!.last()!.viz, 'the HUD has the log\'s own rows');
  assert.deepEqual([rows[0]!.width, rows[0]!.height], [10, 20]);
  at(2850); picture(stays, 'other', 2);
  tick(2950);
  assert.deepEqual(newest()!.viz!.map((r) => [r.name, r.elapsedMs, r.removed]), [['stays', 50, true], ['other', 100, false]], 'and the removed one is not there twice');
  at(2960); picture(stays, 'other', 3);
  at(2990); debug.clearSessionLog();
  assert.equal(newest(), null, 'cleared');
  assert.equal(debug.getSessionLog()!.size, 0);
  tick(3990);
  assert.deepEqual(newest()!.viz!.map((r) => [r.name, r.elapsedMs, r.sent]), [['other', 1000, 0]], 'nothing from before Clear');
}));

test('9. after Clear the next sample comes a full interval later', t => withClock(t, (at) => {
  picture({}, 'a', 1);
  at(2500); debug.clearSessionLog();
  at(4400);
  assert.equal(debug.getSessionLog()!.size, 0);
  at(4500);
  assert.equal(debug.getSessionLog()!.size, 1);
}));

test('8. a crowded sample keeps sixteen rows and counts the rest', t => withClock(t, () => {
  for (let i = 0; i < 20; i++) debug.recordVizTick({}, `idle ${i}`, 1000);
  const asked = {};
  debug.recordVizSent(asked, 'asked', 1, 1, 1);
  debug.getSessionLog()!.tick();
  const s = newest()!;
  assert.deepEqual([s.vizSchema, s.vizRows, s.viz!.length, s.vizCut, s.vizCutSent], [3, 21, 16, 5, 0]);
  assert.ok(s.viz!.some((r) => r.name === 'asked' && r.waitingAtEnd === 1));
}));

const rowsOf = (s: import('./perfLog').PerfSample) => s.viz!.map((r) => [r.id, r.name, r.elapsedMs, r.answered, r.removed]);

test('7. a bundle switch with a tick before the old bundle\'s cleanup: one row ends, one begins', t => withClock(t, (at) => {
  const key = {};
  picture(key, 'A', 1);
  at(1500); debug.recordVizTick(key, 'B', 1500); // rendered as B, its effects not run yet
  at(1502); debug.dropVizCost(key, 'A');
  at(1510); picture(key, 'B', 2);
  at(2500);
  assert.deepEqual(rowsOf(debug.collectSessionSample()), [[1, 'A', 500, 1, true], [1, 'B', 1000, 1, false]]);
  at(2600); debug.dropVizCost(key, 'B');
  assert.deepEqual(rowsOf(debug.collectSessionSample()), [[1, 'B', 100, 0, true]], 'its own cleanup still ends it');
  assert.equal(debug.collectSessionSample().vizRows, 0);
}));

test('7. a bundle switch with the cleanup first', t => withClock(t, (at) => {
  const key = {};
  picture(key, 'A', 1);
  at(1500); debug.dropVizCost(key, 'A');
  at(1510); picture(key, 'B', 2);
  at(2500);
  assert.deepEqual(rowsOf(debug.collectSessionSample()), [[1, 'A', 500, 1, true], [1, 'B', 990, 1, false]]);
}));

test('3. a surface keeps its number, two of the same name have two, and none is used again', t => withClock(t, (at) => {
  const [one, two, late] = [{}, {}, {}];
  picture(one, 'same', 1); picture(two, 'same', 1); picture(two, 'same', 2);
  const ids = () => debug.collectSessionSample().viz!.map((r) => [r.id, r.answered]);
  at(1500); assert.deepEqual(ids(), [[1, 1], [2, 2]]);
  debug.dropVizCost(one, 'same');
  picture(late, 'same', 1);
  at(1600); assert.deepEqual(ids(), [[1, 0], [2, 0], [3, 1]]);
  debug.clearSessionLog();
  picture(one, 'same', 2); // back again
  at(1700); assert.deepEqual(ids(), [[1, 1], [2, 0], [3, 0]]);
}));

test('4. a tick is measured from its frame\'s time, and one without a usable time is only counted', t => withClock(t, (at) => {
  const key = {};
  for (const [now, frame] of [[1003, 1000], [1012, 1010], [1029, 1020]] as const) { at(now); debug.recordVizTick(key, 'a', frame); }
  const [r] = debug.collectSessionSample().viz!;
  assert.deepEqual([r!.ticks, r!.tickGap, r!.tickLate], [3, { min: 10, p50: 10, p95: 10, max: 10 }, { p50: 3, p95: 9, max: 9 }]);
  for (const bad of [null, undefined, NaN, { value: 5 }]) debug.recordVizTick(key, 'a', bad);
  const [next] = debug.collectSessionSample().viz!;
  assert.deepEqual([next!.ticks, next!.tickGap, next!.tickLate], [4, null, null]);
}));
