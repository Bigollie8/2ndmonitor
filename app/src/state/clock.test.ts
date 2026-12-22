import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDay, readClock, subscribeClock } from './clock';

test('one timer serves every listener and stops with the last one', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  let a = 0; let b = 0;
  const offA = subscribeClock(30_000, () => { a++; });
  const offB = subscribeClock(30_000, () => { b++; });
  t.mock.timers.tick(30_000);
  assert.deepEqual([a, b], [1, 1]);
  assert.equal(readClock(30_000), 1_030_000);
  offA(); offB();
  t.mock.timers.tick(90_000);
  assert.deepEqual([a, b], [1, 1]);
  assert.equal(readClock(30_000), 1_120_000, 'an idle clock is not left in the past');
});

test('localDay is the local calendar date on both sides of midnight', () => {
  assert.equal(localDay(new Date(2026, 6, 1, 23, 59, 58).getTime()), '2026-07-01');
  assert.equal(localDay(new Date(2026, 6, 2, 0, 0, 1).getTime()), '2026-07-02');
});
