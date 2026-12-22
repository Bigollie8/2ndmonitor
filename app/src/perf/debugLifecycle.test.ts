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
  debug.recordVizTick(key, name);
  debug.recordVizSent(key, name, seq, 10, 20);
  debug.recordVizCost(key, name, { seq, ms: 1, ran: 1, threw: 0 });
};

test('12. perf debug off: no call records anything', () => {
  const key = {};
  picture(key, 'a', 1);
  debug.dropVizCost(key);
  debug.clearSessionLog();
  const s = debug.collectSessionSample();
  assert.deepEqual([s.viz, s.vizRows, newest(), debug.getSessionLog()], [[], 0, null, null]);
});

test('12. nothing recorded before perf debug was switched off is there when it is on again', t => {
  const [a, b] = [{}, {}];
  withClock(t, () => { picture(a, 'a', 1); picture(b, 'b', 1); debug.dropVizCost(b); });
  debug.enable();
  try { assert.equal(debug.collectSessionSample().vizRows, 0); } finally { debug.disable(); }
});

test('9, 10. first row, last row, a new bundle in the same surface, and Clear', t => withClock(t, (at) => {
  const [stays, goes] = [{}, {}];
  // By hand, before the timer's own 2 s are up.
  const tick = (ms: number) => { at(ms); debug.getSessionLog()!.tick(); };
  at(1500); picture(stays, 'stays', 1); picture(goes, 'goes', 1);
  at(2200); picture(goes, 'goes', 2); debug.dropVizCost(goes);
  assert.equal(newest(), null, 'no row before the first sample');
  tick(2800);
  const rows = newest()!.viz!;
  assert.deepEqual(rows.map((r) => [r.name, r.elapsedMs, r.answered, r.removed]), [['goes', 700, 2, true], ['stays', 1300, 1, false]]);
  assert.equal(rows, debug.getSessionLog()!.last()!.viz, 'the HUD has the log\'s own rows');
  assert.deepEqual([rows[1]!.width, rows[1]!.height], [10, 20]);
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
  for (let i = 0; i < 20; i++) debug.recordVizTick({}, `idle ${i}`);
  const asked = {};
  debug.recordVizSent(asked, 'asked', 1, 1, 1);
  debug.getSessionLog()!.tick();
  const s = newest()!;
  assert.deepEqual([s.vizSchema, s.vizRows, s.viz!.length, s.vizCut, s.vizCutSent], [2, 21, 16, 5, 0]);
  assert.ok(s.viz!.some((r) => r.name === 'asked' && r.waitingAtEnd === 1));
}));
