import test from 'node:test';
import assert from 'node:assert/strict';
import { indexHasNews, indexFailureOf, describeFailure } from './marketIndex';
import type { IndexBundle } from './catalog';

const b = (id: string, version = '1.0.0', downloads = 0): IndexBundle => ({
  id, version, kind: 'tile', name: id, author: '', permissions: [], sha256: '', size: 0, downloads,
});

test('moved install counts and a different order are not news', () => {
  assert.equal(indexHasNews([b('a'), b('b')], [b('b', '1.0.0', 9), b('a', '1.0.0', 4)]), false);
});

test('a new item, a new version and a withdrawn item are', () => {
  assert.equal(indexHasNews([b('a')], [b('a'), b('b')]), true);
  assert.equal(indexHasNews([b('a')], [b('a', '1.1.0')]), true);
  assert.equal(indexHasNews([b('a'), b('b')], [b('a')]), true);
});

test('what the native side throws is told apart, and anything odd counts as offline', () => {
  for (const kind of ['http', 'signature', 'malformed', 'unreachable'] as const) {
    assert.equal(indexFailureOf({ kind, message: 'm' }), kind);
  }
  for (const odd of ['a string', null, undefined, {}, { kind: 'new' }, new Error('x')]) {
    assert.equal(indexFailureOf(odd), 'unreachable');
  }
});

test('an unknown key offers an update, never a retry that cannot work', () => {
  assert.equal(describeFailure('signature', true).action, 'update');
  // Their own server: updating the app would not change the key they typed.
  assert.equal(describeFailure('signature', false).action, null);
  for (const f of ['unreachable', 'http', 'malformed'] as const) {
    assert.equal(describeFailure(f, true).action, 'retry');
  }
});
