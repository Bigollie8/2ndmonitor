import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

test('browser webview serializes late create/close and keeps overlay sessions alive', async () => {
  const calls: string[] = [];
  let finishCreate!: () => void;
  let finishClose!: () => void;
  let failCreate = false;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke(command: string) {
        calls.push(command);
        if (command.endsWith('get_all_webviews')) return Promise.resolve([{ label: 'browser-tile', windowLabel: 'main' }]);
        if (command === 'browser_tile_open') return failCreate ? Promise.reject('create failed')
          : new Promise<void>(resolve => { finishCreate = resolve; });
        if (command.endsWith('close')) return new Promise<void>(resolve => { finishClose = resolve; });
        return Promise.resolve();
      },
    },
  } });
  Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  const { useBrowserWebview } = await import('./browserWebview');
  let url = 'https://example.com', hidden = false;
  let error: string | null = null;
  const bounds = { left: 0, top: 0, width: 800, height: 600 } as DOMRect;
  function Probe() { error = useBrowserWebview({ enabled: true, url, hidden, bounds }).error; return null; }
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  url = 'https://example.org';
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  assert.equal(calls.filter(c => c === 'browser_tile_open').length, 1);
  await act(async () => { finishCreate(); await settle(); });
  assert.equal(calls.filter(c => c === 'browser_tile_open').length, 1, 'wait for old close');
  await act(async () => { finishClose(); await settle(); });
  assert.equal(calls.filter(c => c === 'browser_tile_open').length, 2);
  await act(async () => { finishCreate(); await settle(); });
  const closeCount = calls.filter(c => c.endsWith('close')).length;
  hidden = true;
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  hidden = false;
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  assert.equal(calls.filter(c => c.endsWith('close')).length, closeCount);
  assert.ok(calls.some(c => c.includes('hide')));
  assert.ok(calls.some(c => c.includes('show')));
  failCreate = true; url = 'https://example.net';
  await act(async () => { tree.update(createElement(Probe)); await settle(); finishClose(); await settle(); });
  assert.equal(error, 'create failed');
  await act(async () => { tree.unmount(); await settle(); finishClose(); await settle(); });
  Reflect.deleteProperty(globalThis, 'window');
});

test('coming back from an overlay moves the webview to its tile before showing it', async () => {
  const calls: { command: string; args: { value?: unknown } }[] = [];
  let holdMove: (() => void) | null = null;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke(command: string, args: { value?: unknown }) {
        calls.push({ command, args });
        if (command.endsWith('get_all_webviews')) return Promise.resolve([{ label: 'browser-tile', windowLabel: 'main' }]);
        if (holdMove && command.endsWith('set_webview_position')) {
          return new Promise<void>(resolve => { holdMove = resolve; });
        }
        return Promise.resolve();
      },
    },
  } });
  const { useBrowserWebview } = await import('./browserWebview');
  const rect = (left: number) => ({ left, top: 0, width: 800, height: 600 }) as DOMRect;
  const bounds = rect(0);
  let hidden = false, tileLeft = 0;
  function Probe() {
    useBrowserWebview({ enabled: true, url: 'https://example.com', hidden, bounds, measure: () => rect(tileLeft) });
    return null;
  }
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const names = () => calls.map(c => c.command.split('|')[1]);
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  hidden = true;
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  assert.equal(names().at(-1), 'webview_hide');
  // Same size, new place: no ResizeObserver, no window resize.
  tileLeft = 500; hidden = false; calls.length = 0; holdMove = () => {};
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  assert.ok(!names().includes('webview_show'), 'not shown while still at the old spot');
  assert.match(JSON.stringify(calls.find(c => c.command.endsWith('set_webview_position'))!.args), /500/);
  const move = holdMove as () => void; holdMove = null;
  await act(async () => { move(); await settle(); });
  assert.equal(names().at(-1), 'webview_show');
  // An overlay that opens again while the move is in flight wins.
  hidden = true;
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  hidden = false; holdMove = () => {};
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  hidden = true;
  await act(async () => { tree.update(createElement(Probe)); await settle(); });
  const late = holdMove as () => void; holdMove = null;
  await act(async () => { late(); await settle(); });
  assert.equal(names().at(-1), 'webview_hide');
  await act(async () => { tree.unmount(); await settle(); });
  Reflect.deleteProperty(globalThis, 'window');
});

test('the native view is reported where it really is, not where it was asked to go', async () => {
  let failMove = false;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: (command: string) => {
        if (command.endsWith('get_all_webviews')) return Promise.resolve([{ label: 'browser-tile', windowLabel: 'main' }]);
        return failMove && command.endsWith('set_webview_position') ? Promise.reject('no') : Promise.resolve();
      },
    },
  } });
  Object.assign(globalThis, { requestAnimationFrame: (fn: () => void) => { fn(); return 1; }, cancelAnimationFrame: () => {} });
  const { useBrowserWebview } = await import('./browserWebview');
  const { hasNativeView, isAlertCovered, setAlertRect } = await import('./nativeView');
  let bounds = { left: 0, top: 0, width: 800, height: 600 }, hidden = false;
  function Probe() { useBrowserWebview({ enabled: true, url: 'https://example.com', hidden, bounds }); return null; }
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const update = () => act(async () => { tree.update(createElement(Probe)); await settle(); });
  const warn = console.warn;
  console.warn = () => {};
  let tree!: ReactTestRenderer;
  try {
    setAlertRect({ left: 100, top: 500, width: 300, height: 90 });
    await act(async () => { tree = create(createElement(Probe)); await settle(); });
    assert.equal(isAlertCovered(), true);
    failMove = true; bounds = { ...bounds, height: 400 };
    await update();
    assert.equal(isAlertCovered(), true, 'the move failed, so the alert is still behind the page');
    failMove = false; bounds = { ...bounds, height: 401 };
    await update();
    assert.equal(isAlertCovered(), false);
    bounds = { ...bounds, height: 600 };
    await update();
    assert.equal(isAlertCovered(), true);
    hidden = true;
    await update();
    assert.equal(isAlertCovered(), false);
    assert.equal(hasNativeView(), true);
    hidden = false;
    await update();
    assert.equal(isAlertCovered(), true);
  } finally {
    await act(async () => { tree.unmount(); await settle(); });
    console.warn = warn;
    assert.equal(hasNativeView(), false);
    setAlertRect(null);
    Reflect.deleteProperty(globalThis, 'window');
  }
});

test('a long host keeps the end, which says whose site it is', async () => {
  const { shownHost } = await import('../components/browser-player');
  assert.equal(shownHost('www.netflix.com'), 'netflix.com');
  const long = shownHost('www.netflix.com.account.sign-in.secure.billing.evil.example');
  assert.ok(long.startsWith('…') && long.endsWith('billing.evil.example') && long.length === 40, long);
});
