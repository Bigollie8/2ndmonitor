import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHROME_BOTTOM_PX, CHROME_TOP_PX, enlargedRectFrac } from './layout';
import { hiddenByEnlarged } from './vizBudget';

test('enlargedRectFrac: stays clear of both bars at every window shape, and is centred', () => {
  for (const c of [{ w: 960, h: 640 }, { w: 2560, h: 1440 }, { w: 1080, h: 1920 }, { w: 3840, h: 600 }]) {
    for (const inset of [CHROME_TOP_PX, 0]) {
      const r = enlargedRectFrac(c, inset);
      assert.ok(r.y * c.h > inset, `top at ${c.w}x${c.h}`);
      assert.ok((r.y + r.h) * c.h < c.h - CHROME_BOTTOM_PX, `bottom at ${c.w}x${c.h}`);
      assert.ok(Math.abs(r.x * 2 + r.w - 1) < 1e-9);
      assert.ok(r.h > 0.7 * (1 - (inset + CHROME_BOTTOM_PX) / c.h));
    }
  }
});

test('hiddenByEnlarged: another tile opened large pauses the visualizer, its own does not', () => {
  assert.equal(hiddenByEnlarged('viz-1', undefined), false, 'nothing is open large');
  assert.equal(hiddenByEnlarged('viz-1', 'notes-1'), true);
  assert.equal(hiddenByEnlarged('viz-1', 'viz-1'), false);
  assert.equal(hiddenByEnlarged('viz-1', 'viz-2'), true, 'a second visualizer covers it too');
});

test('hiddenByEnlarged: a style being tried on from the palette keeps moving', () => {
  assert.equal(hiddenByEnlarged('viz-1', 'notes-1', true), false);
});
