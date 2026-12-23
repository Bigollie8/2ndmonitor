import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ICON_PATHS, isIconName } from './iconPaths';

// A bundle's icon is any text its author typed, so it must never be mistaken
// for one of ours by way of an inherited object key.
test('only real icon names count as icons', () => {
  assert.equal(isIconName('bell'), true);
  for (const s of ['◈', 'A', '', 'constructor', 'toString', 'Bell']) assert.equal(isIconName(s), false, s);
});

// Shapes are joined into one path, so a relative first move would be drawn
// from wherever the previous shape ended.
test('every shape in an icon starts at an absolute position', () => {
  for (const [name, d] of Object.entries(ICON_PATHS)) {
    assert.match(d, /^M/, name);
    assert.doesNotMatch(d, /m/, name);
  }
});
