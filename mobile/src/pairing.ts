// Pairing and host selection for Hub Remote. Pure apart from the injected
// `fetch`, so it runs under jest. Wire format: 2ndmonitor/app/src-tauri/src/phone.
import nacl from 'tweetnacl';
import { isTailscale } from './follow';

/** What the PC's QR code carries (`secondmonitor://pair?d=<base64url JSON>`). */
export interface PairPayload {
  v: 1;
  /** PC name */
  n: string;
  /** port */
  p: number;
  /** addresses, best first (LAN, then Tailscale) */
  h: string[];
  /** pairing session id */
  i: string;
  /** one-time pairing key, base64 */
  k: string;
  /** the PC's own id. Missing from an older Hub. */
  u?: string;
}

/** A paired PC as stored on the phone (the key is stored separately). */
export interface Hub {
  deviceId: string;
  /** The PC's own random id. Missing when it was paired with an older Hub. */
  hubId?: string;
  hubName: string;
  port: number;
  hosts: string[];
  lastHost?: string;
  pairedAt: number;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function b64encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!
      + (b === undefined ? '=' : B64[(n >> 6) & 63]!)
      + (c === undefined ? '=' : B64[n & 63]!);
  }
  return out;
}

export function b64decode(s: string): Uint8Array {
  const clean = s.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const out: number[] = [];
  let buf = 0, bits = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error('bad base64');
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xff); }
  }
  return new Uint8Array(out);
}

const utf8 = {
  encode: (s: string) => new TextEncoder().encode(s),
  decode: (b: Uint8Array) => new TextDecoder().decode(b),
};

export function seal(key: Uint8Array, obj: unknown): string {
  const nonce = nacl.randomBytes(24);
  const box = nacl.secretbox(utf8.encode(JSON.stringify(obj)), nonce, key);
  const out = new Uint8Array(24 + box.length);
  out.set(nonce);
  out.set(box, 24);
  return b64encode(out);
}

export function open<T>(key: Uint8Array, frame: string): T | null {
  const raw = b64decode(frame);
  if (raw.length < 40) return null;
  const plain = nacl.secretbox.open(raw.subarray(24), raw.subarray(0, 24), key);
  return plain ? (JSON.parse(utf8.decode(plain)) as T) : null;
}

const isHost = (h: unknown): h is string => typeof h === 'string' && h.length <= 45 && /^[0-9a-fA-F:.]+$/.test(h);
const MAX_HOSTS = 8;

/** The saved addresses after the PC reports the ones it has now. New ones come
 *  first; older ones stay for a PC that moves between networks. Home network
 *  addresses go before Tailscale, as the PC orders them. */
export function mergeHosts(saved: string[], reported: unknown): string[] {
  const fresh = Array.isArray(reported) ? reported.filter(isHost) : [];
  const all = [...new Set([...fresh, ...saved])].slice(0, MAX_HOSTS);
  return [...all.filter((h) => !isTailscale(h)), ...all.filter(isTailscale)];
}

/** Accepts the QR text / deep link; null if it isn't a Hub pairing link. */
export function parsePairLink(text: string): PairPayload | null {
  const m = /^secondmonitor:\/\/pair\?(?:.*&)?d=([A-Za-z0-9_\-+/=]+)/.exec(text.trim());
  if (!m) return null;
  try {
    const p = JSON.parse(utf8.decode(b64decode(m[1]!))) as PairPayload;
    const ok = p && p.v === 1 && typeof p.n === 'string' && Number.isInteger(p.p) && p.p > 0 && p.p < 65536
      && Array.isArray(p.h) && p.h.every(isHost)
      && typeof p.i === 'string' && typeof p.k === 'string' && b64decode(p.k).length === 32;
    return ok ? p : null;
  } catch {
    return null;
  }
}

/** Order to try addresses in: the one that worked last time, then the PC's own order. */
export function rankHosts(hosts: string[], lastHost?: string): string[] {
  const uniq = [...new Set(hosts)];
  return lastHost && uniq.includes(lastHost) ? [lastHost, ...uniq.filter((h) => h !== lastHost)] : uniq;
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return await run(ctl.signal); } finally { clearTimeout(timer); }
}

type Check = (fetchImpl: Fetch, host: string, port: number, timeoutMs?: number) => Promise<boolean>;

/** Is a Hub answering at host:port? Anything can say it is, so this is only
 *  for pairing, where there is no key yet and the reply proves the PC. */
export async function probe(fetchImpl: Fetch, host: string, port: number, timeoutMs = 2500): Promise<boolean> {
  try {
    return await withTimeout(timeoutMs, async (signal) => {
      const r = await fetchImpl(`http://${host}:${port}/api/info`, { signal });
      if (!r.ok) return false;
      const j = (await r.json()) as { app?: string };
      return j.app === 'second-monitor-hub';
    });
  } catch {
    return false;
  }
}

/** Is the PC this phone paired with answering at host:port? It has to seal a
 *  fresh number with the key only it and this phone hold. Checked before the
 *  page is loaded, because the page is handed that key. (Someone who controls
 *  the network can still pass the question on to the real PC.) */
export function provesItself(deviceId: string, keyB64: string): Check {
  return async (fetchImpl, host, port, timeoutMs = 2500) => {
    const nonce = Array.from(nacl.randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      return await withTimeout(timeoutMs, async (signal) => {
        const r = await fetchImpl(`http://${host}:${port}/api/prove?device=${deviceId}&nonce=${nonce}`, { signal });
        if (!r.ok) return false;
        const j = (await r.json()) as { sealed?: unknown };
        if (typeof j.sealed !== 'string') return false;
        const proof = open<{ t?: unknown; nonce?: unknown }>(b64decode(keyB64), j.sealed);
        return proof?.t === 'hub-proof' && proof.nonce === nonce;
      });
    } catch {
      return false;
    }
  };
}

/** Probe every address at once; return the best-ranked one that passed `check`. */
export async function pickHost(
  fetchImpl: Fetch, hosts: string[], port: number, lastHost?: string, check: Check = probe,
): Promise<string | null> {
  const order = rankHosts(hosts, lastHost);
  const results = await Promise.all(order.map((h) => check(fetchImpl, h, port)));
  const i = results.findIndex(Boolean);
  return i >= 0 ? order[i]! : null;
}

/** Where to open the hub: at home over the home network, even if Tailscale was
 *  used last and still works, because it is slower. */
export function openingHost(fetchImpl: Fetch, hub: Pick<Hub, 'hosts' | 'port' | 'lastHost'>, check: Check): Promise<string | null> {
  const last = hub.lastHost && !isTailscale(hub.lastHost) ? hub.lastHost : undefined;
  const home = hub.hosts.filter((h) => !isTailscale(h));
  return pickHost(fetchImpl, [...home, ...hub.hosts.filter(isTailscale)], hub.port, last, check);
}

export class PairError extends Error {}

/** Saved PCs that may be the one in this code: the same id, or for one saved
 *  before PCs had ids, the same name. */
export function pairedBefore(saved: Hub[], p: PairPayload): Hub[] {
  if (!p.u) return []; // an older Hub, which cannot take the phone back
  return saved.filter((h) => (h.hubId ? h.hubId === p.u : h.hubName === p.n)).slice(0, 4);
}

/** Pair with the PC from a scanned payload. Returns the hub record and its device key (base64).
 *  `before` are this phone's earlier pairings with it (`pairedBefore`) and their
 *  keys: with proof of one the PC keeps the phone's layout and permissions. */
export async function pair(
  fetchImpl: Fetch, p: PairPayload, deviceName: string, before: { deviceId: string; key: string }[] = [],
): Promise<{ hub: Hub; key: string }> {
  const host = await pickHost(fetchImpl, p.h, p.p);
  if (!host) {
    throw new PairError(`Can't reach ${p.n}. Make sure this phone is on the same Wi-Fi as the PC (or on your Tailscale network).`);
  }
  const pkey = b64decode(p.k);
  const prev = before.map((b) => ({ id: b.deviceId, proof: seal(b64decode(b.key), { t: 're-pair', pairing: p.i }) }));
  const r = await withTimeout(10000, (signal) => fetchImpl(`http://${host}:${p.p}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairing: p.i, proof: seal(pkey, { name: deviceName, ...(prev.length ? { prev } : {}) }) }),
    signal,
  }));
  const j = (await r.json()) as { ok?: boolean; reply?: string; error?: string };
  if (!r.ok || !j.ok || !j.reply) throw new PairError(j.error ?? `Pairing failed (${r.status})`);
  const reply = open<{ deviceId: string; key: string; hub: string; hubId?: unknown }>(pkey, j.reply);
  if (!reply || !/^[0-9a-f]{8,64}$/.test(reply.deviceId) || b64decode(reply.key).length !== 32) {
    throw new PairError('The PC sent an invalid reply');
  }
  const hubId = typeof reply.hubId === 'string' && /^[0-9a-f]{32}$/.test(reply.hubId) ? reply.hubId : undefined;
  return {
    hub: { deviceId: reply.deviceId, ...(hubId ? { hubId } : {}), hubName: reply.hub || p.n, port: p.p, hosts: p.h, lastHost: host, pairedAt: Date.now() },
    key: reply.key,
  };
}

/** Which saved PCs a newly paired one takes the place of. `same` is certain:
 *  the PC proved it by its id. `maybe` only shares a name and port, which
 *  anyone can copy, and one side has no id to compare: ask the person. */
export function replacedBy(saved: Hub[], hub: Hub): { same: Hub[]; maybe: Hub[] } {
  const others = saved.filter((h) => h.deviceId !== hub.deviceId);
  return {
    same: others.filter((h) => !!h.hubId && h.hubId === hub.hubId),
    maybe: others.filter((h) => (!h.hubId || !hub.hubId) && h.hubName === hub.hubName && h.port === hub.port),
  };
}

/** Script the WebView runs before the hub page loads (see app/src/phone/env.ts). */
export function injectedConfig(hub: Hub, key: string): string {
  const cfg = { deviceId: hub.deviceId, key, hubName: hub.hubName };
  return `window.__HUB_PHONE__ = ${JSON.stringify(cfg)}; true;`;
}
