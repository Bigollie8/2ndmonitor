import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { LoadProblem } from '../state/useTweaks';

test('a phone that lost its PC says so and retries when the link returns', async () => {
  // isPhone is read once at import, so the shell's config must be there first.
  const g = globalThis as { window?: unknown };
  const had = g.window;
  g.window = { __HUB_PHONE__: { deviceId: 'ab', key: 'k' } };
  try {
    const { SettingsRecovery } = await import('./SettingsBackups');
    const { setPhoneLinkState } = await import('../phone/env');
    let retries = 0;
    const show = (problem: LoadProblem) => createElement(SettingsRecovery, {
      problem, accent: '#fff', current: { profiles: [], todos: [] }, migrate: (r: Record<string, unknown>) => r,
      onRetry: () => { retries++; }, onRestore: () => {},
    });
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(show({ kind: 'io', path: '', reason: 'timed out' })); });
    const text = JSON.stringify(tree.toJSON());
    assert.match(text, /could not load its layout from the PC/);
    assert.doesNotMatch(text, /antivirus/);
    assert.equal(retries, 0);
    await act(async () => { setPhoneLinkState('offline'); });
    assert.equal(retries, 0);
    await act(async () => { setPhoneLinkState('ready'); });
    assert.equal(retries, 1);
    // Damage does not heal with the connection.
    await act(async () => { tree.update(show({ kind: 'corrupt', path: '', reason: 'x' })); });
    await act(async () => { setPhoneLinkState('offline'); setPhoneLinkState('ready'); });
    assert.equal(retries, 1);
    await act(async () => tree.unmount());
  } finally {
    g.window = had;
  }
});
