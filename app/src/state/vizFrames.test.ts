import test from 'node:test';
import assert from 'node:assert/strict';
import { countVizFrame, takeVizFps } from './vizFrames';

test('reports the busiest surface per second and starts over each time', () => {
  const a = {}, b = {};
  for (let i = 0; i < 60; i++) countVizFrame(a);
  for (let i = 0; i < 24; i++) countVizFrame(b);
  assert.equal(takeVizFps(2000), 30);
  assert.equal(takeVizFps(1000), 0);
});
