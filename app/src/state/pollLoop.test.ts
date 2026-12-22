import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPollLoop } from './pollLoop';
import { setWindowHidden } from './framePace';

test('hidden mount defers work; native resume catches up once; cleanup stops future work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const results: number[] = [];
  let calls = 0;
  setWindowHidden(true);
  const stop = startPollLoop({ fetcher: async () => ++calls, intervalMs: 1000,
    onData: n => results.push(n), onError: () => assert.fail('unexpected error') });
  try {
    assert.equal(calls, 0);
    setWindowHidden(false);
    await Promise.resolve();
    assert.deepEqual(results, [1]);
    setWindowHidden(true);
    t.mock.timers.tick(5000);
    assert.equal(calls, 1);
    setWindowHidden(false);
    await Promise.resolve();
    assert.deepEqual(results, [1, 2]);
    stop();
    t.mock.timers.tick(5000);
    setWindowHidden(true);
    setWindowHidden(false);
    assert.equal(calls, 2);
  } finally { stop(); setWindowHidden(false); }
});

test('a response from a stopped generation cannot overwrite its successor', async () => {
  let resolve!: (n: number) => void;
  const results: number[] = [];
  const stop = startPollLoop({ fetcher: () => new Promise<number>(r => { resolve = r; }),
    intervalMs: 1000, onData: n => results.push(n), onError: () => assert.fail('unexpected error') });
  stop();
  resolve(1);
  await Promise.resolve();
  assert.deepEqual(results, []);
});

test('errors back off and successful polling restores the normal interval', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  let calls = 0;
  let errors = 0;
  const stop = startPollLoop({ fetcher: async () => { if (++calls === 1) throw new Error('offline'); return calls; },
    intervalMs: 1000, onData: () => {}, onError: () => { errors++; } });
  try {
    await Promise.resolve();
    assert.equal(errors, 1);
    t.mock.timers.tick(1999);
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(calls, 2);
    t.mock.timers.tick(1000);
    await Promise.resolve();
    assert.equal(calls, 3);
  } finally { stop(); }
});

test('the network coming back retries a failed source, but not one that is limiting requests', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  const page = new EventTarget();
  (globalThis as { window?: unknown }).window = page;
  const calls = { failed: 0, limited: 0, quota: 0, healthy: 0 };
  const start = (key: keyof typeof calls, error: string | null, quota = false) => startPollLoop({
    fetcher: async () => { calls[key]++; if (error) throw new Error(error); return 1; },
    intervalMs: 30 * 60_000, quota, onData: () => {}, onError: () => {},
  });
  const stops = [start('failed', 'fetch failed'), start('limited', 'HTTP 429'), start('quota', 'timed out', true), start('healthy', null)];
  try {
    await Promise.resolve();
    await Promise.resolve();
    page.dispatchEvent(new Event('online'));
    t.mock.timers.tick(1);
    assert.deepEqual(calls, { failed: 2, limited: 1, quota: 1, healthy: 1 });
  } finally {
    for (const stop of stops) stop();
    delete (globalThis as { window?: unknown }).window;
  }
});
