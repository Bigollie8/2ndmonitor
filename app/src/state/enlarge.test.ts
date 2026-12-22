import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHROME_BOTTOM_PX, CHROME_TOP_PX, enlargedRectFrac } from './layout';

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
