import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveUiScale, maxUiScale, settingsCounterScale, suggestedUiScale } from './uiScale';
import { parseAutomation } from './profileAutomation';

test('large screens may go to 200%, smaller ones keep the old 150% limit', () => {
  assert.equal(maxUiScale({ w: 3840, h: 2160 }), 2);
  assert.equal(maxUiScale({ w: 2560, h: 1440 }), 2);
  assert.equal(maxUiScale({ w: 1920, h: 1080 }), 1.5);
  assert.equal(maxUiScale({ w: 1366, h: 768 }), 1.5);
});

test('a portrait monitor is limited by its sides, not by which way up it is', () => {
  assert.equal(maxUiScale({ w: 1440, h: 2560 }), 2);
  assert.equal(maxUiScale({ w: 1080, h: 1920 }), 1.5);
});

test('a scale saved on a big monitor is held back on a small one, and junk means 100%', () => {
  assert.equal(effectiveUiScale(2, { w: 1920, h: 1080 }), 1.5);
  assert.equal(effectiveUiScale(2, { w: 3840, h: 2160 }), 2);
  assert.equal(effectiveUiScale(0.1, { w: 1920, h: 1080 }), 0.75);
  assert.equal(effectiveUiScale(NaN, { w: 1920, h: 1080 }), 1);
});

test('the suggested scale grows with the screen', () => {
  assert.equal(suggestedUiScale({ w: 1366, h: 768 }), 1);
  assert.equal(suggestedUiScale({ w: 1920, h: 1080 }), 1);
  assert.equal(suggestedUiScale({ w: 2560, h: 1440 }), 1.15);
  assert.equal(suggestedUiScale({ w: 3840, h: 2160 }), 1.5);
  assert.equal(suggestedUiScale({ w: 1440, h: 2560 }), 1.15);
});

test('Settings grows with the scale but holds still while the slider is held', () => {
  const apparent = (factor: number, held: number | null) => factor * settingsCounterScale(factor, held);
  assert.equal(apparent(1.5, null), 1.5);
  assert.equal(apparent(2, 1), 1);
  assert.equal(apparent(1, 1.5), 1.5);
  // Turning the dashboard down never makes Settings harder to read.
  assert.equal(apparent(0.75, null), 1);
  assert.equal(apparent(0.8, 0.75), 1);
});

test('a display can remember a scale up to 200%', () => {
  const at = (uiScale: number) => parseAutomation({ displays: [{ display: 'A', profileId: 'p', uiScale }] }).displays.length;
  assert.equal(at(2), 1);
  assert.equal(at(2.05), 0);
});
