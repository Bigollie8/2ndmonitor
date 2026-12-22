import test from 'node:test';
import assert from 'node:assert/strict';
import { detailActionsFor } from './primaryAction';
import type { CatalogItem } from './catalog';

const item = (o: Partial<CatalogItem> = {}): CatalogItem => ({
  key: 'tile:x', kind: 'tile', id: 'x', name: 'X', description: '', category: 'weather',
  source: 'bundle', installed: true, installedVersion: '1.0.0', availableVersion: '1.0.0',
  updateAvailable: false, permissions: [], needsSetup: false, downloads: 0, brokenReason: null,
  removed: false, hasPreview: false, rating: null,
  summary: null, tags: [], icon: null, changelog: null, minAppVersion: null,
  featured: false, approvedAt: null, mediaCount: 0, authorDisplay: null, authorHandle: null, ...o,
});
const kinds = (i: CatalogItem, o: Partial<Parameters<typeof detailActionsFor>[1]> = {}) =>
  detailActionsFor(i, { appVersion: '1.0.0', busy: false, settling: false, useLabel: null, ...o }).map((a) => a.kind);

test('an installed item with an update leads with the update, not "installed"', () => {
  const i = item({ updateAvailable: true, availableVersion: '1.2.0' });
  assert.deepEqual(kinds(i, { useLabel: 'Use now' }), ['update', 'use']);
  assert.equal(detailActionsFor(i, { appVersion: '1.0.0', busy: false, settling: false, useLabel: null })[0].label, 'Update to v1.2.0');
});

test('an update this app cannot run is not offered', () => {
  assert.deepEqual(kinds(item({ updateAvailable: true, minAppVersion: '9.0.0' }), { useLabel: 'Use now' }), ['use', 'library']);
});

test('setup comes before use, and use before the Library link', () => {
  assert.deepEqual(kinds(item({ needsSetup: true }), { useLabel: 'Add to dashboard' }), ['setup', 'use']);
  assert.deepEqual(kinds(item(), { useLabel: 'Add to dashboard' }), ['use', 'library']);
});

test('while the dashboard catches up the button waits instead of pointing elsewhere', () => {
  assert.deepEqual(kinds(item(), { settling: true }), ['working', 'library']);
  assert.deepEqual(kinds(item(), { settling: true, useLabel: 'Use now' }), ['use', 'library']);
});

test('a layout is added as a profile rather than installed', () => {
  const l = item({ kind: 'layout', installed: false, installedVersion: null });
  assert.equal(detailActionsFor(l, { appVersion: '1.0.0', busy: false, settling: false, useLabel: null })[0].label, 'Add as a new profile');
});

test('not installed: install, or the reason it cannot be', () => {
  const i = { installed: false, installedVersion: null };
  assert.deepEqual(kinds(item(i)), ['install']);
  assert.deepEqual(kinds(item({ ...i, minAppVersion: '9.0.0' })), ['blocked']);
  assert.deepEqual(kinds(item(i), { busy: true }), ['working']);
});
