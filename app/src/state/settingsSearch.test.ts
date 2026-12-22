import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SETTINGS_KEYWORDS, searchSettings } from './settingsSearch';

// The real rows, read from the source: rendering SettingsWindow needs a DOM.
const source = readFileSync(new URL('../components/settings.tsx', import.meta.url), 'utf8');
const rowIds = [...source.matchAll(/\bid: '([a-z-]+)', label: '((?:[^'\\]|\\.)+)'/g)].map((m) => ({ id: m[1]!, label: m[2]! }));
const real = [{ id: 'all', title: 'Settings', rows: rowIds }];
const top = (query: string) => searchSettings(real, query)[0]?.rows[0]?.id ?? null;

test('every keyword entry names a row that exists, and every row has keywords', () => {
  const ids = new Set(rowIds.map((r) => r.id));
  assert.ok(ids.size > 30, `parsed ${ids.size} rows`);
  assert.deepEqual(Object.keys(SETTINGS_KEYWORDS).filter((id) => !ids.has(id)), []);
  assert.deepEqual([...ids].filter((id) => !SETTINGS_KEYWORDS[id]), []);
});

test('the searches that used to find nothing', () => {
  assert.equal(top('spotify'), 'account-spotify');
  assert.equal(top('fullscreen'), 'appearance-fullscreen');
  assert.equal(top('full screen'), 'appearance-fullscreen');
  assert.equal(top('24 hour'), 'appearance-clock-format');
  assert.equal(top('24h'), 'appearance-clock-format');
  assert.equal(top('privacy'), 'appearance-streamer');
  assert.equal(top('celsius'), 'weather-temp-unit');
  assert.equal(top('boot'), 'system-autostart');
  assert.equal(top('how do I turn off the tray'), 'system-tray');
});

const panes = [
  { id: 'a', title: 'Alpha', rows: [{ id: 'x', label: 'Volume', hint: 'mentions glass once' }] },
  { id: 'b', title: 'Beta', rows: [{ id: 'y', label: 'Glass strength' }, { id: 'z', label: 'Liquid glass', hint: 'blur' }] },
];

test('a label match outranks a hint match, across and within panes', () => {
  assert.deepEqual(searchSettings(panes, 'glass').map((g) => g.pane.id), ['b', 'a']);
  assert.deepEqual(searchSettings(panes, 'blur glass')[0]!.rows.map((r) => r.id), ['z']);
});

test('every word must match, in any order', () => {
  assert.deepEqual(searchSettings(panes, 'strength glass')[0]!.rows.map((r) => r.id), ['y']);
  assert.deepEqual(searchSettings(panes, 'glass banana'), []);
});

test('a category name finds its rows; an empty query finds nothing', () => {
  assert.deepEqual(searchSettings(panes, 'beta')[0]!.rows.map((r) => r.id), ['y', 'z']);
  assert.deepEqual(searchSettings(panes, '  '), []);
});
