import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tileBodyState } from './tileStates';

test('a polling tile shows exactly one state, and old data beats a new error', () => {
  assert.equal(tileBodyState({ data: null, error: null }), 'skeleton');
  assert.equal(tileBodyState({ data: null, error: 'offline' }), 'error');
  assert.equal(tileBodyState({ data: [], error: null }, true), 'empty');
  assert.equal(tileBodyState({ data: [1], error: 'offline' }), 'content');
});
