import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRateLimited, staleNote } from './pollHealth';

const MIN = 60_000;
const row = { updatedAt: 0, intervalMs: 10 * MIN, failed: false, rateLimited: false, needsSetup: false };

test('fresh data, missing data and tiles that need setup say nothing', () => {
  assert.equal(staleNote(row, 11 * MIN), null);
  assert.equal(staleNote({ ...row, updatedAt: null, failed: true }, 99 * MIN), null);
  assert.equal(staleNote({ ...row, needsSetup: true }, 99 * MIN), null);
});

test('a failing source is marked at once, a quiet one after two intervals', () => {
  assert.deepEqual(staleNote({ ...row, failed: true }, 14 * MIN), { age: '14m ago', reason: 'The latest check failed.' });
  assert.equal(staleNote(row, 21 * MIN)?.age, '21m ago');
});

test('a fast poller is not marked for one dropped request', () => {
  const fast = { ...row, intervalMs: 3_000 };
  assert.equal(staleNote({ ...fast, failed: true }, 6_000), null);
  assert.equal(staleNote(fast, 30_000), null);
  assert.equal(staleNote({ ...fast, failed: true }, 45_000)?.age, '45s ago');
});

test('a source can say its data keeps for longer', () => {
  assert.equal(staleNote({ ...row, failed: true }, 5 * 60 * MIN, 12 * 60 * MIN), null);
  assert.equal(staleNote({ ...row, failed: true }, 13 * 60 * MIN, 12 * 60 * MIN)?.age, '13h ago');
});

test('rate limits are recognised however the provider words them', () => {
  for (const m of ['HTTP 429', 'HTTP 429: Too many requests', 'rate limit exceeded']) assert.ok(isRateLimited(m), m);
  for (const m of ['fetch failed', 'network: timed out', 'HTTP 503']) assert.ok(!isRateLimited(m), m);
});
