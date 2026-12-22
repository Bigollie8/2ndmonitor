import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearOf } from './nativeView';

const CHILL = { left: 0, top: 90, width: 1920, height: 958 };
const CARD = { left: 680, top: 860, width: 560, height: 164 };

test('the browser gives up the strip behind the card and keeps the rest', () => {
  assert.deepEqual(clearOf(CHILL, CARD), { ...CHILL, height: 762 });
});

test('a tile the alert does not touch keeps its exact rect', () => {
  assert.equal(clearOf(CHILL, null), CHILL);
  const top = { ...CHILL, height: 500 };
  assert.equal(clearOf(top, CARD), top);
});

test('a card at one side leaves the other side', () => {
  const low = { left: 600, top: 800, width: 1200, height: 240 };
  assert.deepEqual(clearOf(low, CARD), { ...low, left: 1248, width: 552 });
});

test('too little left to watch: nothing', () => {
  assert.equal(clearOf({ left: 700, top: 800, width: 500, height: 240 }, CARD), null);
});
