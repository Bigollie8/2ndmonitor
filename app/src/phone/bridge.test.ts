import { test } from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import { Bridge, type SocketLike } from './bridge';
import { b64encode, open, seal } from './crypto';
import { localPluginAnswer } from './shim';
import { errorValue, relayAllowed, runRelayed } from './relay';

const keyBytes = nacl.randomBytes(32);
const key = b64encode(keyBytes);

/** A fake PC: speaks the server's side of the protocol over a fake socket. */
class FakePc {
  sock!: SocketLike & { sent: string[] };
  challenge = 'c-' + Math.random();
  seq = 0;
  inSeq = 0;
  received: Record<string, unknown>[] = [];
  authed = false;
  layout = 0;

  connect = (_url: string): SocketLike => {
    const pc = this;
    const sock = {
      onopen: null, onmessage: null, onclose: null, onerror: null,
      sent: [] as string[],
      send(data: string) {
        this.sent.push(data);
        const plain = open(keyBytes, data);
        assert.ok(plain, 'phone frames must open under the device key');
        const msg = JSON.parse(plain!);
        assert.ok(msg.n > pc.inSeq, 'sequence must increase');
        pc.inSeq = msg.n;
        if (msg.t === 'auth') {
          assert.equal(msg.challenge, pc.challenge);
          pc.authed = true;
          queueMicrotask(() => pc.push({ t: 'ready', hub: 'PC', layout: pc.layout }));
        } else pc.received.push(msg);
      },
      close() { queueMicrotask(() => this.onclose?.({})); },
    } as SocketLike & { sent: string[] };
    this.sock = sock;
    queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify({ t: 'hello', v: 1, challenge: pc.challenge }) }));
    return sock;
  };

  push(msg: Record<string, unknown>) {
    this.seq += 1;
    this.sock.onmessage?.({ data: seal(keyBytes, JSON.stringify({ ...msg, n: this.seq })) });
  }
}

/** A binary message as the PC sends it: sealed, not base64. */
function binary(plain: Uint8Array): ArrayBuffer {
  const nonce = nacl.randomBytes(24);
  const out = new Uint8Array([...nonce, ...nacl.secretbox(plain, nonce, keyBytes)]);
  return out.buffer;
}
const audio = (kind: number, n: number, body: number[]) => new Uint8Array([kind, 0, 0, 0, 0, 0, 0, 0, n, ...body]);

const tick = () => new Promise((r) => setTimeout(r, 0));

test('authenticates with the challenge, then invokes and resolves results', async () => {
  const pc = new FakePc();
  const states: string[] = [];
  const b = new Bridge({ url: 'ws://pc/bridge', key, connect: pc.connect, onState: (s) => states.push(s) });
  const p = b.invoke('weather_current', { a: 1 }); // queued before ready
  b.start();
  await tick(); await tick();
  assert.ok(pc.authed);
  assert.equal(states.at(-1), 'ready');
  const inv = pc.received.find((m) => m.t === 'invoke')!;
  assert.equal(inv.cmd, 'weather_current');
  assert.deepEqual(inv.args, { a: 1 });
  pc.push({ t: 'result', id: inv.id, ok: true, value: { temp: 21 } });
  assert.deepEqual(await p, { temp: 21 });
  b.stop();
});

test('errors reject with the PC error value', async () => {
  const pc = new FakePc();
  const b = new Bridge({ url: 'x', key, connect: pc.connect });
  b.start();
  await tick(); await tick();
  const p = b.invoke('set_glass', {});
  await tick();
  const inv = pc.received.find((m) => m.t === 'invoke')!;
  pc.push({ t: 'result', id: inv.id, ok: false, error: 'Window settings only apply on the PC' });
  await assert.rejects(p, (e) => e === 'Window settings only apply on the PC');
  b.stop();
});

test('events are delivered and subscriptions are re-sent after reconnect', async () => {
  let pc = new FakePc();
  const got: [string, unknown][] = [];
  let connectFn = pc.connect;
  const b = new Bridge({
    url: 'x', key, connect: (u) => connectFn(u), onEvent: (e, p) => got.push([e, p]),
    // Only the reconnect delay fires; the longer ping and timeout timers don't.
    setTimer: (fn, ms) => { if (ms <= 5000) queueMicrotask(fn); return 0; }, clearTimer: () => {},
  });
  b.listen('audio:spectrum');
  b.start();
  await tick(); await tick();
  assert.ok(pc.received.some((m) => m.t === 'listen' && m.event === 'audio:spectrum'));
  pc.push({ t: 'event', event: 'audio:spectrum', payload: [1, 2, 3] });
  assert.deepEqual(got, [['audio:spectrum', [1, 2, 3]]]);

  // PC restarts: new connection, fresh challenge; subscription must come back.
  const next = new FakePc();
  connectFn = next.connect;
  pc.sock.close();
  await tick(); await tick(); await tick(); await tick();
  assert.ok(next.authed);
  assert.ok(next.received.some((m) => m.t === 'listen' && m.event === 'audio:spectrum'));
  pc = next;
  b.stop();
});

test('audio frames arrive as the same events, in the same sequence as the rest', async () => {
  const pc = new FakePc();
  const got: [string, unknown][] = [];
  const b = new Bridge({ url: 'x', key, connect: pc.connect, onEvent: (e, p) => got.push([e, p]), setTimer: () => 0, clearTimer: () => {} });
  let closed = 0;
  b.start();
  await tick(); await tick();
  pc.sock.close = () => { closed++; };
  const push = (d: Uint8Array) => pc.sock.onmessage?.({ data: binary(d) });
  push(audio(1, 2, [255, 0, 51]));
  push(audio(2, 3, [128, 0, 255]));
  push(audio(3, 4, [1, 2, 3, 4]));
  const spectrum = got[0]![1] as { level: number; bands: Float32Array };
  assert.equal(got[0]![0], 'audio:spectrum');
  assert.equal(spectrum.level, 1);
  assert.deepEqual([...spectrum.bands].map((v) => +v.toFixed(3)), [0, 0.2]);
  assert.deepEqual([...(got[1]![1] as Uint8Array)], [128, 0, 255]);
  const stereo = got[2]![1] as { left: Uint8Array; right: Uint8Array };
  assert.deepEqual([[...stereo.left], [...stereo.right]], [[1, 2], [3, 4]]);
  assert.equal(closed, 0);

  // Replayed, unknown, and a JSON frame passed off as audio.
  push(audio(2, 4, [9]));
  push(audio(9, 5, [9]));
  push(new TextEncoder().encode('{"t":"pong","n":99}'));
  assert.equal(closed, 3);
  assert.equal(got.length, 3);
  b.stop();
});

test('moving to another address reconnects there with what was waiting', async () => {
  const pc = new FakePc();
  const next = new FakePc();
  const urls: string[] = [];
  let use = pc.connect;
  const b = new Bridge({ url: 'home', key, connect: (u) => { urls.push(u); return use(u); }, setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  const old = pc.sock;
  pc.sock.close();
  await tick();
  const save = b.invoke('tweaks_save', { value: {} }); // made while offline
  use = next.connect;
  b.moveTo('away');
  await tick(); await tick();
  assert.deepEqual(urls, ['home', 'away']);
  const inv = next.received.find((m) => m.cmd === 'tweaks_save')!;
  old.onmessage?.({ data: 'late' }); // the old socket has no say any more
  next.push({ t: 'result', id: inv.id, ok: true, value: 1 });
  assert.equal(await save, 1);
  b.moveTo('away');
  assert.equal(urls.length, 2);
  b.stop();
});

test('a save on the wire when the link drops is sent again', async () => {
  const pc = new FakePc();
  const next = new FakePc();
  let use = pc.connect;
  const b = new Bridge({ url: 'home', key, connect: (u) => use(u), setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  const save = b.invoke('tweaks_save', { value: { a: 1 } });
  const later = b.invoke('tweaks_save', { value: { a: 2 } });
  const other = assert.rejects(b.invoke('media_toggle', {}), /Lost connection/); // repeating this would undo it
  assert.equal(pc.received.length, 3);
  use = next.connect;
  b.moveTo('away');
  await other;
  await tick(); await tick();
  assert.deepEqual(next.received.map((m) => (m.args as { value: unknown }).value), [{ a: 1 }, { a: 2 }]);
  for (const m of next.received) next.push({ t: 'result', id: m.id, ok: true, value: null });
  await Promise.all([save, later]);
  b.stop();
});

test('a layout replaced while the phone was away reloads the page and is never overwritten', async () => {
  const pc = new FakePc();
  const next = new FakePc();
  let use = pc.connect;
  let reloads = 0;
  const b = new Bridge({ url: 'home', key, connect: (u) => use(u), onReload: () => { reloads++; }, setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  const save = assert.rejects(b.invoke('tweaks_save', { value: {} }), (e) => /replaced/.test(String(e)));
  next.layout = 1;
  use = next.connect;
  b.moveTo('away');
  await tick(); await tick();
  await save;
  assert.equal(reloads, 1);
  await assert.rejects(b.invoke('tweaks_save', { value: {} }), (e) => /replaced/.test(String(e)));
  assert.equal(next.received.length, 0);
  b.stop();
});

test('reconnecting with the same layout does not reload; the PC can ask for it', async () => {
  const pc = new FakePc();
  const next = new FakePc();
  pc.layout = next.layout = 3;
  let use = pc.connect;
  let reloads = 0;
  const b = new Bridge({ url: 'home', key, connect: (u) => use(u), onReload: () => { reloads++; }, setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  use = next.connect;
  b.moveTo('away');
  await tick(); await tick();
  assert.equal(reloads, 0);
  next.push({ t: 'reload' });
  assert.equal(reloads, 1);
  b.stop();
});

/** Timers and a clock the test moves by hand. */
function fakeClock() {
  let now = 0, next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { timers.set(next, { at: now + ms, fn }); return next++; },
    clearTimer: (t: unknown) => { timers.delete(t as number); },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

async function readyBridge() {
  const clock = fakeClock();
  const pc = new FakePc();
  const states: string[] = [];
  const conn = { count: 0, use: pc.connect };
  const b = new Bridge({
    url: 'x', key, connect: (u) => { conn.count++; return conn.use(u); }, onState: (s) => states.push(s), ...clock,
  });
  b.start();
  await tick(); await tick();
  assert.equal(states.at(-1), 'ready');
  // A dead link: close() never reports back.
  pc.sock.close = () => {};
  const pings = () => pc.received.filter((m) => m.t === 'ping').length;
  return { clock, pc, b, states, conn, pings };
}

test('a link that goes silent is dropped and reopened', async () => {
  const { clock, b, states, conn, pings } = await readyBridge();
  const p = b.invoke('slow', {});
  const lost = assert.rejects(p, /Lost connection/);
  const next = new FakePc();
  conn.use = next.connect;
  clock.advance(20_000);
  assert.equal(pings(), 2);
  assert.equal(states.at(-1), 'ready');
  clock.advance(10_000);
  assert.equal(states.at(-1), 'offline');
  await lost;
  clock.advance(500);
  await tick(); await tick();
  assert.equal(states.at(-1), 'ready');
  assert.equal(conn.count, 2);
  b.stop();
});

test('any frame from the PC keeps the link', async () => {
  const { clock, pc, b, states } = await readyBridge();
  for (let i = 0; i < 6; i++) {
    clock.advance(10_000);
    pc.push({ t: 'pong' });
  }
  assert.equal(states.at(-1), 'ready');
  b.stop();
});

test('picking the phone up checks the link within seconds', async () => {
  const dead = await readyBridge();
  dead.b.wake();
  assert.equal(dead.pings(), 1);
  dead.clock.advance(3000);
  assert.equal(dead.states.at(-1), 'offline');
  // Waking again while waiting to retry reconnects at once.
  dead.b.wake();
  assert.equal(dead.conn.count, 2);
  dead.b.stop();

  const live = await readyBridge();
  live.b.wake();
  live.pc.push({ t: 'pong' });
  live.clock.advance(3000);
  assert.equal(live.states.at(-1), 'ready');
  live.b.stop();
});

test('a socket that never answers does not hang the connection', async () => {
  const clock = fakeClock();
  const states: string[] = [];
  let count = 0;
  const b = new Bridge({
    url: 'x', key, onState: (s) => states.push(s), ...clock,
    connect: () => { count++; return { onopen: null, onmessage: null, onclose: null, onerror: null, send() {}, close() {} }; },
  });
  b.start();
  clock.advance(15_000);
  assert.equal(states.at(-1), 'offline');
  clock.advance(500);
  assert.equal(count, 2);
  b.stop();
});

test('a tampered or replayed frame drops the connection', async () => {
  const pc = new FakePc();
  let closed = 0;
  const b = new Bridge({ url: 'x', key, connect: (u) => {
    const s = pc.connect(u);
    const c = s.close.bind(s);
    s.close = () => { closed++; c(); };
    return s;
  }, setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  // Replay: same n as an earlier frame.
  pc.sock.onmessage?.({ data: seal(keyBytes, JSON.stringify({ t: 'pong', n: 1 })) });
  assert.equal(closed, 1);
  b.stop();
});

test('a request too large for the PC is refused without dropping the link', async () => {
  const pc = new FakePc();
  const b = new Bridge({ url: 'x', key, connect: pc.connect, setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  await assert.rejects(b.invoke('tweaks_save', { value: 'x'.repeat(4 * 1024 * 1024) }), (e) => e === 'That is too large to send to the PC');
  const p = b.invoke('small', {});
  const inv = pc.received.find((m) => m.cmd === 'small')!;
  pc.push({ t: 'result', id: inv.id, ok: true, value: 1 });
  assert.equal(await p, 1);
  b.stop();
});

test('in-flight invokes reject when the link drops', async () => {
  const pc = new FakePc();
  const b = new Bridge({ url: 'x', key, connect: pc.connect, setTimer: () => 0, clearTimer: () => {} });
  b.start();
  await tick(); await tick();
  const p = b.invoke('slow', {});
  await tick();
  pc.sock.close();
  await assert.rejects(p, /Lost connection/);
  b.stop();
});

test('plugin calls are answered on the phone, never sent to the PC', () => {
  const view = { w: 390, h: 844, dpr: 3 };
  assert.deepEqual(localPluginAnswer('plugin:window|is_fullscreen', view), { ok: true, value: false });
  assert.deepEqual(localPluginAnswer('plugin:window|inner_size', view), { ok: true, value: { width: 1170, height: 2532 } });
  assert.equal(localPluginAnswer('plugin:window|set_fullscreen', view).ok, true);
  assert.equal(localPluginAnswer('plugin:webview|create_webview', view).ok, false);
  assert.equal(localPluginAnswer('plugin:process|restart', view).ok, false);
  assert.equal(localPluginAnswer('plugin:dialog|open', view).ok, false);
});

test('relay runs allowed commands and returns results or errors', async () => {
  const calls: [string, unknown][] = [];
  const invoke = async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === 'boom') throw new Error('nope');
    if (cmd === 'phone_relay_reply') return null;
    return 42;
  };
  await runRelayed({ rid: 1, cmd: 'weather_current', args: {} }, invoke);
  assert.deepEqual(calls.at(-1), ['phone_relay_reply', { rid: 1, ok: true, value: 42 }]);
  await runRelayed({ rid: 2, cmd: 'boom' }, invoke);
  assert.deepEqual(calls.at(-1), ['phone_relay_reply', { rid: 2, ok: false, error: 'nope' }]);
  calls.length = 0;
  await runRelayed({ rid: 3, cmd: 'plugin:process|restart' }, invoke);
  assert.deepEqual(calls, [['phone_relay_reply', { rid: 3, ok: false, error: 'Not allowed from the phone' }]]);
  assert.equal(relayAllowed('phone_revoke'), false);
  assert.equal(errorValue({ code: 1 }) instanceof Object, true);
});
