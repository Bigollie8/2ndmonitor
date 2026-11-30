import nacl from 'tweetnacl';
import {
  b64decode, b64encode, injectedConfig, open, pair, parsePairLink, pickHost, rankHosts, seal, type PairPayload,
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

type Init = { method?: string; body?: string; signal?: AbortSignal };
const res = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, json: async () => body });

/** A fake PC reachable only on `reachable`, speaking /api/info and /api/pair. */
function fakePc(reachable: string[]) {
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
      return res(200, { ok: true, reply: seal(pkey, { deviceId: '0123456789abcdef', key: b64encode(deviceKey), hub: 'OLIVERPC' }) });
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

test('a slow but working address is not abandoned (cold Tailscale tunnel)', async () => {
  const slow = (url: string, init?: Init) => new Promise<Awaited<ReturnType<ReturnType<typeof fakePc>['fetchImpl']>>>((resolve, reject) => {
    const t = setTimeout(() => resolve(fakePc(['100.72.197.4']).fetchImpl(url, init)), 300);
    init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); });
  });
  const lanDown = (url: string, init?: Init) => (new URL(url).hostname === '100.72.197.4' ? slow(url, init) : Promise.reject(new Error('no route')));
  expect(await pickHost(lanDown, payload.h, payload.p, undefined, { timeoutMs: 1000 })).toBe('100.72.197.4');
});

test('returns as soon as the best address answers, without waiting for dead ones', async () => {
  const hang = (url: string, init?: Init) => new URL(url).hostname === '192.168.1.200'
    ? fakePc(['192.168.1.200']).fetchImpl(url, init)
    : new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
  const t0 = Date.now();
  expect(await pickHost(hang, payload.h, payload.p, undefined, { timeoutMs: 5000 })).toBe('192.168.1.200');
  expect(Date.now() - t0).toBeLessThan(1000);
});

test('pairs, then refuses the same QR twice', async () => {
  const pc = fakePc(['192.168.1.200']);
  const { hub, key } = await pair(pc.fetchImpl, payload, 'Test phone');
  expect(hub).toMatchObject({ deviceId: '0123456789abcdef', hubName: 'OLIVERPC', port: 47290, lastHost: '192.168.1.200' });
  expect(Array.from(b64decode(key))).toEqual(Array.from(pc.deviceKey));
  await expect(pair(pc.fetchImpl, payload, 'Again')).rejects.toThrow(/already used/);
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
