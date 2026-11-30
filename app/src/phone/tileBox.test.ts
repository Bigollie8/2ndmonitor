import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitScale, MIN_LAYOUT_W } from './tileBox';

test('tiles with a phone layout are never scaled', () => {
  assert.equal(fitScale('sysmon', 300), 1);
  assert.equal(fitScale('clock', 300), 1);
});

test('other tiles scale down only below the minimum layout width', () => {
  assert.equal(fitScale('stocks', MIN_LAYOUT_W + 50), 1);
  assert.equal(fitScale('stocks', MIN_LAYOUT_W / 2), 0.5);
  assert.equal(fitScale('bundle:x', 0), 1);
});
