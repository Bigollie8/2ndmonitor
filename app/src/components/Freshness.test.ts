import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { StaleChip } from './Freshness';
import { pollHealth } from '../state/pollHealth';
import { setWindowHidden } from '../state/framePace';
import { SETTLE_MS } from '../state/settling';

const MIN = 60_000;

test('coming back from hidden waits for the catch-up fetch before calling data old', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000 * MIN });
  const row = { label: 'x', intervalMs: MIN, failed: false, pending: false, retry: () => {} };
  const step = (fn: () => void) => act(async () => { fn(); });
  let tree!: ReactTestRenderer;
  const text = () => {
    const node = tree.toJSON();
    return node && !Array.isArray(node) ? node.children?.join('') : null;
  };
  try {
    pollHealth.put({ ...row, id: 'a', updatedAt: Date.now() });
    await step(() => { tree = create(createElement(StaleChip, { source: { id: 'a' } })); });

    // Healthy: hidden for ten minutes, then the catch-up lands. Never a word.
    await step(() => setWindowHidden(true));
    await step(() => t.mock.timers.tick(10 * MIN));
    await step(() => setWindowHidden(false));
    assert.equal(text(), null);
    await step(() => { t.mock.timers.tick(2_000); pollHealth.patch('a', { updatedAt: Date.now() }); });
    assert.equal(text(), null);

    // Nothing arrives: the age shows once the wait is over.
    await step(() => setWindowHidden(true));
    await step(() => t.mock.timers.tick(10 * MIN));
    await step(() => setWindowHidden(false));
    assert.equal(text(), null);
    await step(() => t.mock.timers.tick(SETTLE_MS));
    assert.equal(text(), '10m ago');

    // Hiding again is not a recovery; new data is.
    await step(() => setWindowHidden(true));
    assert.equal(text(), null);
    await step(() => setWindowHidden(false));
    await step(() => t.mock.timers.tick(SETTLE_MS));
    assert.equal(text(), '10m ago');
    await step(() => pollHealth.patch('a', { updatedAt: Date.now() }));
    assert.equal(text(), 'updated');

    // A failed source is marked at once.
    await step(() => setWindowHidden(true));
    await step(() => t.mock.timers.tick(10 * MIN));
    await step(() => { setWindowHidden(false); pollHealth.patch('a', { failed: true }); });
    assert.equal(text(), '10m ago');
  } finally {
    await step(() => tree.unmount());
    setWindowHidden(false);
    pollHealth.remove('a');
  }
});
