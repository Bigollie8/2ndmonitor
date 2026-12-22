import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createTileData, KEEP_GONE_MS } from './tileData';
import { planImport } from './settingsImport';
import { flushTweaks, useTweaks } from './useTweaks';

const pad = (instanceId: string) => ({ instanceId, type: 'scratchpad', rect: { x: 0, y: 0, w: 1, h: 1 } });
const profile = (...tiles: object[]) => ({ id: 'p', name: 'P', color: '#fff', landscape: { tiles }, portrait: { tiles: [] } });
const none = () => null;

test('data comes out of the settings object and goes back into the save', () => {
  const store = createTileData(none);
  const raw = { scale: 1, profiles: [profile(pad('a'))], tileData: { a: { type: 'scratchpad', value: 'hi' }, bad: 'junk' } };
  assert.deepEqual(store.take(raw), { scale: 1, profiles: raw.profiles });
  assert.equal(store.get('a'), 'hi');
  assert.deepEqual(store.saved(raw), { tileData: { a: { type: 'scratchpad', value: 'hi' } } });
  // An older backup says nothing about notes, so it does not clear them.
  store.take({ profiles: [] });
  assert.equal(store.get('a'), 'hi');
});

test('old browser storage is adopted for every placed tile, once', () => {
  const old: Record<string, unknown> = { a: 'old a', b: 'old b', c: 'old c' };
  const store = createTileData((t) => old[t.instanceId]);
  const profiles = [{ ...profile(pad('a')), phone: { tiles: [pad('b')] }, layoutCheckpoints: { portrait: { tiles: [pad('c')] } } }];
  store.take({ profiles, tileData: { a: { type: 'scratchpad', value: 'newer' } } });
  assert.deepEqual(['a', 'b', 'c'].map(store.get), ['newer', 'old b', 'old c']);
  // Emptied on purpose stays empty.
  store.set('b', 'scratchpad', '');
  store.take({ profiles });
  assert.equal(store.get('b'), '');
});

test('a removed tile keeps its data for 30 days, and gets it back if it returns', () => {
  const store = createTileData(none);
  store.set('a', 'scratchpad', 'hi');
  assert.equal(store.saved({ profiles: [] }, 1000).tileData!.a!.goneAt, 1000);
  assert.equal(store.saved({ profiles: [] }, 1000 + KEEP_GONE_MS).tileData!.a!.goneAt, 1000);
  assert.deepEqual(store.saved({ profiles: [profile(pad('a'))] }, 2000), { tileData: { a: { type: 'scratchpad', value: 'hi' } } });
  store.saved({ profiles: [] }, 3000);
  assert.deepEqual(store.saved({ profiles: [] }, 3001 + KEEP_GONE_MS), {});
});

test('restoring one profile brings back its notes, and undo returns the current ones', () => {
  const store = createTileData(none);
  const restored = { ...profile(pad('missing'), pad('edited')), phone: { tiles: [pad('phone')] } };
  const now = { profiles: [profile(pad('edited')), { ...profile(pad('other')), id: 'q' }] };
  store.set('edited', 'scratchpad', 'new text');
  store.set('other', 'scratchpad', 'mine');
  const before = { ...now, ...store.saved(now) };
  let redraws = 0;
  store.subscribe(() => { redraws++; });
  store.takeProfile(restored, Object.fromEntries(
    ['missing', 'edited', 'phone', 'other'].map((id) => [id, { type: 'scratchpad', value: `backup ${id}` }]),
  ));
  assert.deepEqual(['missing', 'edited', 'phone', 'other'].map(store.get), ['backup missing', 'backup edited', 'backup phone', 'mine']);
  assert.equal(redraws, 1);
  store.take(before);
  assert.deepEqual(['edited', 'other'].map(store.get), ['new text', 'mine']);
  // A backup from before notes were saved leaves the current text.
  store.takeProfile(restored, undefined);
  assert.equal(store.get('edited'), 'new text');
});

test('an export has the notes on screen, but no settings of installed tiles', () => {
  const store = createTileData(none);
  const values = { profiles: [profile(pad('a'), { ...pad('b'), type: 'bundle:x' })] };
  store.set('a', 'scratchpad', 'hi');
  store.set('b', 'bundle:x', { key: 'maybe secret' });
  store.set('gone', 'scratchpad', 'removed');
  assert.deepEqual(store.exported(values), { tileData: { a: { type: 'scratchpad', value: 'hi' } } });
});

test('a duplicated tile gets a copy of its own', () => {
  const store = createTileData(none);
  const config = { city: 'Oslo' };
  store.set('a', 'bundle:x', config);
  store.copy('a', 'b');
  store.copy('missing', 'c');
  assert.deepEqual(store.get('b'), config);
  assert.notEqual(store.get('b'), config);
  assert.equal(store.get('c'), undefined);
});

test('importing a file brings its notes along and says so', () => {
  const now = { profiles: [profile()] as never[], todos: [], scale: 1 };
  const notes = { a: { type: 'scratchpad', value: 'hi' }, b: { type: 'scratchpad', value: ' ' } };
  const plan = planImport({ scale: 2, tileData: notes }, now);
  assert.equal(plan.kind, 'settings');
  if (plan.kind !== 'settings') return;
  assert.deepEqual(plan.values, { scale: 2, tileData: notes });
  assert.ok(plan.summary.includes('Brings back the text of 1 scratchpad.'), plan.summary.join('\n'));
  assert.ok(plan.summary.includes('Changes 1 other setting.'));
});

test('typing a note saves the file without re-rendering the settings', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };
  const store = createTileData(none);
  const profiles = [profile(pad('a'))];
  const writes: Record<string, unknown>[] = [];
  let renders = 0;
  let state!: ReturnType<typeof useTweaks<{ scale: number; profiles: object[] }>>;
  function Probe() {
    renders++;
    state = useTweaks({ scale: 1, profiles: [] as object[] }, {
      sidecar: store,
      store: { load: async () => ({ profiles, tileData: { a: { type: 'scratchpad', value: 'one' } } }), save: async (v) => { writes.push(v as Record<string, unknown>); } },
    });
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  assert.deepEqual(state[0], { scale: 1, profiles });
  assert.equal(store.get('a'), 'one');
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  const before = renders;
  store.set('a', 'scratchpad', 'two');
  store.set('a', 'scratchpad', 'three');
  await act(async () => { t.mock.timers.tick(500); await settle(); });
  assert.equal(renders, before);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], { scale: 1, profiles, tileData: { a: { type: 'scratchpad', value: 'three' } } });
  // A setting changed while a note waits does not drop the note, or the reverse.
  store.set('a', 'scratchpad', 'four');
  await act(async () => { state[1]('scale', 2); });
  store.set('a', 'scratchpad', 'five');
  await act(async () => { void flushTweaks(); t.mock.timers.tick(0); await settle(); });
  assert.deepEqual(writes[2], { scale: 2, profiles, tileData: { a: { type: 'scratchpad', value: 'five' } } });
  // Undoing an import puts back what the copy taken before it holds.
  const undo = { ...state[0], ...store.saved(state[0]) };
  await act(async () => { state[2]({ tileData: { a: { type: 'scratchpad', value: 'imported' } } }); });
  assert.equal(store.get('a'), 'imported');
  await act(async () => { state[4].restore(undo); });
  assert.equal(store.get('a'), 'five');
  assert.equal('tileData' in state[0], false);
  await act(async () => tree.unmount());
});
