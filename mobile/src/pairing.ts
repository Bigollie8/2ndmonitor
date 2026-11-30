// Pairing and host selection for Hub Remote. Pure apart from the injected
// `fetch`, so it runs under jest. Wire format: 2ndmonitor/app/src-tauri/src/phone.
import nacl from 'tweetnacl';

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
}

/** A paired PC as stored on the phone (the key is stored separately). */
export interface Hub {
  deviceId: string;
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

/** Accepts the QR text / deep link; null if it isn't a Hub pairing link. */
export function parsePairLink(text: string): PairPayload | null {
  const m = /^secondmonitor:\/\/pair\?(?:.*&)?d=([A-Za-z0-9_\-+/=]+)/.exec(text.trim());
  if (!m) return null;
  try {
    const p = JSON.parse(utf8.decode(b64decode(m[1]!))) as PairPayload;
    const ok = p && p.v === 1 && typeof p.n === 'string' && Number.isInteger(p.p) && p.p > 0 && p.p < 65536
      && Array.isArray(p.h) && p.h.every((h) => typeof h === 'string' && /^[0-9a-fA-F:.]+$/.test(h))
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

/** How long one address gets to answer. A phone's Tailscale tunnel can take
 *  several seconds to wake for the first packet, so this is generous; the
 *  common case does not wait for it (see pickHost). */
export const PROBE_TIMEOUT_MS = 8000;
/** Once some address answers, how long a better-ranked one may still win. */
export const PREFER_GRACE_MS = 400;

/** Is a Hub answering at host:port? */
export async function probe(fetchImpl: Fetch, host: string, port: number, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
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

/** Probe every address at once and return the best-ranked one that answers.
 *  Returns as soon as the answer is settled: when an address answers and every
 *  better-ranked one has already failed, or PREFER_GRACE_MS after the first
 *  answer. Unreachable addresses (other subnets, a sleeping tunnel) never hold
 *  up a working one. */
export function pickHost(
  fetchImpl: Fetch, hosts: string[], port: number, lastHost?: string,
  opts: { timeoutMs?: number; graceMs?: number } = {},
): Promise<string | null> {
  const order = rankHosts(hosts, lastHost);
  if (order.length === 0) return Promise.resolve(null);
  const results: (boolean | undefined)[] = order.map(() => undefined);
  return new Promise((resolve) => {
    let done = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (grace) clearTimeout(grace);
      const i = results.findIndex((r) => r === true);
      resolve(i >= 0 ? order[i]! : null);
    };
    const settle = () => {
      const best = results.findIndex((r) => r !== false);
      if (best < 0 || results[best] === true || results.every((r) => r !== undefined)) { finish(); return; }
      if (!grace && results.some((r) => r === true)) grace = setTimeout(finish, opts.graceMs ?? PREFER_GRACE_MS);
    };
    order.forEach((h, i) => {
      void probe(fetchImpl, h, port, opts.timeoutMs).then((ok) => { results[i] = ok; settle(); });
    });
  });
}

export class PairError extends Error {}

/** Pair with the PC from a scanned payload. Returns the hub record and its device key (base64). */
export async function pair(fetchImpl: Fetch, p: PairPayload, deviceName: string): Promise<{ hub: Hub; key: string }> {
  const host = await pickHost(fetchImpl, p.h, p.p);
  if (!host) {
    throw new PairError(`Can't reach ${p.n}. Make sure Hub is running on the PC with phone access on, and that this phone is on the same Wi-Fi or connected to Tailscale. Tried ${p.h.join(', ')} on port ${p.p}.`);
  }
  const pkey = b64decode(p.k);
  const r = await withTimeout(10000, (signal) => fetchImpl(`http://${host}:${p.p}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairing: p.i, proof: seal(pkey, { name: deviceName }) }),
    signal,
  }));
  const j = (await r.json()) as { ok?: boolean; reply?: string; error?: string };
  if (!r.ok || !j.ok || !j.reply) throw new PairError(j.error ?? `Pairing failed (${r.status})`);
  const reply = open<{ deviceId: string; key: string; hub: string }>(pkey, j.reply);
  if (!reply || !/^[0-9a-f]{8,64}$/.test(reply.deviceId) || b64decode(reply.key).length !== 32) {
    throw new PairError('The PC sent an invalid reply');
  }
  return {
    hub: { deviceId: reply.deviceId, hubName: reply.hub || p.n, port: p.p, hosts: p.h, lastHost: host, pairedAt: Date.now() },
    key: reply.key,
  };
}

/** Script the WebView runs before the hub page loads (see app/src/phone/env.ts). */
export function injectedConfig(hub: Hub, key: string): string {
  const cfg = { deviceId: hub.deviceId, key, hubName: hub.hubName };
  return `window.__HUB_PHONE__ = ${JSON.stringify(cfg)}; true;`;
}
