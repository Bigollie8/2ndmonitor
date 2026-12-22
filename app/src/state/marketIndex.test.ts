import test from 'node:test';
import assert from 'node:assert/strict';
import { indexHasNews } from './marketIndex';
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
