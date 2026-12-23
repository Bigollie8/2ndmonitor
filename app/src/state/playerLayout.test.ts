import test from 'node:test';
import assert from 'node:assert/strict';
import { playerLayout } from './playerLayout';

const kind = (w: number, h: number) => playerLayout(w, h).kind;

test('the player picks a shape that fits its box', () => {
  assert.equal(kind(210, 89), 'mini');
  assert.equal(kind(500, 60), 'mini');
  assert.equal(kind(400, 150), 'row');
  assert.equal(kind(210, 400), 'stacked');
  assert.equal(kind(198, 224), 'stacked', 'too narrow for a row');
  assert.equal(kind(360, 420), 'stacked');
  assert.equal(kind(700, 400), 'wide');
  assert.equal(kind(600, 700), 'stacked', 'tall, even if there is width to spare');
});

test('as height runs out the meter goes first, then the volume, never the artwork', () => {
  const at = (h: number) => { const { meter, volume } = playerLayout(360, h); return [meter, volume]; };
  assert.deepEqual(at(400), [true, true]);
  assert.deepEqual(at(310), [false, true]);
  assert.deepEqual(at(270), [false, false]);
});

test('nothing is decided before the box is measured', () => {
  assert.equal(kind(0, 0), 'stacked');
});
