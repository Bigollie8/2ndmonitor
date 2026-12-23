import test from 'node:test';
import assert from 'node:assert/strict';
import { usePlanFor, type UseContext } from './useItem';
import type { CatalogItem } from './catalog';
import type { TileEntry } from '../tiles/tileRegistry';

const item = (o: Partial<CatalogItem>): CatalogItem => ({
  key: 'tile:x', kind: 'tile', id: 'x', name: 'X', description: '', category: 'weather',
  source: 'bundle', installed: true, installedVersion: '1.0.0', availableVersion: '1.0.0',
  updateAvailable: false, permissions: [], needsSetup: false, downloads: 0, brokenReason: null,
  removed: false, hasPreview: false, rating: null,
  summary: null, tags: [], icon: null, changelog: null, minAppVersion: null,
  featured: false, approvedAt: null, mediaCount: 0, authorDisplay: null, authorHandle: null, ...o,
});
const entry = (type: string, multiInstance = false) =>
  ({ type, meta: { multiInstance }, source: 'bundle' }) as unknown as TileEntry;
const ctx = (o: Partial<UseContext> = {}): UseContext => ({
  vizMode: 'milkdrop', vizStyles: [{ id: 'milkdrop' }, { id: 'bundle:aurora' }],
  tileCatalog: [entry('bundle:x')], placed: ['viz'], ...o,
});

test('an installed visualizer resolves to its bundle: mode, an engine to its bare id', () => {
  const viz = (id: string) => usePlanFor(item({ kind: 'visualizer', id }), ctx());
  assert.deepEqual(viz('aurora'), { kind: 'viz', label: 'Use now', mode: 'bundle:aurora' });
  assert.deepEqual(viz('milkdrop'), { kind: 'viz', label: 'Show on dashboard', mode: 'milkdrop' });
});

test('the selected style with no visualizer tile on screen still offers Use', () => {
  const p = usePlanFor(item({ kind: 'visualizer', id: 'milkdrop' }), ctx({ placed: [] }));
  assert.equal(p?.label, 'Use now');
});

test('nothing is offered until the dashboard knows the new content', () => {
  assert.equal(usePlanFor(item({ kind: 'visualizer', id: 'brand-new' }), ctx()), null);
  assert.equal(usePlanFor(item({ id: 'brand-new' }), ctx()), null);
});

test('a placed single-instance tile is shown rather than added twice', () => {
  const placed = ctx({ placed: ['bundle:x'] });
  assert.deepEqual(usePlanFor(item({}), placed), { kind: 'tile', label: 'Show on dashboard', type: 'bundle:x', add: false });
  const multi = ctx({ placed: ['bundle:x'], tileCatalog: [entry('bundle:x', true)] });
  assert.equal((usePlanFor(item({}), multi) as { add: boolean }).add, true);
});

test('a preset needs MilkDrop to be there to play it', () => {
  const preset = item({ kind: 'preset' });
  assert.equal(usePlanFor(preset, ctx())?.kind, 'preset');
  assert.equal(usePlanFor(preset, ctx({ vizStyles: [{ id: 'bundle:aurora' }] })), null);
});

test('broken, removed and uninstalled items offer nothing', () => {
  assert.equal(usePlanFor(item({ brokenReason: 'bad' }), ctx()), null);
  assert.equal(usePlanFor(item({ removed: true }), ctx()), null);
  assert.equal(usePlanFor(item({ installed: false }), ctx()), null);
});
