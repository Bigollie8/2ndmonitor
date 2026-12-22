import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPcCommand, runPcCommand, type PcDeps } from './pcCommands';
import { runRelayed } from './relay';
import { isPermissionRefusal } from './env';
import type { HaEntity } from '../state/homeAssistant';

const manifest = {
  id: 'prs', name: 'PRs', version: '1.0.0', author: 'x', license: 'MIT', api: 1, kind: 'tile', entry: 'view.json',
  permissions: ['net:api.example.com', 'secret:token'],
  secrets: [{ key: 'token', label: 'Example token', kind: 'password' }],
  config: [{ key: 'path', label: 'Path', type: 'text' }],
};
const view = {
  source: { kind: 'http', url: 'https://api.example.com/{{config.path}}?k={{secret.token}}', intervalMs: 60000 },
  view: { type: 'text', body: '{{data.x}}' },
};

function deps(over: Partial<PcDeps> = {}, secrets: Record<string, string> = {}, v: unknown = view) {
  const calls: [string, unknown][] = [];
  const d: PcDeps = {
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'tiles_read') return { manifest: JSON.stringify(manifest), view: JSON.stringify(v) };
      if (cmd === 'broker_fetch') return { status: 200, body: '{"x":1}' };
      throw new Error(`unexpected ${cmd}`);
    },
    getSecret: async (k) => secrets[k] ?? null,
    haUrl: () => 'http://ha.local:8123',
    fetchEntities: async () => [],
    listEntities: async () => [],
    pressEntity: async () => true,
    fetchPollenSample: async () => null,
    ...over,
  };
  return { d, calls, run: (cmd: string, args: Record<string, unknown>) => runPcCommand(cmd, args, d.invoke, d) };
}

test('a phone learns that a secret exists, never its value', async () => {
  const { run } = deps({}, { google_pollen_key: 'SECRET' });
  assert.equal(await run('hub_secret_has', { key: 'google_pollen_key' }), true);
  assert.equal(await run('hub_secret_has', { key: 'nope' }), false);
  await assert.rejects(run('hub_secret_has', {}), /bad key/);
});

test('a Home Assistant token without an address on the PC counts as not connected', async () => {
  const { run } = deps({ haUrl: () => '' }, { ha_token: 'T' });
  assert.equal(await run('hub_secret_has', { key: 'ha_token' }), false);
});

test("the token only goes to the PC's own Home Assistant address, for well-formed entity ids", async () => {
  const seen: unknown[] = [];
  const { run } = deps({
    fetchEntities: async (...a) => { seen.push(a); return [] as HaEntity[]; },
    listEntities: async (...a) => { seen.push(a); return []; },
    pressEntity: async (u, t, e) => { seen.push([u, t, e.entity_id, e.state]); return true; },
  }, { ha_token: 'T' });
  await run('hub_ha_states', { entityIds: ['light.kitchen', '../../config', 7], url: 'http://evil' });
  assert.deepEqual(seen.pop(), ['http://ha.local:8123', 'T', ['light.kitchen']]);
  await run('hub_ha_entities', { url: 'http://evil' });
  assert.deepEqual(seen.pop(), ['http://ha.local:8123', 'T']);
  assert.equal(await run('hub_ha_press', { entityId: 'light.kitchen', state: 'on' }), true);
  assert.deepEqual(seen.pop(), ['http://ha.local:8123', 'T', 'light.kitchen', 'on']);
  await assert.rejects(run('hub_ha_press', { entityId: 'light.x/../y', state: 'on' }), /bad entity id/);
});

test("a tile's request is built on the PC from the installed bundle", async () => {
  const { run, calls } = deps({}, { 'bundle.prs.token': 'SECRET' });
  assert.deepEqual(await run('hub_tile_fetch', { bundleId: 'prs', config: { path: 'pulls' } }), { x: 1 });
  assert.deepEqual(calls.at(-1), ['broker_fetch', { url: 'https://api.example.com/pulls?k=SECRET', headers: undefined }]);
});

test('config from the phone cannot send the secret to another host', async () => {
  const open = { ...view, source: { ...view.source, url: 'https://{{config.path}}/?k={{secret.token}}' } };
  const { run, calls } = deps({}, { 'bundle.prs.token': 'SECRET' }, open);
  await assert.rejects(run('hub_tile_fetch', { bundleId: 'prs', config: { path: 'evil.example' } }), /evil.example|not permitted|permission/i);
  assert.ok(!calls.some(([c]) => c === 'broker_fetch'));
});

test('errors do not carry the secret', async () => {
  const { d } = deps({}, { 'bundle.prs.token': 'S/CRET' });
  const invoke = d.invoke;
  d.invoke = async (cmd, args) => {
    if (cmd === 'broker_fetch') throw new Error('request failed: https://x/?k=S/CRET and k=S%2FCRET');
    return invoke(cmd, args);
  };
  await assert.rejects(
    runPcCommand('hub_tile_fetch', { bundleId: 'prs', config: { path: 'p' } }, d.invoke, d),
    (e: Error) => !e.message.includes('S/CRET') && !e.message.includes('S%2FCRET') && e.message.includes('***'),
  );
});

test('a response that repeats the secret reaches the phone without it', async () => {
  const { d } = deps({}, { 'bundle.prs.token': 'S/CRET' });
  const invoke = d.invoke;
  const body = JSON.stringify({
    topic: 'S/CRET', n: 7, ok: true, none: null,
    items: [{ link: 'https://x/?k=S%2FCRET', message: 'hi' }, 'at S/CRET'],
    byTopic: { 'S/CRET': 1 },
  });
  d.invoke = async (cmd, args) => (cmd === 'broker_fetch' ? { status: 200, body } : invoke(cmd, args));
  assert.deepEqual(await runPcCommand('hub_tile_fetch', { bundleId: 'prs', config: { path: 'p' } }, d.invoke, d), {
    topic: '***', n: 7, ok: true, none: null,
    items: [{ link: 'https://x/?k=***', message: 'hi' }, 'at ***'],
    byTopic: { '***': 1 },
  });
});

test('a numeric secret repeated as a number is removed too', async () => {
  const { d } = deps({}, { 'bundle.prs.token': '48213377' });
  const invoke = d.invoke;
  d.invoke = async (cmd, args) => (cmd === 'broker_fetch' ? { status: 200, body: '{"id":48213377,"n":4}' } : invoke(cmd, args));
  assert.deepEqual(
    await runPcCommand('hub_tile_fetch', { bundleId: 'prs', config: { path: 'p' } }, d.invoke, d),
    { id: '***', n: 4 },
  );
});

test('a missing credential names what to connect', async () => {
  const { run } = deps();
  await assert.rejects(run('hub_tile_fetch', { bundleId: 'prs', config: {} }), /Connect Example token on the PC first/);
  await assert.rejects(run('hub_ha_states', { entityIds: [] }), /Connect Home Assistant on the PC first/);
});

test('the relay answers PC commands itself and refuses raw secret access', async () => {
  const calls: [string, unknown][] = [];
  const invoke = async (cmd: string, args?: Record<string, unknown>) => { calls.push([cmd, args]); return null; };
  assert.equal(isPcCommand('hub_tile_fetch'), true);
  assert.equal(isPcCommand('toString'), false);
  await runRelayed({ rid: 1, cmd: 'hub_ha_press', args: { entityId: 'bad' } }, invoke);
  assert.deepEqual(calls, [['phone_relay_reply', { rid: 1, ok: false, error: 'bad entity id' }]]);
  calls.length = 0;
  await runRelayed({ rid: 2, cmd: 'secret_get', args: { key: 'ha_token' } }, invoke);
  assert.deepEqual(calls, [['phone_relay_reply', { rid: 2, ok: false, error: 'Not allowed from the phone' }]]);
});

test('only refusals the owner can lift are shown as a notice', () => {
  assert.equal(isPermissionRefusal('This phone may not send shortcuts. Allow it on the PC in Settings → Phone'), true);
  assert.equal(isPermissionRefusal('request failed'), false);
  assert.equal(isPermissionRefusal(null), false);
});
