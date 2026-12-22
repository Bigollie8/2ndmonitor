import test from 'node:test';
import assert from 'node:assert/strict';
import { restartDelay } from './contextLoss';

test('repeated losses back off, then stop', () => {
  const losses: number[] = [];
  assert.deepEqual([0, 2_000, 8_000, 40_000].map((t) => restartDelay(losses, t)), [1_000, 5_000, 30_000, null]);
});

test('an occasional loss over a long session always restarts quickly', () => {
  const losses: number[] = [];
  for (let day = 0; day < 10; day++) assert.equal(restartDelay(losses, day * 86_400_000), 1_000);
});
