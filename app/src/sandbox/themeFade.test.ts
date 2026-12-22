import test from 'node:test';
import assert from 'node:assert/strict';
import { createThemeFade, FADE_MS } from './themeFade';

const red = { accent: '#ff6b6b', accent2: '#ffaa00', palette: ['#ff6b6b', '#ffaa00'] };
const blue = { accent: '#6ba8ff', accent2: '#aa88ff', palette: ['#6ba8ff', '#aa88ff'] };

test('colours move over the fade and land exactly on the target', () => {
  const fade = createThemeFade(red);
  assert.equal(fade.at(0), red);
  fade.to(blue, 1000);
  assert.equal(fade.at(1000).accent, red.accent, 'no jump at the start');
  const mid = fade.at(1000 + FADE_MS / 3);
  assert.notEqual(mid.accent, red.accent);
  assert.notEqual(mid.accent, blue.accent);
  assert.match(mid.palette![1]!, /^#[0-9a-f]{6}$/);
  assert.equal(fade.active(1000 + FADE_MS / 3), true);
  assert.equal(fade.at(1000 + FADE_MS), blue, 'the same object, so nothing churns afterwards');
  assert.equal(fade.active(1000 + FADE_MS), false);
});

test('a second change starts from the colour on screen', () => {
  const fade = createThemeFade(red);
  fade.to(blue, 0);
  const shown = fade.at(400).accent;
  fade.to(red, 400);
  assert.equal(fade.at(400).accent, shown);
});

test('the same colours again do not start a fade', () => {
  const fade = createThemeFade(red);
  fade.to({ ...red, palette: [...red.palette] }, 0);
  assert.equal(fade.active(1), false);
});

test('a colour that is not #rrggbb is used as it is, never blended', () => {
  const fade = createThemeFade(red);
  fade.to({ accent: 'red', accent2: '#aa88ff' }, 0);
  assert.equal(fade.at(100).accent, 'red');
});
