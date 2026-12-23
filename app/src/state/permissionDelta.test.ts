import test from 'node:test';
import assert from 'node:assert/strict';
import { effectivePermissions, permissionDelta, planUpdates } from './permissionDelta';
import { mergeCatalog, type CatalogItem, type IndexBundle } from './catalog';
import type { InstalledTileFolder } from '../tiles/tileRegistry';

test('an update that asks for nothing new has an empty delta', () => {
  assert.deepEqual(permissionDelta(['net:a.com', 'secret:k'], ['net:a.com']).added, []);
});

test('a changed host is a new permission, and a held credential is called out', () => {
  const d = permissionDelta(['net:a.com', 'secret:k'], ['net:b.com', 'secret:k']);
  assert.deepEqual(d.added, ['net:b.com']);
  assert.match(d.warning ?? '', /b\.com/);
  assert.equal(permissionDelta(['net:a.com'], ['net:a.com', 'net:b.com']).warning, null);
});

test('unknown installed permissions means everything is asked about', () => {
  assert.deepEqual(permissionDelta(null, ['net:a.com']).added, ['net:a.com']);
  assert.deepEqual(permissionDelta(undefined, []).added, []);
});

test('runtime permissions are declared AND approved, with old installs exempt', () => {
  assert.deepEqual(effectivePermissions(['net:a.com', 'net:b.com'], ['net:a.com', 'net:c.com']), ['net:a.com']);
  assert.deepEqual(effectivePermissions(['net:a.com'], []), []);
  assert.deepEqual(effectivePermissions(['net:a.com'], null), ['net:a.com']);
});

const folder = (id: string, permissions: string[] | null): InstalledTileFolder => ({
  id, name: id, author: null, version: '1.0.0', api: 1,
  manifest_error: null, source: 'marketplace', permissions,
});
const bundle = (id: string, permissions: string[], extra: Partial<IndexBundle> = {}): IndexBundle => ({
  id, version: '1.1.0', kind: 'tile', name: id, author: 'a', permissions,
  sha256: '', size: 0, downloads: 0, ...extra,
});

test('planUpdates holds back only what gained permissions, through the real merge', () => {
  const index = [
    bundle('same', ['net:a.com']),
    bundle('grew', ['net:a.com', 'secret:k']),
    bundle('unknown', ['net:a.com']),
    bundle('too-new', [], { minAppVersion: '99.0.0' }),
  ];
  const items: CatalogItem[] = mergeCatalog({
    tileMeta: {} as never, vizStyles: [], installedViz: [], installedPresets: [],
    installedTiles: [
      folder('same', ['net:a.com']), folder('grew', ['net:a.com']),
      folder('unknown', null), folder('too-new', []),
    ],
    index, removed: [], needsSetup: [], ratings: {},
  });
  const plan = planUpdates(items, new Map(index.map((b) => [`tile:${b.id}`, b])), '1.0.0');
  assert.deepEqual(plan.quiet.map((e) => e.item.id), ['same']);
  assert.deepEqual(plan.needsOk.map((e) => [e.item.id, e.delta.added]), [
    ['grew', ['secret:k']], ['unknown', ['net:a.com']],
  ]);
});
