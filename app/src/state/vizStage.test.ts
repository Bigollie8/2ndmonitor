import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stageFor, stageFaded, stagePainted, steadyStage } from './vizStage';

const bars = steadyStage('bars');

test('the old style stays until the new one has drawn, then they trade places', () => {
  const loading = stageFor(bars, 'silk', true);
  assert.deepEqual(loading, { current: 'bars', incoming: 'silk', fading: false });
  const fading = stagePainted(loading, 'silk');
  assert.deepEqual(fading, { current: 'bars', incoming: 'silk', fading: true });
  assert.deepEqual(stageFaded(fading), steadyStage('silk'));
});

test('skipping through styles replaces the one on its way in, never adding a third', () => {
  const second = stageFor(stageFor(bars, 'silk', true), 'smoke', true);
  assert.deepEqual(second, { current: 'bars', incoming: 'smoke', fading: false });
  // Mid-fade the newer picture is the better one to fade from.
  const midFade = stagePainted(stageFor(bars, 'silk', true), 'silk');
  assert.deepEqual(stageFor(midFade, 'smoke', true), { current: 'silk', incoming: 'smoke', fading: false });
});

test('a late first frame from a replaced style changes nothing', () => {
  const stage = stageFor(stageFor(bars, 'silk', true), 'smoke', true);
  assert.equal(stagePainted(stage, 'silk'), stage);
});

test('going back to the old style just drops the new one', () => {
  assert.deepEqual(stageFor(stageFor(bars, 'silk', true), 'bars', true), bars);
});

test('without a fade it is a plain swap', () => {
  assert.deepEqual(stageFor(bars, 'silk', false), steadyStage('silk'));
});

test('an unchanged target keeps the same object, so a render cannot loop', () => {
  const loading = stageFor(bars, 'silk', true);
  assert.equal(stageFor(bars, 'bars', true), bars);
  assert.equal(stageFor(loading, 'silk', false), loading);
});
