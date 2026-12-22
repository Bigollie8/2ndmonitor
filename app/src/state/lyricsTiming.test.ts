import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countIn, delayFor, delayLabel, parseDelays, withDelay, withOwnDelay, type LyricDelays } from './lyricsTiming';

const none: LyricDelays = { outputs: {}, songs: {} };

test('a delay belongs to the output it was set on', () => {
  const d = withDelay(none, 'buds', 'a', 0.3);
  assert.equal(delayFor(d, 'buds', 'b'), 0.3);
  assert.equal(delayFor(d, 'speakers', 'a'), 0);
});

test('a song with its own delay starts from the current one and then goes its own way', () => {
  let d = withDelay(none, 'buds', 'a', 0.3);
  d = withOwnDelay(d, 'buds', 'a', true);
  assert.equal(delayFor(d, 'buds', 'a'), 0.3);
  d = withDelay(d, 'buds', 'a', 1);
  assert.equal(delayFor(d, 'buds', 'a'), 1);
  assert.equal(delayFor(d, 'speakers', 'a'), 1);
  assert.equal(delayFor(d, 'buds', 'b'), 0.3);
  assert.equal(delayFor(withOwnDelay(d, 'buds', 'a', false), 'buds', 'a'), 0.3);
});

test('steps of a tenth do not drift, and stop at five seconds', () => {
  let d = none;
  for (let i = 0; i < 3; i++) d = withDelay(d, 'x', null, delayFor(d, 'x', null) + 0.1);
  assert.equal(delayFor(d, 'x', null), 0.3);
  for (let i = 0; i < 3; i++) d = withDelay(d, 'x', null, delayFor(d, 'x', null) - 0.1);
  assert.equal(delayLabel(delayFor(d, 'x', null)), 'In time');
  assert.equal(delayFor(withDelay(d, 'x', null, 99), 'x', null), 5);
});

test('only the latest 200 songs keep a delay', () => {
  let d = none;
  for (let i = 0; i < 205; i++) d = withOwnDelay(d, 'x', `song ${i}`, true);
  assert.equal(Object.keys(d.songs).length, 200);
  assert.ok('song 204' in d.songs && !('song 4' in d.songs));
});

test('damaged storage is no delay', () => {
  assert.deepEqual(parseDelays('{'), none);
  assert.deepEqual(parseDelays(null), none);
  assert.deepEqual(parseDelays('{"outputs":{"a":"x","b":0.2},"songs":3}'), { outputs: { b: 0.2 }, songs: {} });
});

test('the count-in runs over the last three seconds of an intro', () => {
  assert.deepEqual([8, 9.5, 10.5, 11.5, 12].map((p) => countIn(12_000, p)), [0, 3, 2, 1, 0]);
  assert.equal(countIn(2_000, 0), 0, 'the song starts straight away');
  assert.equal(countIn(undefined, 0), 0);
});
