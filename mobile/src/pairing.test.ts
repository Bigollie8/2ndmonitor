import nacl from 'tweetnacl';
import {
  b64decode, b64encode, injectedConfig, mergeHosts, open, openingHost, pair, pairedBefore, parsePairLink, pickHost, provesItself, rankHosts, replacedBy, seal, type Hub, type PairPayload,
} from './pairing';

const link = (p: object) =>
  `secondmonitor://pair?d=${b64encode(new TextEncoder().encode(JSON.stringify(p))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;

const pkey = nacl.randomBytes(32);
const payload: PairPayload = { v: 1, n: 'OLIVERPC', p: 47290, h: ['192.168.1.200', '100.72.197.4'], i: 'abc', k: b64encode(pkey) };

test('base64 round trip', () => {
  for (const n of [0, 1, 2, 3, 31, 32, 100]) {
    const b = nacl.randomBytes(n);
    expect(Array.from(b64decode(b64encode(b)))).toEqual(Array.from(b));
  }
});

test('parses a valid pairing link and rejects anything else', () => {
  expect(parsePairLink(link(payload))).toEqual(payload);
  expect(parsePairLink('https://example.com')).toBeNull();
  expect(parsePairLink('secondmonitor://pair?d=!!!')).toBeNull();
  expect(parsePairLink(link({ ...payload, k: b64encode(nacl.randomBytes(8)) }))).toBeNull();
  expect(parsePairLink(link({ ...payload, h: ['evil.com/path?'] }))).toBeNull();
  expect(parsePairLink(link({ ...payload, p: 70000 }))).toBeNull();
});

test('host order prefers the last working address', () => {
  expect(rankHosts(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
  expect(rankHosts(['a', 'b', 'a'])).toEqual(['a', 'b']);
  expect(rankHosts(['a', 'b'], 'zzz')).toEqual(['a', 'b']);
});

test('opening the hub at home uses the home network, even after Tailscale', async () => {
  const LAN = '192.168.1.20', LAN2 = '10.0.0.4', TS = '100.75.91.17';
  const from = (up: string[], lastHost?: string) =>
    openingHost(jest.fn(), { hosts: [TS, LAN, LAN2], port: 1, ...(lastHost ? { lastHost } : {}) }, async (_f, h) => up.includes(h));
  expect(await from([LAN, TS], TS)).toBe(LAN);
  expect(await from([TS], TS)).toBe(TS);
  expect(await from([TS], LAN)).toBe(TS);
  expect(await from([LAN, LAN2, TS], LAN2)).toBe(LAN2);
  expect(await from([], TS)).toBeNull();
});

type Init = { method?: string; body?: string; signal?: AbortSignal };
const res = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, json: async () => body });

/** A fake PC reachable only on `reachable`, speaking /api/info and /api/pair. */
function fakePc(reachable: string[], hubId?: unknown) {
  const deviceKey = nacl.randomBytes(32);
  let used = false;
  const fetchImpl = (url: string, init?: Init) => {
    const u = new URL(url);
    if (!reachable.includes(u.hostname)) return Promise.reject(new Error('unreachable'));
    if (u.pathname === '/api/info') return res(200, { app: 'second-monitor-hub', name: 'OLIVERPC' });
    if (u.pathname === '/api/pair' && init?.method === 'POST') {
      const req = JSON.parse(init.body!) as { pairing: string; proof: string };
      const proof = open<{ name: string }>(pkey, req.proof);
      if (!proof || req.pairing !== 'abc' || used) return res(403, { ok: false, error: 'This QR code was already used' });
      used = true;
      return res(200, { ok: true, reply: seal(pkey, { deviceId: '0123456789abcdef', key: b64encode(deviceKey), hub: 'OLIVERPC', hubId }) });
    }
    return res(404, {});
  };
  return { fetchImpl, deviceKey };
}

test('picks the best reachable host', async () => {
  const { fetchImpl } = fakePc(['100.72.197.4']);
  expect(await pickHost(fetchImpl, payload.h, payload.p)).toBe('100.72.197.4');
  const both = fakePc(['192.168.1.200', '100.72.197.4']);
  expect(await pickHost(both.fetchImpl, payload.h, payload.p)).toBe('192.168.1.200');
  expect(await pickHost(fakePc([]).fetchImpl, payload.h, payload.p)).toBeNull();
});

test('only the paired PC proves itself', async () => {
  const id = '0123456789abcdef';
  const key = nacl.randomBytes(32);
  const pc = (answer: (nonce: string) => unknown) => (url: string) => {
    const u = new URL(url);
    if (u.pathname === '/api/info') return res(200, { app: 'second-monitor-hub' });
    return u.pathname === '/api/prove' && u.searchParams.get('device') === id
      ? res(200, answer(u.searchParams.get('nonce')!)) : res(404, {});
  };
  const pick = (f: ReturnType<typeof pc>) => pickHost(f, ['10.0.0.1'], 1, undefined, provesItself(id, b64encode(key)));
  expect(await pick(pc((nonce) => ({ sealed: seal(key, { t: 'hub-proof', nonce }) })))).toBe('10.0.0.1');
  // Another key, an answer kept from before, another kind of message, no proof.
  expect(await pick(pc((nonce) => ({ sealed: seal(nacl.randomBytes(32), { t: 'hub-proof', nonce }) })))).toBeNull();
  expect(await pick(pc(() => ({ sealed: seal(key, { t: 'hub-proof', nonce: '00'.repeat(16) }) })))).toBeNull();
  expect(await pick(pc((nonce) => ({ sealed: seal(key, { t: 'event', nonce }) })))).toBeNull();
  expect(await pick(pc(() => ({ ok: true })))).toBeNull();
});

test('pairs, then refuses the same QR twice', async () => {
  const pc = fakePc(['192.168.1.200']);
  const { hub, key } = await pair(pc.fetchImpl, payload, 'Test phone');
  expect(hub).toMatchObject({ deviceId: '0123456789abcdef', hubName: 'OLIVERPC', port: 47290, lastHost: '192.168.1.200' });
  expect(Array.from(b64decode(key))).toEqual(Array.from(pc.deviceKey));
  await expect(pair(pc.fetchImpl, payload, 'Again')).rejects.toThrow(/already used/);
});

test('keeps the PC id from the sealed reply, and works without one', async () => {
  const id = 'ab'.repeat(16);
  expect((await pair(fakePc(['192.168.1.200'], id).fetchImpl, payload, 'x')).hub.hubId).toBe(id);
  expect((await pair(fakePc(['192.168.1.200']).fetchImpl, payload, 'x')).hub.hubId).toBeUndefined();
  expect((await pair(fakePc(['192.168.1.200'], { a: 1 }).fetchImpl, payload, 'x')).hub.hubId).toBeUndefined();
});

test('a PC that only shares the name never silently replaces the saved one', () => {
  const pc = (deviceId: string, hubId?: string, over: Partial<Hub> = {}): Hub =>
    ({ deviceId, hubName: 'OLIVERPC', port: 47290, hosts: [], pairedAt: 0, ...(hubId ? { hubId } : {}), ...over });
  const mine = pc('d1', 'mine');
  // The same PC paired again, even after a rename.
  expect(replacedBy([mine], pc('d2', 'mine', { hubName: 'NEWNAME' }))).toEqual({ same: [mine], maybe: [] });
  // Same name, different PC: both stay.
  expect(replacedBy([mine], pc('d2', 'other'))).toEqual({ same: [], maybe: [] });
  // One side has no id: ask.
  expect(replacedBy([mine], pc('d2'))).toEqual({ same: [], maybe: [mine] });
  const old = pc('d0');
  expect(replacedBy([old], pc('d2', 'mine'))).toEqual({ same: [], maybe: [old] });
  expect(replacedBy([old], pc('d2', 'mine', { port: 1 }))).toEqual({ same: [], maybe: [] });
});

test('new addresses are added in the order to try them', () => {
  expect(mergeHosts(['192.168.1.200'], ['192.168.1.57', '100.72.197.4'])).toEqual(['192.168.1.57', '192.168.1.200', '100.72.197.4']);
  expect(mergeHosts(['10.0.0.1'], ['evil.com', 'a/b', 7, '10.0.0.1'])).toEqual(['10.0.0.1']);
  expect(mergeHosts(['10.0.0.1'], undefined)).toEqual(['10.0.0.1']);
  const many = Array.from({ length: 20 }, (_, i) => `10.0.0.${i}`);
  expect(mergeHosts(many, ['100.72.197.4'])).toHaveLength(8);
  expect(mergeHosts(many, ['100.72.197.4'])).toContain('100.72.197.4');
});

test('pairing again proves which phone this was', async () => {
  const pc = (deviceId: string, hubName: string, hubId?: string): Hub =>
    ({ deviceId, hubName, port: 1, hosts: [], pairedAt: 0, ...(hubId ? { hubId } : {}) });
  const same = pc('aa', 'OLDNAME', 'u1'), other = pc('bb', 'OLIVERPC', 'u2'), noId = pc('cc', 'OLIVERPC'), else_ = pc('dd', 'LAPTOP');
  expect(pairedBefore([same, other, noId, else_], { ...payload, u: 'u1' })).toEqual([same, noId]);
  expect(pairedBefore([same, noId], payload)).toEqual([]);

  const oldKey = nacl.randomBytes(32);
  let sent: { name: string; prev?: { id: string; proof: string }[] } | null = null;
  const real = fakePc(['192.168.1.200']);
  const spy = (url: string, init?: Init) => {
    if (init?.body) sent = open(pkey, (JSON.parse(init.body) as { proof: string }).proof);
    return real.fetchImpl(url, init);
  };
  await pair(spy, payload, 'x', [{ deviceId: 'aa', key: b64encode(oldKey) }]);
  expect(sent!.prev!.map((p) => p.id)).toEqual(['aa']);
  expect(open(oldKey, sent!.prev![0]!.proof)).toEqual({ t: 're-pair', pairing: 'abc' });
});

test('unreachable PC gives an actionable error', async () => {
  await expect(pair(fakePc([]).fetchImpl, payload, 'x')).rejects.toThrow(/same Wi-Fi/);
});

test('injected config is a plain assignment the page can read', () => {
  const js = injectedConfig({ deviceId: 'ab12cd34', hubName: 'PC "1"', port: 1, hosts: [], pairedAt: 0 }, 'KEY');
  const w: { __HUB_PHONE__?: unknown } = {};
  new Function('window', js)(w);
  expect(w.__HUB_PHONE__).toEqual({ deviceId: 'ab12cd34', key: 'KEY', hubName: 'PC "1"' });
});
