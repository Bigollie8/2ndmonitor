import test from 'node:test';
import assert from 'node:assert/strict';
import { paneArrowStep } from './paneKeys';

const free = { handled: false, insidePane: false, columns: 4 };

test('arrows walk the list beside the open item', () => {
  assert.deepEqual(
    ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter'].map((k) => paneArrowStep(k, free)),
    [1, -1, 4, -4, 0],
  );
});

test('a key the picture gallery already used does not also change the item', () => {
  assert.equal(paneArrowStep('ArrowRight', { ...free, handled: true }), 0);
});

test('arrows pressed inside the open item stay with it', () => {
  for (const k of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
    assert.equal(paneArrowStep(k, { ...free, insidePane: true }), 0);
  }
});

test('up and down do nothing beside a list that is not a grid', () => {
  assert.equal(paneArrowStep('ArrowDown', { ...free, columns: 0 }), 0);
  assert.equal(paneArrowStep('ArrowUp', { ...free, columns: 0 }), 0);
});
