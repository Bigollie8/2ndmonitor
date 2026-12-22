import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { flushTweaks, toLoadProblem, useTweaks } from './useTweaks';
import { storedProblem } from './settingsImport';

const settle = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };
type Store = { load: () => Promise<unknown>; save: (value: unknown) => Promise<void> };
async function mount(store: Store, migrate?: (raw: Record<string, unknown>) => Record<string, unknown>) {
  const probe = { state: undefined as unknown as ReturnType<typeof useTweaks<{ name: string }>> };
  function Probe() { probe.state = useTweaks({ name: 'default' }, { store, migrate }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  return { probe, unmount: () => act(async () => tree.unmount()) };
}

test('slow hydration never saves defaults', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: unknown[] = [];
  let resolve!: (value: unknown) => void;
  const { probe, unmount } = await mount({ load: () => new Promise(ok => { resolve = ok; }), save: async v => { writes.push(v); } });
  await act(async () => { t.mock.timers.tick(1000); await settle(); });
  assert.deepEqual(writes, []);
  assert.equal(probe.state[3], false);
  await act(async () => { resolve({ name: 'saved' }); await settle(); });
  assert.equal(probe.state[0].name, 'saved'); assert.equal(probe.state[3], true);
  await unmount();
});

test('a file that is briefly locked is retried without bothering the user', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let loads = 0;
  const { probe, unmount } = await mount({ load: async () => { if (++loads < 3) throw { kind: 'io', path: 'p', reason: 'locked' }; return { name: 'saved' }; }, save: async () => {} });
  assert.equal(probe.state[4].problem, null); assert.equal(probe.state[3], false);
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  await act(async () => { t.mock.timers.tick(1000); await settle(); });
  assert.equal(loads, 3);
  assert.equal(probe.state[0].name, 'saved'); assert.equal(probe.state[4].problem, null);
  await unmount();
});

test('a file that stays unreadable pauses saving, never hydrates, and Retry recovers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: unknown[] = [];
  let locked = true;
  const { probe, unmount } = await mount({ load: async () => { if (locked) throw new Error('unreadable'); return { name: 'saved' }; }, save: async v => { writes.push(v); } });
  for (const ms of [300, 1000, 2500]) await act(async () => { t.mock.timers.tick(ms); await settle(); });
  assert.deepEqual(probe.state[4].problem, { kind: 'io', path: '', reason: 'unreadable' });
  assert.equal(probe.state[3], false);
  await act(async () => { probe.state[1]('name', 'edited'); });
  await act(async () => { t.mock.timers.tick(1000); await settle(); });
  assert.deepEqual(writes, []);
  locked = false;
  await act(async () => { probe.state[4].retry(); await settle(); });
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  assert.equal(probe.state[4].problem, null); assert.equal(probe.state[3], true);
  assert.deepEqual(writes, [{ name: 'saved' }]);
  await unmount();
});

test('a damaged file is reported at once and saving resumes only after a recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: unknown[] = [];
  let loads = 0;
  const { probe, unmount } = await mount({ load: async () => { loads++; throw { kind: 'corrupt', path: 'C:/x/tweaks.json', reason: 'EOF' }; }, save: async v => { writes.push(v); } });
  assert.equal(loads, 1);
  assert.deepEqual(probe.state[4].problem, { kind: 'corrupt', path: 'C:/x/tweaks.json', reason: 'EOF' });
  assert.equal(probe.state[3], false);
  await act(async () => { probe.state[4].restore({ name: 'from backup' }); });
  assert.equal(probe.state[4].problem, null); assert.equal(probe.state[3], true);
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  assert.deepEqual(writes, [{ name: 'from backup' }]);
  await act(async () => { probe.state[4].restore(null); });
  assert.equal(probe.state[0].name, 'default');
  await unmount();
});

test('contents that break the migration or fail validation are damage, not a read failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const migrate = (raw: Record<string, unknown>) => {
    for (const p of raw.profiles as { landscape: unknown }[]) void p.landscape;
    return raw;
  };
  const cases: [unknown, RegExp][] = [
    [[null], /Cannot read properties of null/],
    [[{ id: 'a', name: 'A', landscape: {}, portrait: { tiles: [] } }], /landscape layout/],
  ];
  for (const [profiles, reason] of cases) {
    let loads = 0;
    const writes: unknown[] = [];
    let state!: ReturnType<typeof useTweaks<{ profiles: unknown[] }>>;
    const store = { load: async () => { loads++; return { profiles }; }, save: async (v: unknown) => { writes.push(v); } };
    function Probe() { state = useTweaks({ profiles: [] as unknown[] }, { store, migrate, validate: storedProblem }); return null; }
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe)); await settle(); });
    assert.equal(loads, 1);
    assert.equal(state[3], false);
    assert.equal(state[4].problem?.kind, 'corrupt');
    assert.equal(state[4].problem?.rejected, true);
    assert.match(state[4].problem!.reason, reason);
    assert.deepEqual(state[0].profiles, []);
    await act(async () => { t.mock.timers.tick(1000); await settle(); });
    assert.deepEqual(writes, []);
    await act(async () => tree.unmount());
  }
});

test('load problems: damage is told apart from anything that may pass', () => {
  assert.equal(toLoadProblem(new SyntaxError('Unexpected end')).kind, 'corrupt');
  assert.equal(toLoadProblem('parse: EOF while parsing').kind, 'corrupt');
  assert.equal(toLoadProblem('Saved settings must be a JSON object').kind, 'corrupt');
  assert.equal(toLoadProblem('phone link lost').kind, 'io');
  assert.equal(toLoadProblem({ kind: 'other' }).kind, 'io');
});

test('flushTweaks writes a pending edit at once and waits for it; nothing pending writes nothing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: string[] = [];
  let finish!: () => void;
  const store = { load: async () => ({ name: 'saved' }), save: async (value: unknown) => {
    await new Promise<void>(r => { finish = r; });
    writes.push((value as { name: string }).name);
  } };
  let state!: ReturnType<typeof useTweaks<{ name: string }>>;
  function Probe() { state = useTweaks({ name: 'default' }, { store }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  await act(async () => { t.mock.timers.tick(300); await settle(); finish(); await settle(); });
  assert.deepEqual(writes, ['saved']);
  await act(async () => state[1]('name', 'last'));
  let done = false;
  await act(async () => { void flushTweaks().then(() => { done = true; }); t.mock.timers.tick(0); await settle(); });
  assert.equal(done, false, 'waits for the write');
  await act(async () => { finish(); await settle(); });
  assert.equal(done, true);
  assert.deepEqual(writes, ['saved', 'last']);
  done = false;
  await act(async () => { void flushTweaks().then(() => { done = true; }); t.mock.timers.tick(0); await settle(); t.mock.timers.tick(1000); await settle(); });
  assert.equal(done, true);
  assert.deepEqual(writes, ['saved', 'last']);
  await act(async () => tree.unmount());
});
test('serialized saves preserve newest edit and expose recoverable save errors', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: () => void;
  const writes: string[] = [];
  let fail = false;
  const store = { load: async () => ({ name: 'saved' }), save: async (value: unknown) => {
    if (fail) throw new Error('disk full');
    writes.push((value as { name: string }).name);
    if (writes.length === 1) await new Promise<void>(r => { finish = r; });
  } };
  let state!: ReturnType<typeof useTweaks<{ name: string }>>;
  function Probe() { state = useTweaks({ name: 'default' }, { store }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  await act(async () => state[1]('name', 'newest'));
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  assert.deepEqual(writes, ['saved']);
  await act(async () => { finish(); await settle(); });
  assert.deepEqual(writes, ['saved', 'newest']);
  fail = true;
  await act(async () => state[1]('name', 'retry-me'));
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  assert.match(state[4].error!, /disk full/);
  fail = false;
  await act(async () => state[4].retry());
  await act(async () => { t.mock.timers.tick(300); await settle(); });
  assert.equal(writes.at(-1), 'retry-me'); assert.equal(state[4].error, null);
  await act(async () => tree.unmount());
});

test('an import keeps what the file omits; restore replaces everything', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  type S = { profiles: { id: string }[]; activeProfileId: string; todos: string[]; scale: number };
  const defaults: S = { profiles: [], activeProfileId: '', todos: [], scale: 1 };
  const mine: S = { profiles: [{ id: 'mine' }], activeProfileId: 'mine', todos: ['mine'], scale: 1 };
  // First-launch seeding, as App's migration does it.
  const migrate = (raw: Record<string, unknown>) => raw.profiles ? raw : { ...raw, profiles: [{ id: 'starter' }], activeProfileId: 'starter', todos: ['demo'] };
  const store = { load: async () => mine, save: async () => {} };
  let state!: ReturnType<typeof useTweaks<S>>;
  function Probe() { state = useTweaks(defaults, { store, migrate }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  const before = state[0];
  await act(async () => state[2]({ scale: 2 }));
  assert.deepEqual(state[0], { ...mine, scale: 2 });
  assert.equal(state[0].profiles, before.profiles);
  await act(async () => state[4].restore(before));
  assert.deepEqual(state[0], mine);
  await act(async () => tree.unmount());
});

test('a change counts as unsaved until that change is stored', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const log: boolean[] = [];
  let fail = false;
  const finish: (() => void)[] = [];
  const store = { load: async () => ({ name: 'saved' }), save: async () => {
    if (fail) throw new Error('link lost');
    await new Promise<void>(r => { finish.push(r); });
  } };
  let state!: ReturnType<typeof useTweaks<{ name: string }>>;
  function Probe() { state = useTweaks({ name: 'default' }, { store, onUnsaved: on => { log.push(on); } }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); await settle(); });
  const pass = () => act(async () => { t.mock.timers.tick(300); await settle(); });
  const done = () => act(async () => { finish.shift()!(); await settle(); });
  await pass(); await done();
  assert.equal(log.at(-1), false);
  await act(async () => state[1]('name', 'one'));
  assert.equal(log.at(-1), true);
  await pass();
  await act(async () => state[1]('name', 'two'));
  await done(); // 'one' is stored, 'two' is not
  assert.equal(log.at(-1), true);
  await pass(); await done();
  assert.equal(log.at(-1), false);
  fail = true;
  await act(async () => state[1]('name', 'three'));
  await pass();
  assert.equal(log.at(-1), true);
  fail = false;
  await act(async () => state[4].retry());
  await pass(); await done();
  assert.equal(log.at(-1), false);
  await act(async () => tree.unmount());
});
