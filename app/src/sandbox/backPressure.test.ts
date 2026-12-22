import test from 'node:test';
import assert from 'node:assert/strict';
import { ACK_TIMEOUT_MS, createFrameLedger, MAX_OUTSTANDING } from './backPressure';
import { buildSandboxHtml } from './sandbox-html';

test('ledger: stops at the limit and opens again when a frame is drawn', () => {
  const l = createFrameLedger();
  const seqs = Array.from({ length: MAX_OUTSTANDING }, () => { assert.equal(l.full(0), false); return l.sent(0); });
  assert.equal(l.full(1), true);
  l.drawn(seqs[0]!);
  assert.equal(l.full(1), false);
});

test('ledger: one answer covers every frame merged into it', () => {
  const l = createFrameLedger();
  l.sent(0);
  l.drawn(l.sent(0));
  l.sent(1);
  assert.equal(l.full(1), false);
});

test('ledger: a lost answer cannot stall the picture', () => {
  const l = createFrameLedger();
  for (let i = 0; i < MAX_OUTSTANDING; i++) l.sent(0);
  assert.equal(l.full(ACK_TIMEOUT_MS - 1), true);
  assert.equal(l.full(ACK_TIMEOUT_MS), false);
});

test('ledger: a reset forgets old frames, and garbage answers are ignored', () => {
  const l = createFrameLedger();
  for (let i = 0; i < MAX_OUTSTANDING; i++) l.sent(0);
  l.drawn(999); l.drawn(NaN); l.drawn('2' as unknown as number);
  assert.equal(l.full(1), true);
  l.reset();
  assert.equal(l.full(1), false);
});

// ── the frame's side, run for real against a stubbed document ────────────────

function runShim(userAgent = 'AppleWebKit/537.36 Chrome/130 Safari/537.36') {
  const posts: { type: string; seq?: number; ms?: number; gpuMs?: number; level?: number; scale?: number }[] = [];
  const rafs: (() => void)[] = [];
  const tasks: (() => void)[] = [];
  let onMessage: (ev: { source: unknown; data: unknown }) => void = () => {};
  const parent = { postMessage: (m: { type: string }) => posts.push(m) };
  const canvas = { width: 0, height: 0, addEventListener() {}, getContext: () => ({ setTransform() {} }) };
  const window: Record<string, unknown> = {
    addEventListener: (name: string, cb: typeof onMessage) => { if (name === 'message') onMessage = cb; },
  };
  const code = /<script>([\s\S]*)<\/script>/.exec(buildSandboxHtml())![1]!;
  new Function('window', 'document', 'parent', 'requestAnimationFrame', 'setInterval', 'clearInterval', 'setTimeout', 'navigator', code)(
    window, { getElementById: () => canvas }, parent, (cb: () => void) => rafs.push(cb), () => 1, () => {},
    (cb: () => void) => tasks.push(cb), { userAgent },
  );
  const frames: { dt: number; onset: { kick: number }; level: number }[] = [];
  const g = globalThis as Record<string, unknown>;
  g.__shimTest = { on: (window.viz as { on: unknown }).on, frames };
  const send = (data: unknown) => onMessage({ source: parent, data });
  g.viz = window.viz; // what bundle code sees as its global
  const init = (code = '__shimTest.on("frame", (f) => __shimTest.frames.push(f))') => send({ type: 'init', code });
  const frame = (seq: number, dt: number, kick: number, level = 0, more: object = {}) => send({
    type: 'frame', seq, dt, level, onset: { kick, snare: 0, hat: 0 }, size: { width: 10, height: 10 },
    spectrum: new Float32Array(64), track: null, ...more,
  });
  const drawn = () => posts.filter((p) => p.type === 'drawn');
  return { init, frame, frames, posts, drawn, canvas, paint: () => { for (const cb of rafs.splice(0)) cb(); }, rafs, tasks };
}

test('shim: frames that arrive together are drawn once, with nothing lost', () => {
  const s = runShim();
  s.init();
  s.frame(1, 0.02, 0.9, 1);
  s.frame(2, 0.02, 0.1, 2);
  s.frame(3, 0.02, 0.2, 3);
  assert.equal(s.frames.length, 0, 'drawn on the next paint, not on arrival');
  assert.equal(s.rafs.length, 1);
  s.paint();
  assert.equal(s.frames.length, 1);
  assert.equal(s.frames[0]!.level, 3, 'the newest frame');
  assert.ok(Math.abs(s.frames[0]!.dt - 0.06) < 1e-9, 'time adds up');
  assert.equal(s.frames[0]!.onset.kick, 0.9, 'a kick in a skipped frame still shows');
  const [answer] = s.drawn();
  assert.equal(s.drawn().length, 1);
  assert.deepEqual(answer, { type: 'drawn', seq: 3, ms: answer!.ms, ran: 1, threw: 0 }, 'nothing more');
  assert.ok(Number.isFinite(answer!.ms) && answer!.ms! >= 0);
  s.frame(4, 0.02, 0);
  s.paint();
  assert.equal(s.frames[1]!.dt, 0.02, 'nothing carried over');
});

test('shim: on WebKit it does not wait for a throttled animation frame', () => {
  const s = runShim('Macintosh AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15');
  s.init();
  s.frame(1, 0.02, 0);
  s.frame(2, 0.02, 0);
  assert.equal(s.rafs.length, 0);
  assert.equal(s.tasks.length, 1);
  s.tasks[0]!();
  assert.equal(s.frames.length, 1);
});

test('shim: a new init drops the frame still waiting for the old code', () => {
  const s = runShim();
  s.init();
  s.frame(1, 0.02, 0);
  s.init();
  s.paint();
  assert.equal(s.frames.length, 0);
  s.frame(2, 0.02, 0);
  s.paint();
  assert.equal(s.frames.length, 1);
});

test('shim: times the handler, and answers even when it throws', () => {
  const s = runShim();
  s.init('viz.on("frame", () => { const t = performance.now(); while (performance.now() - t < 5); throw new Error("x"); })');
  s.frame(1, 0.02, 0);
  s.paint();
  assert.ok(s.drawn()[0]!.ms! >= 5);
  s.init('');
  s.frame(2, 0.02, 0);
  s.paint();
  assert.equal(s.drawn()[1]!.ms, 0, 'no handler, no time');
});

test('shim: viz.perf is there before the handler runs, and goes away again', () => {
  const s = runShim();
  s.init('viz.on("frame", (f) => __shimTest.frames.push(viz.perf))');
  const seen = s.frames as unknown[];
  s.frame(1, 0.02, 0); s.paint();
  s.frame(2, 0.02, 0, 0, { perf: { budgetMs: 3, minLevel: 2 } }); s.paint();
  s.frame(3, 0.02, 0); s.paint();
  assert.deepEqual(seen, [null, { budgetMs: 3, minLevel: 2 }, null]);
});

test('shim: viz.stats passes on finite numbers it knows and nothing else', () => {
  const s = runShim();
  s.init('viz.stats = { gpuMs: 4.5, level: 2, scale: 0.72, seq: 99, type: "ready", token: "x" }; viz.on("frame", () => {})');
  s.frame(1, 0.02, 0); s.paint();
  const a = s.drawn()[0]!;
  assert.deepEqual(a, { type: 'drawn', seq: 1, ms: a.ms, ran: 1, threw: 0, gpuMs: 4.5, level: 2, scale: 0.72 });

  s.init('viz.on("frame", () => { viz.stats = { gpuMs: NaN, level: "2", scale: Infinity }; })');
  s.frame(2, 0.02, 0); s.paint();
  assert.deepEqual(Object.keys(s.drawn()[1]!), ['type', 'seq', 'ms', 'ran', 'threw']);

  s.init('viz.stats = { get gpuMs() { throw new Error("no"); } }; viz.on("frame", () => {})');
  s.frame(3, 0.02, 0); s.paint();
  assert.equal(s.drawn()[2]!.seq, 3, 'the answer still goes out');

  s.init('viz.stats = 7; viz.on("frame", () => {})');
  s.frame(4, 0.02, 0); s.paint();
  assert.deepEqual(Object.keys(s.drawn()[3]!), ['type', 'seq', 'ms', 'ran', 'threw']);
});

test('shim: a new init forgets the old bundle\'s stats', () => {
  const s = runShim();
  s.init('viz.stats = { level: 3 }; viz.on("frame", () => {})');
  s.init();
  s.frame(1, 0.02, 0); s.paint();
  assert.deepEqual(Object.keys(s.drawn()[0]!), ['type', 'seq', 'ms', 'ran', 'threw']);
});

test('shim: below 1x a hidpi bundle gets a smaller canvas and is told the truth', () => {
  const s = runShim();
  s.init();
  s.frame(1, 0.02, 0, 0, { size: { width: 801, height: 600 }, dpr: 0.5 }); s.paint();
  const f = s.frames[0] as unknown as { size: object; dpr: number; pixelSize: object };
  assert.deepEqual([s.canvas.width, s.canvas.height], [401, 300]);
  assert.deepEqual(f.size, { width: 801, height: 600 });
  assert.equal(f.dpr, 0.5);
  assert.deepEqual(f.pixelSize, { width: 401, height: 300 });
});
