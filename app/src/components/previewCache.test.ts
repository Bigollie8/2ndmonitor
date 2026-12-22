import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadPreview, peekPreview, releasePreview, retryFailedPreviews, onPreviewRetry,
  FETCH_CONCURRENCY, MISSING_RETRY_MS, RETRY_MS, __resetPreviewCacheForTest,
} from './previewCache';

// Recording stub — counts calls and returns/rejects a fixed value, so a test
// can assert "not called again" rather than merely "the right value came
// back" (a stale value could come back correct by accident of ordering).
function recordingFetcher(result: string) {
  let calls = 0;
  const fetcher = async () => { calls++; return result; };
  return { fetcher, calls: () => calls };
}
function recordingRejector(error: unknown) {
  let calls = 0;
  const fetcher = async () => { calls++; throw error; };
  return { fetcher, calls: () => calls };
}

test('loadPreview: a fresh key calls the fetcher and caches the result', async () => {
  __resetPreviewCacheForTest();
  const { fetcher, calls } = recordingFetcher('data:image/png;base64,AAA');
  const result = await loadPreview('tile:a@1.0.0', fetcher);
  assert.equal(result, 'data:image/png;base64,AAA');
  assert.equal(calls(), 1);
  assert.equal(peekPreview('tile:a@1.0.0'), 'data:image/png;base64,AAA');
});

test('loadPreview: a cache hit does not call the fetcher again', async () => {
  __resetPreviewCacheForTest();
  const key = 'tile:b@1.0.0';
  const first = recordingFetcher('data:image/png;base64,BBB');
  await loadPreview(key, first.fetcher);
  assert.equal(first.calls(), 1);

  // A second, independent fetcher for the SAME key — if the cache hit didn't
  // short-circuit, this one would be the one that got called.
  const second = recordingFetcher('data:image/png;base64,SHOULD_NOT_BE_USED');
  const result = await loadPreview(key, second.fetcher);
  assert.equal(result, 'data:image/png;base64,BBB'); // the original, cached value
  assert.equal(second.calls(), 0); // never invoked — the call counter, not just the value, proves this
});

test('loadPreview: a rejecting fetcher caches null, and is not retried for the same key', async () => {
  __resetPreviewCacheForTest();
  const key = 'visualizer:c@2.0.0';
  const first = recordingRejector(new Error('404'));
  const result1 = await loadPreview(key, first.fetcher);
  assert.equal(result1, null);
  assert.equal(first.calls(), 1);
  assert.equal(peekPreview(key), null); // recorded as null, not absent — "asked once"

  const second = recordingFetcher('data:image/png;base64,SHOULD_NOT_BE_USED');
  const result2 = await loadPreview(key, second.fetcher);
  assert.equal(result2, null);
  assert.equal(second.calls(), 0);
});

test('loadPreview: two concurrent calls for the same key invoke the fetcher once and both resolve to the same value', async () => {
  __resetPreviewCacheForTest();
  const key = 'tile:d@1.0.0';
  const { fetcher, calls } = recordingFetcher('data:image/png;base64,DDD');

  // Fired back-to-back, neither awaited yet — this is the exact shape of
  // React 18 StrictMode's double-effect that caused the live bug: two
  // "is this cached yet?" checks racing before either write lands.
  const p1 = loadPreview(key, fetcher);
  const p2 = loadPreview(key, fetcher);
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(calls(), 1); // the regression this task's live testing caught
  assert.equal(r1, 'data:image/png;base64,DDD');
  assert.equal(r2, 'data:image/png;base64,DDD');
});

test('loadPreview: the in-flight entry is cleared on both resolve and reject, so a reset key can be re-driven', async () => {
  __resetPreviewCacheForTest();
  const key = 'tile:e@1.0.0';

  // Resolve path: fetcher #1 succeeds, then a reset clears the durable
  // cache. If the in-flight entry hadn't been cleared on resolve, this next
  // call would find a stale settled promise instead of calling fetcher #2.
  const ok = recordingFetcher('data:image/png;base64,EEE');
  await loadPreview(key, ok.fetcher);
  __resetPreviewCacheForTest();
  const ok2 = recordingFetcher('data:image/png;base64,EEE2');
  const afterResolveReset = await loadPreview(key, ok2.fetcher);
  assert.equal(afterResolveReset, 'data:image/png;base64,EEE2');
  assert.equal(ok2.calls(), 1);

  // Reject path: same proof, but the first fetcher fails instead.
  __resetPreviewCacheForTest();
  const bad = recordingRejector(new Error('fail'));
  await loadPreview(key, bad.fetcher);
  __resetPreviewCacheForTest();
  const good = recordingFetcher('data:image/png;base64,EEE3');
  const afterRejectReset = await loadPreview(key, good.fetcher);
  assert.equal(afterRejectReset, 'data:image/png;base64,EEE3');
  assert.equal(good.calls(), 1);
});

test('peekPreview: undefined for a never-attempted key, distinct from a recorded null failure', () => {
  __resetPreviewCacheForTest();
  assert.equal(peekPreview('tile:never-asked@1.0.0'), undefined);
});

test('a network failure is asked again after half a minute, a missing picture only much later', async (t) => {
  __resetPreviewCacheForTest();
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  await loadPreview('down', recordingRejector(new Error('request failed: timed out')).fetcher);
  await loadPreview('none', recordingRejector(new Error('request failed: x: status code 404')).fetcher);
  t.mock.timers.setTime(1_000_000 + RETRY_MS);
  assert.equal(peekPreview('down'), undefined, 'worth asking again');
  assert.equal(peekPreview('none'), null, 'still known to have no picture');
  assert.equal(await loadPreview('down', recordingFetcher('data:ok').fetcher), 'data:ok');
  t.mock.timers.setTime(1_000_000 + MISSING_RETRY_MS);
  assert.equal(peekPreview('none'), undefined);
});

test('retryFailedPreviews forgets failures only, and tells what is on screen', async () => {
  __resetPreviewCacheForTest();
  await loadPreview('bad', recordingRejector(new Error('offline')).fetcher);
  await loadPreview('good', recordingFetcher('data:good').fetcher);
  let told = 0;
  const off = onPreviewRetry(() => { told += 1; });
  retryFailedPreviews();
  off();
  assert.equal(told, 1);
  assert.equal(peekPreview('bad'), undefined);
  assert.equal(peekPreview('good'), 'data:good');
});

test('the queue is bounded, serves the newest first, and drops what was released', async () => {
  __resetPreviewCacheForTest();
  const started: string[] = [];
  const finish: Array<() => void> = [];
  const ask = (key: string) => loadPreview(key, () => {
    started.push(key);
    return new Promise((resolve) => { finish.push(() => resolve(`data:${key}`)); });
  });
  const first = Array.from({ length: FETCH_CONCURRENCY }, (_, i) => ask(`run${i}`));
  const older = ask('older');
  const gone = ask('gone');
  const newest = ask('newest');
  assert.equal(started.length, FETCH_CONCURRENCY);

  releasePreview('gone');
  assert.equal(await gone, null);
  assert.equal(peekPreview('gone'), undefined, 'dropped, not recorded as a failure');

  finish[0]();
  await first[0];
  assert.deepEqual(started.slice(FETCH_CONCURRENCY), ['newest']);
  finish[1]();
  await first[1];
  assert.deepEqual(started.slice(FETCH_CONCURRENCY), ['newest', 'older']);
  for (const f of finish) f();
  assert.deepEqual(await Promise.all([older, newest]), ['data:older', 'data:newest']);
});

test('one of two waiters leaving does not cancel the other', async () => {
  __resetPreviewCacheForTest();
  const finish: Array<() => void> = [];
  const hold = (key: string) => loadPreview(key, () => new Promise((r) => { finish.push(() => r(key)); }));
  for (let i = 0; i < FETCH_CONCURRENCY; i++) void hold(`h${i}`);
  const a = hold('shared');
  const b = hold('shared');
  releasePreview('shared');
  finish[0]();
  await new Promise((r) => setTimeout(r, 0));
  finish[finish.length - 1]();
  assert.deepEqual(await Promise.all([a, b]), ['shared', 'shared']);
});
