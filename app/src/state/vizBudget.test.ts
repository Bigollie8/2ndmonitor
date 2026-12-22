import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_VIZ_PERF_HINT, VIZ_BUDGETS, getVizBudget, getVizMaxPixels, getVizPerfHint, onVizBudgetChange, setVizBudget,
} from './vizBudget';

test('Balanced leaves 1080p and 1440p monitors alone and limits 4K', () => {
  const { maxPixels } = VIZ_BUDGETS.balanced;
  assert.ok(1920 * 1080 <= maxPixels);
  assert.ok(2560 * 1440 <= maxPixels);
  assert.ok(3840 * 2160 > maxPixels);
});

test('a more careful mode never allows more than a less careful one', () => {
  const cap = (n: number) => n || Infinity;
  const order = [VIZ_BUDGETS.battery, VIZ_BUDGETS.balanced, VIZ_BUDGETS.high, VIZ_BUDGETS.uncapped];
  for (let i = 1; i < order.length; i++) {
    assert.ok(cap(order[i - 1].maxPixels) <= cap(order[i].maxPixels));
    // Says nothing while every budget is 0 (see the last test); it is here for when one is set.
    assert.ok(cap(order[i - 1].budgetMs) <= cap(order[i].budgetMs));
    assert.ok(order[i - 1].minLevel >= order[i].minLevel);
  }
});

test('setting a budget sets both limits, and an unlimited one clears them', () => {
  setVizBudget(VIZ_BUDGETS.battery);
  assert.deepEqual(getVizBudget(), VIZ_BUDGETS.battery);
  assert.equal(getVizMaxPixels(), 2_073_600);
  assert.deepEqual(getVizPerfHint(), { budgetMs: 0, minLevel: 2 }, 'the hint carries no pixel limit');
  setVizBudget(VIZ_BUDGETS.custom);
  assert.equal(getVizMaxPixels(), 0);
  assert.equal(getVizPerfHint(), NO_VIZ_PERF_HINT);
});

test('listeners hear about a change, not about the same budget again', () => {
  setVizBudget(VIZ_BUDGETS.uncapped);
  let calls = 0;
  const off = onVizBudgetChange(() => { calls++; });
  setVizBudget(VIZ_BUDGETS.uncapped);
  assert.equal(calls, 0);
  setVizBudget(VIZ_BUDGETS.high);
  assert.equal(calls, 1);
  off();
  setVizBudget(VIZ_BUDGETS.battery);
  assert.equal(calls, 1);
});

test('no mode sends a GPU-time budget until the governor is known to settle', () => {
  // See the comment on VIZ_BUDGETS. Changing this needs a measurement, not a guess.
  for (const [mode, budget] of Object.entries(VIZ_BUDGETS)) assert.equal(budget.budgetMs, 0, mode);
});
