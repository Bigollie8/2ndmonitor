import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../types';
import { mergeTweaks } from './useTweaks';
import { migrateImport, planImport, storedProblem } from './settingsImport';
import { buildProfileExport, buildSetupExport } from './profileIO';
import { migratePresence } from './richPresence';
import { seedStarterProfiles } from './starterProfiles';

const tile = (instanceId: string) => ({ instanceId, type: 'viz' as const, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } });
const profile = (id: string): Profile => ({
  id, name: id.toUpperCase(), color: '#112233', landscape: { tiles: [tile(`${id}-l`)] }, portrait: { tiles: [] },
});
const current = () => ({
  profiles: [profile('mine'), profile('other')],
  activeProfileId: 'other',
  todos: [{ id: 't', text: 'keep me', done: false, createdAt: 1 }],
  clockFormat: 'system',
  weatherLocation: { label: 'X', lat: 1, lon: 2 },
  videoCurrentUrl: null as string | null,
  pileRepaired: true,
});

/** What App's migrateTweaks does to a payload without profiles: treats it as a
 *  first launch and fills it with starter content. */
const seeding = (loaded: Record<string, unknown>) => {
  if (!Array.isArray(loaded.profiles) || !loaded.profiles.length) {
    const first = !loaded.todos && !loaded.layout;
    loaded.profiles = seedStarterProfiles();
    loaded.activeProfileId = (loaded.profiles as Profile[])[0]!.id;
    delete loaded.layout;
    if (first) loaded.todos = [{ id: 'demo', text: 'demo', done: false, createdAt: 0 }];
  }
  loaded.pileRepaired = true;
  return loaded;
};

test('a partial file leaves profiles, the active profile and to-dos untouched', () => {
  const now = current();
  const plan = planImport({ clockFormat: '24h' }, now, seeding);
  assert.equal(plan.kind, 'settings');
  if (plan.kind !== 'settings') return;
  assert.deepEqual(plan.values, { clockFormat: '24h' });
  const after = mergeTweaks(now, migrateImport(plan.values, seeding));
  assert.equal(after.profiles, now.profiles);
  assert.equal(after.todos, now.todos);
  assert.equal(after.activeProfileId, 'other');
  assert.equal(after.clockFormat, '24h');
  assert.match(plan.summary[2]!, /1 other setting\./);
});

test('flags and an active id without profiles cannot travel alone', () => {
  assert.deepEqual(migrateImport({ activeProfileId: 'gone', tile_array_migration_v1: true, profiles: [], uiScale: 1 }, seeding), { uiScale: 1 });
});

test('a full export replaces profiles and to-dos, and says so', () => {
  const file = { ...current(), profiles: [profile('new')], activeProfileId: 'new', todos: [] };
  const plan = planImport(file, current(), seeding);
  assert.ok(plan.kind === 'settings');
  assert.deepEqual((plan.values.profiles as Profile[]).map((p) => p.id), ['new']);
  assert.deepEqual(plan.values.todos, []);
  assert.match(plan.summary[0]!, /Replaces your 2 profiles \(MINE, OTHER\) with 1 from the file \(NEW\)/);
});

test('an active id the file does not contain falls back to its first profile', () => {
  const out = migrateImport({ profiles: [profile('a'), profile('b')], activeProfileId: 'gone' }, seeding);
  assert.equal(out.activeProfileId, 'a');
});

test('a legacy pre-profile layout still imports, without demo to-dos', () => {
  const out = migrateImport({ layout: { viz: { x: 0, y: 0, w: 9, h: 9 } } }, seeding);
  assert.equal((out.profiles as Profile[]).length, 3);
  assert.equal('todos' in out, false);
});

test('profile and setup files are recognised instead of merged as settings', () => {
  const p = planImport(buildProfileExport(profile('mine')), current(), seeding);
  assert.ok(p.kind === 'profile');
  assert.equal(p.profile.name, 'MINE');
  const s = planImport(buildSetupExport('desk', 'landscape', [tile('a')]), current(), seeding);
  assert.ok(s.kind === 'setup');
  assert.equal(s.setup.tiles.length, 1);
  assert.equal(planImport({ kind: 'something-else', profiles: [] }, current(), seeding).kind, 'error');
});

test('damaged profiles and to-dos are refused', () => {
  const broken = [
    { ...profile('x'), portrait: undefined },
    { ...profile('x'), landscape: { tiles: [{ ...tile('a'), rect: { x: 0, y: 0, w: null, h: 1 } }] } },
    { ...profile('x'), landscape: { tiles: [null] } },
    { ...profile('x'), phone: {} },
    null,
  ];
  for (const bad of broken) {
    assert.equal(planImport({ profiles: [profile('ok'), bad] }, current(), (r) => r).kind, 'error');
  }
  assert.equal(planImport({ todos: ['text'] }, current(), seeding).kind, 'error');
  assert.equal(planImport({ profiles: [profile('x')] }, current(), () => { throw new Error('bad'); }).kind, 'error');
});

test('stored settings are refused only for what would crash the dashboard', () => {
  assert.equal(storedProblem({}), null);
  assert.equal(storedProblem({ profiles: [], todos: [] }), null);
  assert.equal(storedProblem(current()), null);
  // An old to-do without a date is refused in an import but has always loaded.
  assert.equal(storedProblem({ todos: [{ id: 't', text: 'old' }] }), null);
  for (const bad of [{ profiles: {} }, { profiles: [null] }, { profiles: [{ ...profile('x'), portrait: {} }] }, { todos: null }, { todos: [null] }]) {
    assert.equal(typeof storedProblem(bad), 'string');
  }
});

test('unknown keys and values of the wrong shape are left out', () => {
  const plan = planImport({ clockFormat: '12h', nonsense: 1, weatherLocation: 'here', profiles: {}, videoCurrentUrl: 'https://x' }, current(), (r) => r);
  assert.ok(plan.kind === 'settings');
  assert.deepEqual(plan.values, { clockFormat: '12h', videoCurrentUrl: 'https://x' });
  for (const junk of [{ nonsense: 1 }, {}, [], 'x', null]) {
    assert.equal(planImport(junk, current(), seeding).kind, 'error');
  }
});

test('a file that says nothing about Discord keeps the answer already given', () => {
  const migrate = (loaded: Record<string, unknown>) => { migratePresence(loaded); return loaded; };
  assert.deepEqual(migrateImport({ clockFormat: '24h' }, migrate), { clockFormat: '24h' });
  // An old export says 'on' without having asked: start from off and ask.
  assert.deepEqual(migrateImport({ discordRichPresence: true }, migrate), { discordRichPresence: false, discordPresenceAsked: false });
});

test('migrateImport does not mutate the payload', () => {
  const raw = { clockFormat: '24h' };
  migrateImport(raw, seeding);
  assert.deepEqual(raw, { clockFormat: '24h' });
});
