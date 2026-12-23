import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addTile, defaultSize, fromInstances, hingeGapPx, moveTile, isConfigurable, removeTile, setTileConfig, setTileSize, splitHalves, type PhoneTile,
} from './phoneLayout';
import { seedPhoneProfiles } from '../state/starterProfiles';

const tile = (id: string, size: PhoneTile['size']): PhoneTile => ({ instanceId: id, type: 'clock', size });

test('derives the phone list from a portrait layout in reading order', () => {
  const list = fromInstances([
    { instanceId: 'b', type: 'mixer', rect: { x: 0.5, y: 0.1, w: 0.5, h: 0.3 } },
    { instanceId: 'c', type: 'clock', rect: { x: 0, y: 0.6, w: 1, h: 0.3 }, config: { k: 1 } },
    { instanceId: 'a', type: 'viz', rect: { x: 0, y: 0.1, w: 0.5, h: 0.3 } },
  ]);
  assert.deepEqual(list.map((t) => [t.instanceId, t.size]), [['a', 'l'], ['b', 'l'], ['c', 'l']]);
  assert.deepEqual(list[2]!.config, { k: 1 });
});

test('unknown and bundle tiles default to medium', () => {
  assert.equal(defaultSize('bundle:x'), 'm');
});

test('wide screens split into balanced halves without reordering within a half', () => {
  const [l, r] = splitHalves([tile('1', 'l'), tile('2', 'm'), tile('3', 'm'), tile('4', 's'), tile('5', 's')]);
  assert.deepEqual(l.map((t) => t.instanceId), ['1', '4']);
  assert.deepEqual(r.map((t) => t.instanceId), ['2', '3', '5']);
});

test('move, resize, remove, add', () => {
  const list = [tile('a', 's'), tile('b', 's'), tile('c', 's')];
  assert.deepEqual(moveTile(list, 0, 2).map((t) => t.instanceId), ['b', 'c', 'a']);
  assert.deepEqual(moveTile(list, 2, 0).map((t) => t.instanceId), ['c', 'a', 'b']);
  assert.equal(moveTile(list, 1, 1), list);
  assert.equal(setTileSize(list, 'b', 'l')[1]!.size, 'l');
  assert.deepEqual(removeTile(list, 'b').map((t) => t.instanceId), ['a', 'c']);
  assert.equal(addTile(list, { instanceId: 'd', type: 'viz' }).at(-1)!.size, 'l');
});

test('a setting changed on the phone is kept on the phone tile', () => {
  const [profile] = seedPhoneProfiles({ w: 390, h: 844 });
  const { tiles } = profile!.phone!;
  const id = tiles[1]!.instanceId;
  const next = { ...profile!, phone: { tiles: setTileConfig(tiles, id, { region: 'uk' }) } };
  const reloaded = JSON.parse(JSON.stringify(next)) as typeof next;
  assert.deepEqual(reloaded.phone.tiles[1], { ...tiles[1], config: { region: 'uk' } });
  assert.deepEqual(reloaded.phone.tiles.filter((t) => t.config), [reloaded.phone.tiles[1]]);
});

test('tiles that are set up in edit mode can be opened for it', () => {
  assert.equal(isConfigurable('streamDeck'), true);
  assert.equal(isConfigurable('bundle:x'), true);
  assert.equal(isConfigurable('clock'), false);
});

test('hinge gap only for two side-by-side segments', () => {
  assert.equal(hingeGapPx(null), 0);
  assert.equal(hingeGapPx([{ left: 0, right: 540, top: 0, bottom: 720 }]), 0);
  assert.equal(hingeGapPx([{ left: 0, right: 540, top: 0, bottom: 720 }, { left: 574, right: 1114, top: 0, bottom: 720 }]), 34);
  assert.equal(hingeGapPx([{ left: 0, right: 540, top: 0, bottom: 360 }, { left: 0, right: 540, top: 400, bottom: 720 }]), 0);
});
