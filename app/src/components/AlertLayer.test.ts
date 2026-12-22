import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AlertLayer } from './AlertLayer';
import { dismissAlert, raiseAlert } from '../state/alerts';
import { clearOf, readAlertRect, setNativeView } from '../state/nativeView';

const HOLD = 20_000;
const PAGE = { left: 0, top: 90, width: 1920, height: 958 };

test('an alert behind the streaming browser is not seen until the page has moved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  Object.assign(globalThis, {
    window: { addEventListener() {}, removeEventListener() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  const frame = { getBoundingClientRect: () => ({ left: 16, top: 860 }) };
  const node = { offsetParent: frame, offsetLeft: 664, offsetTop: 0, offsetWidth: 560, offsetHeight: 164 };
  const step = (fn: () => void) => act(async () => { fn(); });
  const raise = (key: string) => raiseAlert({ key, source: 'todo', label: 'Todo due', title: key, actions: [], onSeen: () => seen.push(key) });
  const seen: string[] = [];
  let tree!: ReactTestRenderer;
  const cardUp = () => tree.root.findAllByProps({ role: 'alert' }).length === 1;
  try {
    setNativeView(PAGE);
    await step(() => { tree = create(createElement(AlertLayer, { accent: '#fff', streamer: false }), { createNodeMock: () => node }); });
    await step(() => { raise('a'); });
    assert.deepEqual(readAlertRect(), { left: 680, top: 860, width: 560, height: 164 });
    await step(() => t.mock.timers.tick(10 * HOLD));
    assert.deepEqual(seen, []);
    assert.ok(cardUp());

    await step(() => setNativeView(clearOf(PAGE, readAlertRect())));
    await step(() => t.mock.timers.tick(HOLD - 1));
    assert.deepEqual(seen, []);
    await step(() => t.mock.timers.tick(1));
    assert.deepEqual(seen, ['a']);
    assert.ok(!cardUp(), 'shrunk to the dot');

    // No browser: the timer simply runs.
    await step(() => setNativeView(null));
    await step(() => { raise('b'); });
    await step(() => t.mock.timers.tick(HOLD));
    assert.deepEqual(seen, ['a', 'b']);

    await step(() => { dismissAlert('a'); dismissAlert('b'); });
    assert.equal(readAlertRect(), null, 'the page gets its room back');
  } finally {
    await step(() => { dismissAlert('a'); dismissAlert('b'); tree.unmount(); });
    setNativeView(null);
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'ResizeObserver');
  }
});
