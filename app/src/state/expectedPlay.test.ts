import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPECT_MS, shownPlaying, type ExpectedPlay } from './expectedPlay';

const pressedPause: ExpectedPlay = { playing: false, until: 1000 + EXPECT_MS };

test('a press shows at once, over a report that has not caught up', () => {
  assert.equal(shownPlaying(true, pressedPause, 1000), false);
  assert.equal(shownPlaying(true, pressedPause, 3500), false);
});

test('it outlasts two of the 2 s playback reports, then the truth wins', () => {
  assert.ok(EXPECT_MS > 4000);
  assert.equal(shownPlaying(true, pressedPause, 1000 + EXPECT_MS), true);
});

test('without a press the report is shown as is', () => {
  assert.equal(shownPlaying(true, null, 0), true);
  assert.equal(shownPlaying(false, null, 0), false);
});
