import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hidesPrivateText, redactLocation, REDACTED_TEXT } from './streamer';

test('redactLocation: masks when on', () => {
  assert.equal(redactLocation('Knoxville, TN', true), '•••');
  assert.equal(redactLocation('Knoxville, TN', true), REDACTED_TEXT);
});

test('redactLocation: passthrough when off', () => {
  assert.equal(redactLocation('Knoxville, TN', false), 'Knoxville, TN');
  assert.equal(redactLocation('', false), '');
});

test('redactLocation: empty text still masks when on', () => {
  assert.equal(redactLocation('', true), REDACTED_TEXT);
});

test('hidesPrivateText: only while streamer mode is on', () => {
  for (const type of ['discord', 'claude', 'activeWindow', 'notes', 'scratchpad'] as const) {
    assert.equal(hidesPrivateText(type, true), true, type);
    assert.equal(hidesPrivateText(type, false), false, type);
  }
});

test('hidesPrivateText: location tiles mask the place, not their text', () => {
  assert.equal(hidesPrivateText('weatherRadar', true), false);
  assert.equal(hidesPrivateText('clock', true), false);
});
