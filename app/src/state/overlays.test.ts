import { test } from 'node:test';
import assert from 'node:assert/strict';

import { OVERLAY_ORDER, topOverlay } from './overlays';
import type { OverlayKind } from './overlays';

const only = (...kinds: OverlayKind[]) =>
  Object.fromEntries(OVERLAY_ORDER.map((k) => [k, kinds.includes(k)])) as Record<OverlayKind, boolean>;

test('topOverlay: finds every kind when it is the only one open, and null when none is', () => {
  assert.equal(topOverlay(only()), null);
  for (const kind of OVERLAY_ORDER) assert.equal(topOverlay(only(kind)), kind);
});

test('topOverlay: stacked panels resolve to the one painted on top', () => {
  assert.equal(topOverlay(only('community', 'profile', 'admin', 'notifications')), 'notifications');
  assert.equal(topOverlay(only('community', 'profile', 'admin')), 'admin');
  assert.equal(topOverlay(only('community', 'profile')), 'profile');
  assert.equal(topOverlay(only('library', 'shortcuts')), 'shortcuts');
});
