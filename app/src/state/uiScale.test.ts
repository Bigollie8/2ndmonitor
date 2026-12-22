import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveUiScale, maxUiScale, monitorSize, settingsCounterScale, setupUiScale, suggestedUiScale } from './uiScale';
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

test('setup goes by the monitor, not by the window a fresh install opens in', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { innerWidth: 1920, innerHeight: 1080, screen: { width: 3840, height: 2160 } },
  });
  try {
    const s = setupUiScale(null, monitorSize());
    assert.equal(s.suggested, 1.5);
    assert.equal(s.value, 1.5);
    assert.deepEqual(s.options, [1, 1.15, 1.3, 1.5, 1.75, 2]);
  } finally {
    if (had) Object.defineProperty(globalThis, 'window', had);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test('the setup selection follows the monitor until the user picks', () => {
  assert.equal(setupUiScale(null, { w: 1920, h: 1080 }).value, 1);
  assert.equal(setupUiScale(null, { w: 2560, h: 1440 }).value, 1.15);
  const picked = setupUiScale(1.3, { w: 3840, h: 2160 });
  assert.deepEqual([picked.value, picked.suggested], [1.3, 1.5]);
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
