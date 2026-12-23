import test from 'node:test';
import assert from 'node:assert/strict';
import { profilesUsing, reinsertProfile, reinsertTiles, stripTileType } from './undoRemoval';
import type { Profile } from '../types';
import type { TileInstance, TileType } from './layout';

const tile = (id: string, type: TileType): TileInstance => ({ instanceId: id, type, rect: { x: 0, y: 0, w: 0.2, h: 0.2 }, config: { id } });
const profile = (id: string, land: TileInstance[], port: TileInstance[], phone?: string[]): Profile => ({
  id, name: id, color: '#fff', landscape: { tiles: land }, portrait: { tiles: port },
  ...(phone ? { phone: { tiles: phone.map((p) => ({ instanceId: p, type: 'clock' as const, size: 's' as const })) } } : {}),
});
const start = () => [
  profile('a', [tile('a1', 'viz'), tile('a2', 'clock'), tile('a3', 'notes')], [tile('a4', 'clock')], ['a5']),
  profile('b', [tile('b1', 'notes')], [tile('b2', 'notes')]),
  profile('c', [], [tile('c1', 'clock')]),
];

test('stripTileType then reinsertTiles gives back exactly the original profiles', () => {
  const before = start();
  const { profiles, removed } = stripTileType(before, 'clock');
  assert.ok(profiles.every((p) => [...p.landscape.tiles, ...p.portrait.tiles, ...(p.phone?.tiles ?? [])].every((t) => t.type !== 'clock')));
  assert.equal(removed.length, 4);
  assert.deepEqual(reinsertTiles(profiles, removed), before);
});

test('undo keeps edits made in the meantime', () => {
  const { profiles, removed } = stripTileType(start(), 'clock');
  const edited = profiles.map((p) => p.id === 'a'
    ? { ...p, name: 'renamed', landscape: { tiles: [{ ...p.landscape.tiles[0]!, rect: { x: 0.5, y: 0, w: 0.2, h: 0.2 } }] } } : p);
  const back = reinsertTiles(edited, removed);
  assert.equal(back[0]!.name, 'renamed');
  assert.equal(back[0]!.landscape.tiles[0]!.rect.x, 0.5);
  assert.deepEqual(back[0]!.landscape.tiles.map((t) => t.instanceId), ['a1', 'a2']);
});

test('undo never doubles a tile that is already back, and skips a deleted profile', () => {
  const before = start();
  const { profiles, removed } = stripTileType(before, 'clock');
  const once = reinsertTiles(profiles, removed);
  assert.deepEqual(reinsertTiles(once, removed), once);
  assert.deepEqual(reinsertTiles(profiles.slice(1), removed).map((p) => p.id), ['b', 'c']);
});

test('profilesUsing counts profiles, not tiles', () => {
  assert.equal(profilesUsing(start(), 'clock'), 2);
  assert.equal(profilesUsing(start(), 'notes'), 2);
  assert.equal(profilesUsing(start(), 'sun'), 0);
});

test('reinsertProfile puts a deleted profile back in its place, once', () => {
  const before = start();
  const without = before.filter((p) => p.id !== 'b');
  assert.deepEqual(reinsertProfile(without, before[1]!, 1), before);
  assert.equal(reinsertProfile(before, before[1]!, 1), before);
});
