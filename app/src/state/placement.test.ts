import test from 'node:test';
import assert from 'node:assert/strict';
import {
  centredOn, DEFAULT_PLACEMENT, displayUnder, onDisplaysChanged, parsePlacement, reachable, windowedRect,
  type Display, type Placement,
} from './placement';

const MAIN: Display = { id: 'main', x: 0, y: 0, w: 2560, h: 1440, scale: 1, primary: true };
const SIDE: Display = { id: 'side', x: 2560, y: 200, w: 1920, h: 1080, scale: 1, primary: false };
const onSide: Placement = { fill: true, display: 'side', windowed: { x: 2700, y: 300, w: 1000, h: 700, max: false } };
const covering = (d: Display) => ({ x: d.x, y: d.y, w: d.w, h: d.h });

test('unplug: a hub filling the missing display steps aside, and only once', () => {
  assert.deepEqual(onDisplaysChanged(onSide, true, covering(SIDE), [MAIN]), { do: 'step-aside' });
  assert.deepEqual(onDisplaysChanged(onSide, false, { x: 0, y: 0, w: 900, h: 600 }, [MAIN]), { do: 'nothing' });
});

test('replug: it fills its display again, wherever that now is', () => {
  const moved = { ...SIDE, x: -1920, y: 0 };
  assert.deepEqual(onDisplaysChanged(onSide, false, { x: 0, y: 0, w: 900, h: 600 }, [MAIN, moved]), { do: 'fill', on: moved });
});

test('rotation or a new resolution re-covers the display; an unrelated change does nothing', () => {
  const rotated = { ...SIDE, w: 1080, h: 1920 };
  assert.deepEqual(onDisplaysChanged(onSide, true, covering(SIDE), [MAIN, rotated]), { do: 'fill', on: rotated });
  assert.deepEqual(onDisplaysChanged(onSide, true, covering(SIDE), [SIDE]), { do: 'nothing' });
});

test('a windowed hub, or a moment with no displays at all, is left alone', () => {
  assert.deepEqual(onDisplaysChanged({ ...onSide, fill: false }, false, covering(SIDE), [MAIN]), { do: 'nothing' });
  assert.deepEqual(onDisplaysChanged(onSide, true, covering(SIDE), []), { do: 'nothing' });
});

test('the windowed rect is reused only while its top bar can be reached', () => {
  const old = onSide.windowed!;
  assert.equal(windowedRect(old, [MAIN, SIDE], null), old);
  assert.deepEqual(windowedRect(old, [MAIN], null), { x: 780, y: 370, w: 1000, h: 700, max: false });
  // Mostly below the display: the body shows but the bar is off the top.
  assert.equal(reachable({ x: 100, y: -300, w: 900, h: 600 }, [MAIN]), false);
  // A window snapped with its invisible frame just past the edge is fine.
  assert.equal(reachable({ x: -8, y: -1, w: 900, h: 600 }, [MAIN]), true);
});

test('a window too large for its new display is made to fit', () => {
  const r = centredOn(SIDE, { w: 3000, h: 700 });
  assert.equal(r.w, 1728);
  assert.equal(r.h, 700);
  assert.ok(r.x >= SIDE.x && r.x + r.w <= SIDE.x + SIDE.w);
});

test('the display is the one showing most of the window', () => {
  assert.equal(displayUnder({ x: 2300, y: 300, w: 1000, h: 700 }, [MAIN, SIDE])?.id, 'side');
  assert.equal(displayUnder({ x: 9000, y: 0, w: 10, h: 10 }, [MAIN, SIDE]), null);
});

test('damaged saved placement falls back instead of moving the window somewhere wild', () => {
  assert.deepEqual(parsePlacement(null), DEFAULT_PLACEMENT);
  assert.deepEqual(parsePlacement({ fill: true }), DEFAULT_PLACEMENT);
  assert.deepEqual(parsePlacement({ fill: true, display: 'side', windowed: { x: 0, y: null, w: 5, h: 5 } }),
    { fill: true, display: 'side', windowed: null });
  assert.deepEqual(parsePlacement(JSON.parse(JSON.stringify(onSide))), onSide);
});
