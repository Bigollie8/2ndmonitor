import test from 'node:test';
import assert from 'node:assert/strict';
import { keepKeyboardOutOf } from './frameFocus';

/** Just enough of a window, a document and a frame to watch focus move. */
function world() {
  const calls: string[] = [];
  const listeners = new Map<string, Set<() => void>>();
  const frame = { blur: () => { calls.push('frame.blur'); } };
  const doc = { activeElement: null as unknown, focused: true, hasFocus() { return this.focused; } };
  const win = {
    addEventListener: (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
    removeEventListener: (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); },
    focus: () => { calls.push('window.focus'); },
    setTimeout: (fn: () => void) => { fn(); return 0; },
  };
  const blur = () => listeners.get('blur')?.forEach((fn) => fn());
  return { calls, frame, doc, win, blur, listeners };
}

test('a click into the frame hands the keyboard back to the page', () => {
  const w = world();
  keepKeyboardOutOf(() => w.frame as never, w.win as never, w.doc as never);
  w.doc.activeElement = w.frame; // what the browser reports once the frame has focus
  w.blur();
  assert.ok(w.calls.includes('frame.blur'), 'the frame gives up focus');
  assert.ok(w.calls.includes('window.focus'), 'the page takes it');
});

test('focus that went somewhere else in the page is left alone', () => {
  const w = world();
  keepKeyboardOutOf(() => w.frame as never, w.win as never, w.doc as never);
  w.doc.activeElement = { tagName: 'INPUT' };
  w.blur();
  assert.deepEqual(w.calls, []);
});

test('the app losing focus to another program is not fought', () => {
  // Alt+Tab away while the frame held focus: the page must not grab the screen back.
  const w = world();
  keepKeyboardOutOf(() => w.frame as never, w.win as never, w.doc as never);
  w.doc.activeElement = w.frame;
  w.doc.focused = false;
  w.blur();
  assert.deepEqual(w.calls, []);
});

test('it stops listening when the surface goes away', () => {
  const w = world();
  const stop = keepKeyboardOutOf(() => w.frame as never, w.win as never, w.doc as never);
  stop();
  w.doc.activeElement = w.frame;
  w.blur();
  assert.deepEqual(w.calls, []);
  assert.equal(w.listeners.get('blur')?.size ?? 0, 0);
});

test('a surface whose frame is not mounted yet does nothing', () => {
  const w = world();
  keepKeyboardOutOf(() => null, w.win as never, w.doc as never);
  w.doc.activeElement = w.frame;
  w.blur();
  assert.deepEqual(w.calls, []);
});
