import { test } from 'node:test';
import assert from 'node:assert/strict';

import { filterPalette, pushRecent, type PaletteItem } from './palette';

const item = (id: string, group: PaletteItem['group'], label: string, keywords?: string): PaletteItem =>
  ({ id, group, label, keywords, run: () => {} });

const items = [
  item('a:edit', 'Actions', 'Edit layout'),
  item('a:full', 'Actions', 'Fullscreen'),
  item('p:game', 'Profiles', 'Gaming'),
  item('v:bars', 'Visualizers', 'Bars'),
  item('v:radial', 'Visualizers', 'Radial bars'),
  item('t:radar', 'Tiles', 'Weather radar', 'rain precipitation map'),
  item('s:tray', 'Settings', 'Close to tray', 'quit exit minimize'),
];
const ids = (query: string, recent: string[] = []) => filterPalette(items, query, recent).flatMap((g) => g.items.map((i) => i.id));

test('filterPalette: with nothing typed, recent picks lead and only actions and profiles are listed', () => {
  assert.deepEqual(ids(''), ['a:edit', 'a:full', 'p:game']);
  const groups = filterPalette(items, '  ', ['v:bars', 'gone', 'a:full']);
  assert.deepEqual(groups.map((g) => g.title), ['Recent', 'Actions', 'Profiles']);
  assert.deepEqual(groups[0]!.items.map((i) => i.id), ['v:bars', 'a:full']);
  // Not listed twice.
  assert.deepEqual(groups[1]!.items.map((i) => i.id), ['a:edit']);
});

test('filterPalette: every word must match, and the start of a name beats the middle, which beats a keyword', () => {
  assert.deepEqual(ids('bars'), ['v:bars', 'v:radial']);
  assert.deepEqual(ids('rad'), ['v:radial', 't:radar']);
  assert.deepEqual(ids('rain'), ['t:radar']);
  assert.deepEqual(ids('weather map'), ['t:radar']);
  assert.deepEqual(ids('weather quit'), []);
});

test('filterPalette: the group with the best match comes first; recent use breaks ties', () => {
  assert.equal(filterPalette(items, 'gam', [])[0]!.title, 'Profiles');
  const two = [item('v:one', 'Visualizers', 'Wave one'), item('v:two', 'Visualizers', 'Wave two')];
  assert.deepEqual(filterPalette(two, 'wave', ['v:two'])[0]!.items.map((i) => i.id), ['v:two', 'v:one']);
});

test('filterPalette: a long group is cut, so the others stay in reach', () => {
  const many = [...Array.from({ length: 40 }, (_, i) => item(`v:${i}`, 'Visualizers', `Star ${i}`)), item('a:s', 'Actions', 'A star')];
  const groups = filterPalette(many, 'star', []);
  assert.ok(groups[0]!.items.length <= 8);
  assert.equal(groups[1]!.title, 'Actions');
});

test('pushRecent: newest first, once each, bounded', () => {
  assert.deepEqual(pushRecent(['a', 'b'], 'b'), ['b', 'a']);
  assert.equal(pushRecent(Array.from({ length: 30 }, (_, i) => `${i}`), 'x').length, 12);
});
