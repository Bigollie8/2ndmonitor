import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlacement, measured, type NativeWindow, type PlacementDriver } from './windowPlacement';
import { displayUnder, parsePlacement, type Display, type Placement } from './placement';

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
    restoreQuietly: async () => { s.min = false; },
    setAlwaysOnTop: async (on) => { s.top = on; },
    setFramed: async (on) => { s.framed = on; },
  };
  const store = { load: () => parsePlacement(s.saved), save: (p: Placement) => { s.saved = p; } };
  const boot = () => createPlacement(win, store);
  const client = () => ({ x: s.x + 8, y: s.y + 1, w: s.w, h: s.h });
  return { s, win, boot, client };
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

test('a window that was maximized steps aside and returns without being maximized on the way', async () => {
  const { s, boot, client } = desk([MAIN, SIDE]);
  s.max = true;
  const c = boot();
  await c.toggle();
  s.displays = [MAIN];
  await c.recheck();
  assert.deepEqual([s.min, s.max], [true, false]);
  s.displays = [MAIN, SIDE];
  await c.recheck();
  assert.deepEqual(client(), rectOf(SIDE));
  await c.toggle();
  assert.equal(s.max, true);
});

test('a hub closed to the tray after stepping aside is left alone when its display returns', async () => {
  const { s, win, boot } = desk([MAIN, SIDE]);
  const c = boot();
  await c.toggle();
  s.displays = [MAIN];
  await c.recheck();
  win.restoreQuietly = async () => {}; // what the native side does for a hidden window
  s.displays = [MAIN, SIDE];
  const before = outer(s);
  await c.recheck();
  assert.deepEqual([s.min, s.top, outer(s)], [true, false, before]);
});

test('a display that cannot be covered is tried once, until something changes', async () => {
  const { s, win, boot } = desk([MAIN, SIDE]);
  let moves = 0;
  win.setSize = async (w, h) => { moves++; s.w = w; s.h = Math.min(h, 1000); };
  const c = boot();
  await c.toggle();
  assert.ok(c.getSnapshot().report);
  c.dismissReport();
  const after = moves;
  await c.recheck();
  assert.equal(moves, after);
  assert.equal(c.getSnapshot().report, null);
  s.x += 50; // moved since
  await c.recheck();
  assert.ok(moves > after);
  const again = moves;
  s.displays = [MAIN, { ...SIDE, w: 1600, h: 900 }];
  await c.recheck();
  assert.ok(moves > again);
  assert.equal(c.getSnapshot().report, null);
});

test('a check that changes nothing notifies nobody', async () => {
  const { boot } = desk([MAIN, SIDE]);
  const c = boot();
  await c.toggle();
  let calls = 0;
  c.subscribe(() => { calls++; });
  await c.recheck();
  assert.equal(calls, 0);
});

/** tao 0.34.8 on macOS: the window lives in points, and every conversion uses
 *  the scale of the display most of it is on at that moment. */
function macDesk(displays: Display[]) {
  const d = desk(displays);
  Object.assign(d.s, { x: 100, y: 100, w: 900, h: 600 });
  const scale = () => displayUnder(d.s, displays)?.scale ?? 1;
  const position = async () => ({ x: Math.round(d.s.x * scale()), y: Math.round(d.s.y * scale()) });
  const size = async () => ({ width: Math.round(d.s.w * scale()), height: Math.round(d.s.h * scale()) });
  const native = {
    scaleFactor: async () => scale(),
    setPosition: async (p: { type: string; x: number; y: number }) => {
      const k = p.type === 'Logical' ? 1 : scale();
      Object.assign(d.s, { x: p.x / k, y: p.y / k });
    },
    setSize: async (z: { type: string; width: number; height: number }) => {
      const k = z.type === 'Logical' ? 1 : scale();
      Object.assign(d.s, { w: z.width / k, h: z.height / k });
    },
    innerPosition: position, outerPosition: position, innerSize: size, outerSize: size,
  } as unknown as NativeWindow;
  Object.assign(d.win, measured(async () => native, true));
  return d;
}

test('macOS: a 2x laptop beside a 1x monitor, in both directions', async () => {
  const LAPTOP: Display = { id: 'laptop', x: 0, y: 0, w: 1512, h: 982, scale: 2, primary: true };
  const EXTERNAL: Display = { id: 'external', x: 1512, y: 0, w: 1920, h: 1080, scale: 1, primary: false };
  const { s, boot } = macDesk([LAPTOP, EXTERNAL]);
  const c = boot();
  await c.moveTo('external');
  assert.deepEqual(outer(s), [1512 + 510, 240, 900, 600]);
  await c.toggle();
  assert.deepEqual(outer(s), [1512, 0, 1920, 1080]);
  await c.moveTo('laptop');
  assert.deepEqual(outer(s), [0, 0, 1512, 982]);
  assert.equal(c.getSnapshot().report, null);
  await c.moveTo('external');
  assert.deepEqual(outer(s), [1512, 0, 1920, 1080]);
  await c.toggle();
  assert.deepEqual(outer(s), [1512 + 510, 240, 900, 600]);
});

/** A Mac: fullscreen is the system's, and the window keeps its own frame. */
function mac(displays: Display[], saved: unknown = null) {
  const d = desk(displays, saved);
  const full = { on: false, framed: [0, 0, 0, 0] };
  const enter = () => {
    const at = displayUnder(d.client(), d.s.displays)!;
    full.framed = outer(d.s);
    // The notch: fullscreen does not cover the whole display.
    Object.assign(d.s, { x: at.x - 8, y: at.y - 1 + 32, w: at.w, h: at.h - 32 });
    full.on = true;
  };
  const leave = () => {
    const [x, y, w, h] = full.framed;
    Object.assign(d.s, { x, y, w, h });
    full.on = false;
  };
  d.win.native = { get: async () => full.on, set: async (on) => { if (on !== full.on) (on ? enter : leave)(); } };
  d.win.setAlwaysOnTop = d.win.setFramed = async () => { throw new Error('not on a Mac'); };
  return { ...d, full, enter, leave };
}

test('macOS: fullscreen is the system one, and leaving it restores the window', async () => {
  const { s, boot, full } = mac([MAIN, SIDE]);
  const before = outer(s);
  const c = boot();
  await c.toggle();
  assert.deepEqual([full.on, c.getSnapshot().filling, displayUnder({ ...s }, s.displays)?.id], [true, true, 'side']);
  await c.recheck(); // the notch must not look like a display left uncovered
  assert.equal(full.on, true);
  await c.toggle();
  assert.deepEqual([full.on, c.getSnapshot().filling], [false, false]);
  assert.deepEqual(outer(s), before);
});

test('macOS: the green button counts as fullscreen, both ways', async () => {
  const { s, boot, enter, leave } = mac([MAIN, SIDE]);
  const c = boot();
  enter();
  await c.syncNative();
  assert.deepEqual([c.getSnapshot().filling, s.saved?.fill, s.saved?.display], [true, true, 'side']);
  leave();
  await c.syncNative();
  assert.deepEqual([c.getSnapshot().filling, s.saved?.fill], [false, false]);
});

test('macOS: fullscreen after a restart waits until the window is on screen', async () => {
  const { s, boot, full } = mac([MAIN, SIDE], { fill: true, display: 'side', windowed: { x: 100, y: 100, w: 900, h: 600, max: false } });
  Object.assign(s, { x: 100, y: 100, visible: false });
  const c = boot();
  await c.start();
  assert.deepEqual([full.on, displayUnder({ ...s }, s.displays)?.id], [false, 'side']);
  s.visible = true;
  await c.recheck();
  assert.deepEqual([full.on, c.getSnapshot().filling], [true, true]);
  await c.toggle();
  assert.deepEqual(outer(s), [100, 100, 900, 600]);
});

test('macOS: unplugged while fullscreen it steps aside, and returns', async () => {
  const { s, boot, full, leave } = mac([MAIN, SIDE]);
  const c = boot();
  await c.toggle();
  s.displays = [MAIN];
  leave();
  await c.syncNative();
  assert.deepEqual([full.on, s.saved?.fill, s.min], [false, true, true]);
  s.displays = [MAIN, SIDE];
  await c.recheck();
  assert.deepEqual([full.on, c.getSnapshot().on], [true, 'side']);
});
