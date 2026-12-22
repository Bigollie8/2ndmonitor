// Phone side of the bridge: one encrypted WebSocket to the PC carrying every
// invoke and event subscription. Protocol: src-tauri/src/phone/server.rs.
// Pure apart from the injected socket factory, so it is unit-testable.
import { decodeAudioFrame } from './audioFrames';
import { keyFromB64, open, openBytes, seal } from './crypto';
import type { PhoneLinkState } from './env';

export interface SocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface BridgeOptions {
  url: string;
  key: string;
  connect: (url: string) => SocketLike;
  onState?: (s: PhoneLinkState) => void;
  onEvent?: (event: string, payload: unknown) => void;
  /** Every address the PC has now, for the shell to try when this one stops working. */
  onHosts?: (hosts: unknown) => void;
  /** The PC replaced this phone's saved layout; the one on this page is out of date. */
  onReload?: () => void;
  /** Asked after repeated failures; resolves true if the PC no longer knows this phone. */
  isUnpaired?: () => Promise<boolean>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  now?: () => number;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  frame: Record<string, unknown>;
}

const INVOKE_TIMEOUT_MS = 70_000;
/** Wi-Fi can drop without the socket noticing, so the link is checked by ping.
 *  The PC gives up on a phone after 35 s of silence (server.rs, SILENCE). */
const PING_EVERY_MS = 10_000;
const SILENT_MS = 25_000;
/** From opening a socket to the PC's `ready`. */
const CONNECT_MS = 15_000;
/** How long the PC gets to answer when the phone is picked up again. */
const WAKE_MS = 3_000;
/** The PC ends the connection on a larger frame (server.rs, MAX_FRAME). */
const MAX_FRAME = 4 * 1024 * 1024;
/** Writes the whole settings file, so sending it twice is safe. */
const SAVE = 'tweaks_save';
const REPLACED = 'The layout of this phone was replaced on the PC';

export class Bridge {
  private readonly key: Uint8Array;
  private sock: SocketLike | null = null;
  private ready = false;
  private outSeq = 0;
  private inSeq = 0;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Invokes not yet sent (socket not ready). */
  private readonly queue: number[] = [];
  private readonly events = new Set<string>();
  private retries = 0;
  private stopped = false;
  private reconnectTimer: unknown = null;
  /** Pings while ready, or the connect limit while connecting. */
  private watchTimer: unknown = null;
  private lastSeen = 0;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  /** Which saved layout this page started from (devices.rs, `layout_rev`). */
  private layout: number | null = null;
  /** The PC has a newer layout: saving this page's would overwrite it. */
  private replaced = false;

  private url: string;

  constructor(private readonly opts: BridgeOptions) {
    this.url = opts.url;
    this.key = keyFromB64(opts.key);
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.now = opts.now ?? Date.now;
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) this.clearTimer(this.reconnectTimer);
    this.stopWatch();
    this.sock?.close();
    this.sock = null;
  }

  /** The page became visible again. Phones often resume with a dead socket, so
   *  ask now and give the PC a few seconds instead of waiting for the next ping. */
  wake(): void {
    if (this.stopped) return;
    const sock = this.sock;
    if (sock && this.ready) {
      const seen = this.inSeq;
      this.send({ t: 'ping' });
      this.setTimer(() => {
        if (this.sock === sock && this.inSeq === seen) this.drop(sock);
      }, WAKE_MS);
    } else if (!sock && this.reconnectTimer) {
      this.clearTimer(this.reconnectTimer);
      this.reconnectTimer = null;
      this.open();
    }
  }

  /** Reconnect at another address of the same PC. Queued requests wait and are
   *  sent there; the key still decides whether it really is the PC. */
  moveTo(url: string): void {
    if (this.stopped || url === this.url) return;
    if (this.sock) this.drop(this.sock); // before the change: what follows is about the old address
    this.url = url;
    if (this.reconnectTimer) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = null;
    this.open();
  }

  invoke(cmd: string, args: unknown): Promise<unknown> {
    if (cmd === SAVE && this.replaced) return Promise.reject(REPLACED);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const frame = { t: 'invoke', id, cmd, args: args ?? {} };
      this.pending.set(id, { resolve, reject, frame });
      const timer = this.setTimer(() => {
        if (this.pending.delete(id)) reject(`${cmd} timed out`);
      }, INVOKE_TIMEOUT_MS);
      const done = this.pending.get(id)!;
      const wrap = (fn: (v: unknown) => void) => (v: unknown) => { this.clearTimer(timer); fn(v); };
      done.resolve = wrap(resolve);
      done.reject = wrap(reject);
      if (this.ready) this.send(frame); else this.queue.push(id);
    });
  }

  listen(event: string): void {
    if (this.events.has(event)) return;
    this.events.add(event);
    if (this.ready) this.send({ t: 'listen', event });
  }

  unlisten(event: string): void {
    if (!this.events.delete(event)) return;
    if (this.ready) this.send({ t: 'unlisten', event });
  }

  private setState(s: PhoneLinkState) {
    this.opts.onState?.(s);
  }

  private send(msg: Record<string, unknown>) {
    const frame = seal(this.key, JSON.stringify({ ...msg, n: this.outSeq + 1 }));
    if (frame.length > MAX_FRAME) {
      const id = msg.id as number;
      const p = this.pending.get(id);
      this.pending.delete(id);
      p?.reject('That is too large to send to the PC');
      return;
    }
    this.outSeq += 1;
    this.sock?.send(frame);
  }

  private open() {
    this.ready = false;
    this.outSeq = 0;
    this.inSeq = 0;
    this.setState('connecting');
    let sock: SocketLike;
    try {
      sock = this.opts.connect(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.sock = sock;
    this.stopWatch();
    this.watchTimer = this.setTimer(() => { if (!this.ready) this.drop(sock); }, CONNECT_MS);
    let greeted = false;
    sock.onmessage = (ev) => {
      if (this.sock !== sock) return; // given up on; its numbering is not ours
      if (ev.data instanceof ArrayBuffer) {
        const raw = openBytes(this.key, new Uint8Array(ev.data));
        const frame = raw && decodeAudioFrame(raw);
        if (!frame || !this.inOrder(frame.n)) { sock.close(); return; }
        this.opts.onEvent?.(frame.event, frame.payload);
        return;
      }
      if (typeof ev.data !== 'string') return;
      if (!greeted) {
        greeted = true;
        let hello: { t?: string; challenge?: string };
        try { hello = JSON.parse(ev.data); } catch { sock.close(); return; }
        if (hello.t !== 'hello' || typeof hello.challenge !== 'string') { sock.close(); return; }
        this.send({ t: 'auth', challenge: hello.challenge, bin: 1 });
        return;
      }
      const plain = open(this.key, ev.data);
      if (plain === null) { sock.close(); return; }
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(plain); } catch { sock.close(); return; }
      if (!this.inOrder(typeof msg.n === 'number' ? msg.n : 0)) { sock.close(); return; }
      this.handle(msg);
    };
    sock.onclose = () => this.lost(sock);
    sock.onerror = () => { /* onclose follows */ };
  }

  /** Every frame from the PC, text or binary, counts up in one sequence. */
  private inOrder(n: number): boolean {
    if (n <= this.inSeq) return false;
    this.inSeq = n;
    this.lastSeen = this.now();
    return true;
  }

  private lost(sock: SocketLike) {
    if (this.sock !== sock) return;
    this.sock = null;
    this.stopWatch();
    const wasReady = this.ready;
    this.ready = false;
    // Requests already on the wire are lost with the socket; queued ones wait.
    // A save goes back in the queue: the change may exist nowhere else.
    const again: number[] = [];
    for (const [id, p] of this.pending) {
      if (this.queue.includes(id)) continue;
      if (p.frame.cmd === SAVE && !this.replaced) {
        again.push(id);
      } else {
        this.pending.delete(id);
        p.reject('Lost connection to the PC');
      }
    }
    this.queue.unshift(...again); // oldest first, as they were made
    if (wasReady) this.retries = 0;
    this.scheduleReconnect();
  }

  /** Give up on a silent socket. On a dead link `close()` can take a long time
   *  to report back, so the reconnect does not wait for it. */
  private drop(sock: SocketLike) {
    this.lost(sock);
    sock.close();
  }

  private stopWatch() {
    if (this.watchTimer !== null) this.clearTimer(this.watchTimer);
    this.watchTimer = null;
  }

  private beat(sock: SocketLike) {
    this.watchTimer = this.setTimer(() => {
      this.watchTimer = null;
      if (this.sock !== sock || !this.ready) return;
      if (this.now() - this.lastSeen > SILENT_MS) { this.drop(sock); return; }
      this.send({ t: 'ping' });
      this.beat(sock);
    }, PING_EVERY_MS);
  }

  private handle(msg: Record<string, unknown>) {
    switch (msg.t) {
      case 'ready': {
        this.ready = true;
        this.retries = 0;
        this.setState('ready');
        this.opts.onHosts?.(msg.hosts);
        this.stopWatch();
        this.beat(this.sock!);
        if (typeof msg.layout === 'number') {
          this.layout ??= msg.layout;
          if (msg.layout !== this.layout) this.layoutReplaced();
        }
        for (const ev of this.events) this.send({ t: 'listen', event: ev });
        for (const id of this.queue.splice(0)) {
          const p = this.pending.get(id);
          if (p) this.send(p.frame);
        }
        break;
      }
      case 'result': {
        const id = msg.id as number;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (msg.ok) p.resolve(msg.value ?? null); else p.reject(msg.error ?? 'error');
        break;
      }
      case 'hosts':
        this.opts.onHosts?.(msg.hosts);
        break;
      case 'reload':
        this.layoutReplaced();
        break;
      case 'event':
        this.opts.onEvent?.(String(msg.event), msg.payload);
        break;
      default:
        break;
    }
  }

  private layoutReplaced() {
    this.replaced = true;
    for (const id of [...this.queue]) {
      const p = this.pending.get(id);
      if (p?.frame.cmd !== SAVE) continue;
      this.queue.splice(this.queue.indexOf(id), 1);
      this.pending.delete(id);
      p.reject(REPLACED);
    }
    this.opts.onReload?.();
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    this.retries += 1;
    this.setState('offline');
    const delay = Math.min(5000, 500 * 2 ** Math.min(this.retries - 1, 4));
    const url = this.url;
    const go = () => { this.reconnectTimer = null; if (!this.stopped && !this.sock) this.open(); };
    if (this.retries === 3 && this.opts.isUnpaired) {
      void this.opts.isUnpaired().then((unpaired) => {
        if (this.url !== url) return; // moved on meanwhile; that answer was about the old address
        if (unpaired) { this.stopped = true; this.setState('unpaired'); }
        else this.reconnectTimer = this.setTimer(go, delay);
      }, () => { if (this.url === url) this.reconnectTimer = this.setTimer(go, delay); });
      return;
    }
    this.reconnectTimer = this.setTimer(go, delay);
  }
}
