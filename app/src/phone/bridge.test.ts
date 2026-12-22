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
          queueMicrotask(() => pc.push({ t: 'ready', hub: 'PC' }));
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
    setTimer: (fn) => { queueMicrotask(fn); return 0; }, clearTimer: () => {},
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
