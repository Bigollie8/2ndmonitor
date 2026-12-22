import test from 'node:test';
import assert from 'node:assert/strict';
import { busiestMetric, loadColor, numberSteps, sysmonLayout } from './sysmonView';

test('the system monitor picks a layout for its box', () => {
  assert.equal(sysmonLayout(190, 98), 'focus');
  assert.equal(sysmonLayout(400, 90), 'row');
  assert.equal(sysmonLayout(900, 150), 'row');
  assert.equal(sysmonLayout(190, 400), 'grid');
  assert.equal(sysmonLayout(370, 300), 'grid');
  assert.equal(sysmonLayout(800, 400), 'panels');
  assert.equal(sysmonLayout(0, 0), 'row', 'not measured yet');
});

test('the small tile shows what is busy without flickering between two close loads', () => {
  assert.equal(busiestMetric({ cpu: 0.1, ram: 0.6, gpu: 0.05 }, 'cpu'), 'cpu', 'memory in use is not news');
  assert.equal(busiestMetric({ cpu: 0.1, ram: 0.93, gpu: 0.05 }, 'cpu'), 'ram');
  assert.equal(busiestMetric({ cpu: 0.4, ram: 0.6, gpu: 0.45 }, 'cpu'), 'cpu');
  assert.equal(busiestMetric({ cpu: 0.4, ram: 0.6, gpu: 0.45 }, 'gpu'), 'gpu');
  assert.equal(busiestMetric({ cpu: 0.2, ram: 0.6, gpu: 0.9 }, 'cpu'), 'gpu');
  assert.equal(busiestMetric({ cpu: 0.1, ram: 0.5, gpu: 0.02 }, 'ram'), 'cpu', 'memory gives the spot back');
});

test('high load turns amber, then red', () => {
  assert.equal(loadColor(0.5), null);
  assert.equal(loadColor(0.88), '#fbbf24');
  assert.equal(loadColor(0.97), '#ef4444');
});

test('only a real jump is counted through, and it ends on the exact text', () => {
  assert.deepEqual(numberSteps('40%', '42%'), []);
  const steps = numberSteps('10%', '60%');
  assert.equal(steps.at(-1), '60%');
  assert.ok(steps.length > 2 && steps.length <= 6);
  assert.deepEqual(steps.map(parseFloat), [...steps.map(parseFloat)].sort((a, b) => a - b));
  assert.ok(steps.every((s) => /^\d+%$/.test(s)));
  assert.deepEqual(numberSteps('—', '60%'), []);
  assert.deepEqual(numberSteps('↓900 KB', '↓1.2 MB'), [], 'a change of unit is not a distance');
});
