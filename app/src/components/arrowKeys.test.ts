import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Segmented } from './settings';
import { isNudgeKey } from '../state/nudgeKeys';

test('an arrow used by a segmented control does not also nudge a tile', async () => {
  let picked = '';
  let focused = -1;
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(Segmented<string>, {
      value: 'a', options: ['a', 'b'], accent: '#fff', onChange: (v: string) => { picked = v; },
    }));
  });
  const press = (key: string) => {
    const e = {
      key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; },
      currentTarget: { children: [0, 1].map((i) => ({ focus() { focused = i; } })) },
    };
    tree.root.findByProps({ role: 'radiogroup' }).props.onKeyDown(e);
    return e;
  };
  const arrow = press('ArrowRight');
  assert.equal(picked, 'b');
  assert.equal(focused, 1);
  assert.equal(isNudgeKey(arrow, false), false);
  assert.equal(press('Tab').defaultPrevented, false);
  await act(async () => tree.unmount());
});

test('arrows nudge only on the bare canvas', () => {
  const e = { key: 'ArrowUp', defaultPrevented: false };
  assert.equal(isNudgeKey(e, false), true);
  assert.equal(isNudgeKey(e, true), false, 'a dialog is open, e.g. arrows on a Settings select');
  assert.equal(isNudgeKey({ ...e, key: 'a' }, false), false);
});
