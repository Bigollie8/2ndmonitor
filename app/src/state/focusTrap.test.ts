import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapTab, firstConnected } from './focusTrap';

test('Tab wraps at both ends and is left alone in between', () => {
  assert.equal(wrapTab(2, 3, false), 0);
  assert.equal(wrapTab(0, 3, true), 2);
  assert.equal(wrapTab(1, 3, false), null);
  assert.equal(wrapTab(1, 3, true), null);
});

test('focus sitting outside the controls enters at the near end', () => {
  assert.equal(wrapTab(-1, 3, false), 0);
  assert.equal(wrapTab(-1, 3, true), 2);
});

test('a single control keeps focus', () => {
  assert.equal(wrapTab(0, 1, false), 0);
  assert.equal(wrapTab(0, 1, true), 0);
});

test('focus returns past openers that no longer exist', () => {
  // Settings opened from the gear, then replaced by the library: by the time
  // the library closes, the button that opened it went away with Settings.
  const gear = { isConnected: true };
  const buttonInSettings = { isConnected: false };
  assert.equal(firstConnected([buttonInSettings, gear]), gear);
  assert.equal(firstConnected([buttonInSettings]), undefined);
});
