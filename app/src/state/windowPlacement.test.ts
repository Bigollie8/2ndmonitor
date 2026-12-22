import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlacement, type PlacementDriver } from './windowPlacement';
import { parsePlacement, type Display, type Placement } from './placement';

const MAIN: Display = { id: 'main', x: 0, y: 0, w: 2560, h: 1440, scale: 1, primary: true };
const SIDE: Display = { id: 'side', x: 2560, y: 200, w: 1920, h: 1080, scale: 1, primary: false };

/** tao's undecorated window with a shadow (see f11.test.ts): the client sits
 *  8,1 inside the outer rect, setPosition moves the outer rect and setSize
 *  sets the client size. */
function desk(displays: Display[], saved: unknown = null) {
  const s = {
    displays, x: 2700, y: 300, w: 1000, h: 700,
    max: false, min: false, visible: true, top: false, framed: true,
    saved: saved as Placement | null,
  };
  const win: PlacementDriver = {
    displays: async () => s.displays,
    setPosition: async (x, y) => { s.x = x; s.y = y; },
    setSize: async (w, h) => { s.w = w; s.h = h; },
    innerPosition: async () => ({ x: s.x + 8, y: s.y + 1 }),
    innerSize: async () => ({ w: s.w, h: s.h }),
    outerPosition: async () => ({ x: s.x, y: s.y }),
    outerSize: async () => ({ w: s.w + 16, h: s.h + 9 }),
    wait: async () => {},
    isMaximized: async () => s.max,
    isMinimized: async () => s.min,
    isVisible: async () => s.visible,
    maximize: async () => { s.max = true; },
    unmaximize: async () => { s.max = false; },
    minimize: async () => { s.min = true; },
    unminimize: async () => { s.min = false; },
    setAlwaysOnTop: async (on) => { s.top = on; },
    setFramed: async (on) => { s.framed = on; },
  };
  const store = { load: () => parsePlacement(s.saved), save: (p: Placement) => { s.saved = p; } };
  const boot = () => createPlacement(win, store);
  const client = () => ({ x: s.x + 8, y: s.y + 1, w: s.w, h: s.h });
  return { s, boot, client };
}
const rectOf = (d: Display) => ({ x: d.x, y: d.y, w: d.w, h: d.h });
const outer = (s: { x: number; y: number; w: number; h: number }) => [s.x, s.y, s.w, s.h];

test('ten F11 round trips leave the window exactly where it was', async () => {
  const { s, boot, client } = desk([MAIN, SIDE]);
  const before = outer(s);
  const c = boot();
  for (let i = 0; i < 10; i++) {
    await c.toggle();
    assert.deepEqual(client(), rectOf(SIDE));
    assert.equal(s.top && !s.framed, true);
    await c.toggle();
    assert.deepEqual(outer(s), before, `round trip ${i + 1}`);
    assert.equal(s.top || !s.framed, false);
  }
});

test('fullscreen survives a restart, and so does the way back out of it', async () => {
  const { s, boot, client } = desk([MAIN, SIDE]);
  const before = outer(s);
  await boot().toggle();
  // The window-state plugin restores the size, not the borderless form.
  Object.assign(s, { top: false, framed: true });
  const next = boot();
  await next.start();
  assert.equal(next.getSnapshot().filling, true);
  assert.deepEqual(client(), rectOf(SIDE));
  assert.equal(s.top, true);
  await next.toggle();
  assert.deepEqual(outer(s), before);
  assert.equal(parsePlacement(s.saved).fill, false);
});

test('started without its display it opens windowed, and moves over when the display returns', async () => {
  const { s, boot, client } = desk([MAIN, SIDE]);
  await boot().toggle();
  Object.assign(s, { displays: [MAIN], top: false, framed: true });
  const c = boot();
  await c.start();
  assert.equal(c.getSnapshot().filling, false);
  assert.equal(s.w < MAIN.w && s.x >= 0 && s.x + s.w <= MAIN.w, true);
  s.displays = [MAIN, SIDE];
  await c.recheck();
  assert.deepEqual(client(), rectOf(SIDE));
});

test('unplugging gets it out of the way; plugging back in brings it back', async () => {
  const { s, boot, client } = desk([MAIN, SIDE]);
  const before = outer(s);
  const c = boot();
  await c.toggle();
  Object.assign(s, { displays: [MAIN], x: 0, y: 0 }); // Windows moved it to the main display
  await c.recheck();
  assert.deepEqual([s.top, s.framed, s.min], [false, true, true]);
  s.displays = [MAIN, SIDE];
  await c.recheck();
  assert.equal(s.min, false);
  assert.deepEqual(client(), rectOf(SIDE));
  await c.toggle();
  assert.deepEqual(outer(s), before);
});

test('a hub Windows minimized itself is not on top, and opening it does not close it again', async () => {
  const { s, boot } = desk([MAIN, SIDE]);
  const c = boot();
  await c.toggle();
  Object.assign(s, { displays: [MAIN], min: true });
  await c.recheck();
  assert.deepEqual([s.top, s.min], [false, true]);
  s.min = false;
  await c.recheck(true);
  assert.deepEqual([s.framed, s.min, c.getSnapshot().filling], [true, false, false]);
});

test('moving to another display keeps the mode, and the original windowed rect', async () => {
  const { s, boot, client } = desk([MAIN, SIDE]);
  const before = outer(s);
  const c = boot();
  await c.toggle();
  await c.moveTo('main');
  assert.deepEqual(client(), rectOf(MAIN));
  await c.toggle();
  assert.deepEqual(outer(s), before);
  await c.moveTo('main');
  assert.equal(c.getSnapshot().filling, false);
  assert.deepEqual(outer(s), [780, 370, 1000, 700]);
});

test('a maximized window comes back maximized', async () => {
  const { s, boot } = desk([MAIN, SIDE]);
  s.max = true;
  const c = boot();
  await c.toggle();
  assert.equal(s.max, false);
  await c.toggle();
  assert.equal(s.max, true);
});
