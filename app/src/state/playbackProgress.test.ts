import test from 'node:test';
import assert from 'node:assert/strict';
import { isSeek, playbackFraction, playbackPosition, seekPosition } from './playbackProgress';

const pb = (over = {}) => ({ positionAtSync: 60, duration: 200, playing: true, syncedAt: 1000, ...over });

test('position runs on from the sync point and stops at the end', () => {
  assert.equal(playbackPosition(pb(), 6000), 65);
  assert.equal(playbackPosition(pb({ playing: false }), 6000), 60);
  assert.equal(playbackPosition(pb(), 1_000_000), 200);
  assert.equal(playbackPosition(pb({ duration: 0 }), 1_001_000), 1060, 'unknown length: no ceiling');
});

test('fraction stays within the bar and is 0 without a duration', () => {
  assert.equal(playbackFraction(pb(), 1000), 0.3);
  assert.equal(playbackFraction(pb({ positionAtSync: -5 }), 1000), 0);
  assert.equal(playbackFraction(pb({ duration: 0 }), 1000), 0);
  assert.equal(playbackFraction(null, 1000), 0);
});

test('only a real jump is eased', () => {
  assert.equal(isSeek(0.3, 0.3025, 200), false);
  assert.equal(isSeek(0.3, 0.6, 200), true);
  assert.equal(isSeek(0.9, 0, 200), true);
});

test('a seek lands inside the track, short of its very end', () => {
  assert.equal(seekPosition(100, 200), 100);
  assert.equal(seekPosition(-20, 200), 0);
  assert.equal(seekPosition(500, 200), 199, 'the last second, not a skip to the next song');
  assert.equal(seekPosition(3, 0.5), 0);
});
