import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pausedInSafeMode } from './recovery';

test('safe mode pauses add-ons and tiles whose worker is not running, and nothing else', () => {
  for (const type of ['viz', 'bundle:anything', 'mixer', 'musicPlayer', 'spotify', 'sysmon', 'discord'] as const) {
    assert.equal(pausedInSafeMode(type), true, type);
  }
  for (const type of ['clock', 'notes', 'scratchpad', 'weatherRadar'] as const) {
    assert.equal(pausedInSafeMode(type), false, type);
  }
});
