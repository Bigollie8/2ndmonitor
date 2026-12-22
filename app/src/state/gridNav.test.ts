import test from 'node:test';
import assert from 'node:assert/strict';
import { nextInGrid } from './gridNav';

// 0 1 2
// 3 4        (short last row)
// 5 6 7      (the next section)
const boxes = [[0, 0], [100, 0], [200, 0], [0, 100], [100, 98], [0, 250], [100, 250], [200, 250]]
  .map(([left, top]) => ({ left: left!, top: top! }));

test('left and right walk through every card in order', () => {
  assert.equal(nextInGrid(boxes, 2, 'ArrowRight'), 3);
  assert.equal(nextInGrid(boxes, 3, 'ArrowLeft'), 2);
  assert.equal(nextInGrid(boxes, 0, 'ArrowLeft'), null);
  assert.equal(nextInGrid(boxes, 7, 'ArrowRight'), null);
});

test('up and down go one row, to the nearest column', () => {
  assert.equal(nextInGrid(boxes, 0, 'ArrowDown'), 3);
  assert.equal(nextInGrid(boxes, 1, 'ArrowDown'), 4, 'a card lifted by hover is still in its row');
  assert.equal(nextInGrid(boxes, 2, 'ArrowDown'), 4, 'nothing right below: the closest one');
  assert.equal(nextInGrid(boxes, 4, 'ArrowDown'), 6, 'into the next section');
  assert.equal(nextInGrid(boxes, 7, 'ArrowUp'), 4);
  assert.equal(nextInGrid(boxes, 6, 'ArrowDown'), null);
});

test('other keys do nothing', () => {
  assert.equal(nextInGrid(boxes, 0, 'Enter'), null);
  assert.equal(nextInGrid(boxes, -1, 'ArrowDown'), null);
});
