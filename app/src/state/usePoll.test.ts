import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay } from './usePoll';

test('backoffDelay: no failures -> base interval', () => {
  assert.equal(backoffDelay(30_000, 0), 30_000);
});

const MIN = 60_000;
const HOUR = 60 * MIN;

test('backoffDelay: a slow poller retries soon and never waits past its interval', () => {
  const day = [1, 2, 3, 4, 5, 9].map((n) => backoffDelay(6 * HOUR, n));
  assert.deepEqual(day, [30_000, MIN, 2 * MIN, 4 * MIN, 5 * MIN, 5 * MIN]);
  assert.equal(backoffDelay(MIN, 1), 30_000);
  assert.equal(backoffDelay(MIN, 5), MIN);
});

test('backoffDelay: a fast poller doubles from its interval, up to 8x', () => {
  assert.deepEqual([1, 2, 3, 4, 50].map((n) => backoffDelay(10_000, n)), [20_000, 40_000, 80_000, 80_000, 80_000]);
});

test('backoffDelay: a source that limits requests gets the long backoff at any interval', () => {
  // Aircraft: 5 minutes growing to 40, to stay inside a daily allowance.
  assert.deepEqual([1, 2, 3, 9].map((n) => backoffDelay(5 * MIN, n, true)), [10 * MIN, 20 * MIN, 40 * MIN, 40 * MIN]);
});

test('backoffDelay: negative failures treated as zero', () => {
  assert.equal(backoffDelay(30_000, -1), 30_000);
});

test('backoffDelay: clamps to the int32 setTimeout ceiling (I3)', () => {
  // The review finding's own example: "~25 days", which used to pass both
  // validators and would degenerate setTimeout's delay to 0 uncapped.
  assert.equal(backoffDelay(2_200_000_000, 0), 2_147_483_647);
  // A validator-capped 24h interval backed off 8x (691.2e6ms) stays well
  // under the ceiling and is returned untouched.
  assert.equal(backoffDelay(86_400_000, 3, true), 691_200_000);
  // Directly at the ceiling: passes through unchanged.
  assert.equal(backoffDelay(2_147_483_647, 0), 2_147_483_647);
});
