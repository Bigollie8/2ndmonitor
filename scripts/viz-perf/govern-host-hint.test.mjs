// Run: node --test scripts/viz-perf/
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELD, MARKER, PATCHED, defaultTargets, patchSource, run } from './govern-host-hint.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const lf = (s) => s.replace(/\r\n/g, '\n');
const fixture = (n) => lf(readFileSync(path.join(HERE, 'fixtures', n), 'utf8'));
// fixtures/governor-kit.js is the only variant in the repo: all 59 bundles paste it unchanged.
const ORIGINAL = fixture('governor-kit.js');
const EDITED = fixture('governor-edited.synthetic.js');

// ---------------------------------------------------------------- structure

test('patches the original block, once', () => {
  const a = patchSource(ORIGINAL);
  assert.equal(a.status, 'would-patch');
  assert.ok(a.output.includes(MARKER));
  assert.equal(a.output.trimEnd(), PATCHED);
  const b = patchSource(a.output);
  assert.equal(b.status, 'already');
  assert.equal(b.output, a.output);
});

test('keeps the code around the block and the line endings', () => {
  const crlf = `var a = 1;\n${ORIGINAL}var b = 2;\n`.replace(/\n/g, '\r\n');
  const out = patchSource(crlf);
  assert.equal(out.status, 'would-patch');
  assert.ok(out.output.startsWith('var a = 1;\r\n//// KIT:governor\r\n'));
  assert.ok(out.output.endsWith('//// /KIT:governor\r\nvar b = 2;\r\n'));
  assert.ok(!/[^\r]\n/.test(out.output));
  assert.equal(patchSource(out.output).status, 'already');
});

test('refuses what it does not recognise', () => {
  const cases = {
    'edited block': EDITED,
    'edited patched block': PATCHED.replace('isFinite(b)', 'true'),
    'no end marker': ORIGINAL.replace('//// /KIT:governor', ''),
    'two blocks': ORIGINAL + ORIGINAL,
    'no markers': ORIGINAL.replace(/\/\/\/\/ .*KIT:governor/g, ''),
  };
  for (const [name, src] of Object.entries(cases)) {
    const r = patchSource(src);
    assert.equal(r.status, 'unrecognised', name);
    assert.ok(r.reason, name);
    assert.equal(r.output, src, name);
  }
  assert.equal(patchSource('viz.on("frame", function () {});').status, 'none');
});

test('every real target is recognised and still parses once patched', () => {
  let governed = 0;
  for (const file of defaultTargets(ROOT)) {
    const r = patchSource(readFileSync(file, 'utf8'));
    assert.notEqual(r.status, 'unrecognised', `${file}: ${r.reason}`);
    if (r.status === 'none') continue;
    governed++;
    new vm.Script(`(function (viz) {${r.output}\n})`, { filename: file });
    assert.equal(patchSource(r.output).status, 'already', file);
  }
  assert.ok(governed >= 60, `only ${governed} governed files found`);
});

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'viz-perf-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('node --check accepts whole patched bundles', () => withTempDir((dir) => {
  for (const id of ['ambient', 'shaderlab', 'fountain']) {
    const out = path.join(dir, `${id}.js`);
    writeFileSync(out, patchSource(readFileSync(path.join(ROOT, 'bundles', id, 'main.js'), 'utf8')).output);
    const r = spawnSync(process.execPath, ['--check', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
}));

test('CLI: check, write, held bundles, all-or-nothing', () => withTempDir((root) => {
  const put = (rel, text) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
    return path.join(root, rel);
  };
  const get = (p) => readFileSync(p, 'utf8');
  const cli = (...argv) => {
    const lines = [];
    return { code: run(argv, { root, log: (l) => lines.push(l) }), text: lines.join('\n') };
  };
  const kit = put('docs/viz-kit/kit.js', ORIGINAL);
  const plain = put('bundles/plain/main.js', 'var x = 1;');
  const held = HELD.map((id) => put(`bundles/${id}/main.js`, ORIGINAL));
  mkdirSync(path.join(root, 'bundles/tile-only'));

  assert.equal(cli().code, 2);
  assert.equal(cli('--check', '--write').code, 2);
  assert.equal(cli('--check', '--wirte').code, 2);

  let r = cli('--check');
  assert.equal(r.code, 0);
  assert.match(r.text, /would patch +docs\/viz-kit\/kit\.js/);
  assert.match(r.text, /no governor +bundles\/plain\/main\.js/);
  assert.equal(get(kit), ORIGINAL, '--check never writes');

  const odd = put('bundles/odd/main.js', EDITED);
  assert.equal(cli('--check').code, 1);
  r = cli('--write');
  assert.equal(r.code, 1);
  assert.match(r.text, /UNRECOGNISED +bundles\/odd/);
  assert.equal(get(kit), ORIGINAL, 'one bad file stops the whole write');
  rmSync(odd);

  assert.equal(cli('--write', kit, held[0]).code, 1, 'a held bundle by name is refused');
  assert.equal(get(kit), ORIGINAL);

  assert.equal(cli('--write').code, 0);
  assert.equal(patchSource(get(kit)).status, 'already');
  for (const h of held) assert.equal(get(h), ORIGINAL);
  assert.equal(get(plain), 'var x = 1;');

  assert.equal(cli('--write', '--include-held').code, 0);
  for (const h of held) assert.equal(patchSource(get(h)).status, 'already');
  const before = get(kit);
  assert.match(cli('--write').text, /already patched +docs/);
  assert.equal(get(kit), before);
  assert.equal(cli('--check', path.join(root, 'missing.js')).code, 1);
}));

// ---------------------------------------------------------------- behaviour

const TIMER = { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 };

/** One governor in its own realm with a fake timer query. `gpu` is the cost of
 *  the frame being timed, `ready` and `disjoint` what the driver answers. */
function rig(block, { opts = {}, timer = true, viz, strict = false } = {}) {
  const hw = { gpu: 1, ready: true, disjoint: false, open: false, result: 0 };
  const gl = {
    QUERY_RESULT_AVAILABLE: 10, QUERY_RESULT: 11,
    createQuery: () => ({}),
    beginQuery() { assert.ok(!hw.open, 'nested query'); hw.open = true; },
    endQuery() { assert.ok(hw.open, 'no open query'); hw.open = false; hw.result = hw.gpu * 1e6; },
    getQueryParameter: (q, what) => (what === 10 ? hw.ready : hw.result),
    getParameter: () => hw.disjoint,
  };
  const ctx = vm.createContext({ gl, glCaps: { timer: timer ? TIMER : null }, glGen: 1, opts, ...(viz === undefined ? {} : { viz }) });
  vm.runInContext(`${strict ? "'use strict';\n" : ''}${block}\nvar gov = govNew(opts); function frame(dt) { govBegin(gov); govEnd(gov, dt); }`, ctx);
  return {
    hw, ctx, gov: ctx.gov,
    frame(dt = 1 / 60) { ctx.frame(dt); },
    run(seconds, dt = 1 / 60) { for (let t = 0; t < seconds; t += dt) ctx.frame(dt); },
  };
}

function prng(seed) {                          // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Everything the original governor decides with, not just what it shows.
const FIELDS = ['budget', 'step', 'scale', 'level', 'ms', 'n', 'gen', 'state', 'over', 'under', 'dtMs', 'probe', 'probeMs', 'lock', 'backoff', 'upWait', 'sinceUp'];
const NO_HINT = {
  'no viz': undefined,
  'viz without perf': {},
  'perf null': { perf: null },
  'zero hint': { perf: { budgetMs: 0, minLevel: 0 } },
  'nonsense hint': { perf: { budgetMs: NaN, minLevel: '3' } },
  'negative and infinite': { perf: { budgetMs: -4, minLevel: -Infinity } },
  'budget looser than its own': { perf: { budgetMs: 50, minLevel: 0 } },
  'frozen viz': Object.freeze({ perf: { budgetMs: 0, minLevel: 0 } }),
};

/** What must stay true of the patched governor on every frame, whatever it has
 *  learned. `before` is its state before the frame; `lost` says the context was
 *  replaced on this frame, which makes it forget. Returns true when the frame
 *  was a raise that a remembered failure had to allow. */
function checkInvariants(g, before, timer, lost, where) {
  const top = g.steps.length - 1;
  assert.ok(Number.isInteger(g.step) && g.step >= 0 && g.step <= top, `${where}: step ${g.step}`);
  assert.equal(g.scale, g.steps[g.step], where);
  assert.equal(g.level, g.step, where);
  for (const f of ['ms', 'over', 'under', 'dtMs', 'upWait', 'sinceUp', 'paced']) assert.ok(Number.isFinite(g[f]) && g[f] >= 0, `${where}: ${f} ${g[f]}`);
  assert.ok(Math.abs(g.step - before.step) <= 1, `${where}: jumped ${before.step} to ${g.step}`);
  const memory = lost ? [] : before.fail;
  // A failure is only ever recorded for the raise that was just undone.
  for (let k = 0; k <= top; k++) {
    if (g.fail[k] > 0 && !(memory[k] > 0)) {
      assert.equal(k, before.step, `${where}: failure recorded for level ${k} while at ${before.step}`);
      assert.equal(g.step, k + 1, where);
    }
  }
  // A raise made because things looked easy (the only kind that zeroes sinceUp).
  if (g.step === before.step - 1 && g.sinceUp === 0) {
    const failedAt = memory[g.step];
    if (failedAt > 0) {
      if (timer) assert.ok(g.upMs < failedAt * 0.8, `${where}: raised at ${g.upMs} ms though it failed from ${failedAt}`);
      else assert.fail(`${where}: raised to level ${g.step} again with no timer to say it is cheaper now`);
      return true;
    }
  }
  return false;
}

for (const timer of [true, false]) {
  test(`no hint: identical to the original until it has something to remember, ${timer ? 'timer' : 'no-timer'} path`, () => {
    // The patched governor also remembers a raise that did not hold and a frame
    // rate the host is pacing (governor-flap.test.mjs). Until then it must
    // decide exactly as the original. So each random sequence is compared field
    // by field up to that point; after it, the patched governor runs on alone
    // for a while under the invariants above; then a new sequence starts from a
    // new seed. Only compared frames count towards the 40,000 per combination.
    // With a timer a raise needs seconds of easy frames, so the run after the
    // two differ has to be long enough to contain some; far fewer sequences get
    // that far on this path, so the longer run costs little.
    const COMPARE = 40000, AFTER = timer ? 12000 : 1500;
    let seed = 1, moves = 0, sequences = 0, diverged = 0, framesAfter = 0, raisesAfter = 0, allowedRetries = 0;
    const levels = new Set(), prefixes = [], seeds = new Set();
    for (const [name, viz] of Object.entries(NO_HINT)) {
      for (const opts of [{ budgetMs: 7 }, { budgetMs: 8, steps: [1, 0.86, 0.75, 0.66] }]) {
        let done = 0;
        while (done < COMPARE) {
          seeds.add(seed);
          const rand = prng(seed++);
          sequences++;
          const a = rig(ORIGINAL, { opts, timer });
          const b = rig(PATCHED, { opts, timer, viz });
          let gpu = 5, dt = 1 / 60, left = 0, last = 0, same = true, tail = 0, prefix = 0;
          for (let i = 0; same ? done < COMPARE : tail < AFTER; i++) {
            if (left-- <= 0) {                  // a new spell of load: light, heavy or in between
              left = 60 + rand() * 1500;
              gpu = [1, 3, 6, 9, 16, 50][Math.floor(rand() * 6)];
              dt = [1 / 144, 1 / 60, 1 / 60, 1 / 45, 1 / 30, 1 / 12][Math.floor(rand() * 6)];
            }
            const noise = 0.7 + rand() * 0.6, ready = rand() > 0.2, disjoint = rand() < 0.02;
            const d = rand() < 0.002 ? 0.5 : dt * (0.9 + rand() * 0.2);
            const lost = rand() < 0.0002;
            const before = { step: b.gov.step, fail: Array.from(b.gov.fail) };
            for (const r of same ? [a, b] : [b]) {
              r.hw.gpu = gpu * noise * r.gov.scale * r.gov.scale;
              r.hw.ready = ready; r.hw.disjoint = disjoint;
              if (lost) { r.ctx.glGen++; r.hw.open = false; }
              r.frame(timer ? d : d * r.gov.scale);   // lowering helps here, as it does on a slow GPU
            }
            const where = `${name}: seed ${seed - 1}: frame ${i}`;
            if (checkInvariants(b.gov, before, timer, lost, where)) allowedRetries++;
            if (!same) {
              tail++; framesAfter++;
              if (b.gov.step < before.step) raisesAfter++;
              continue;
            }
            for (const f of FIELDS) {
              if (a.gov[f] !== b.gov[f]) assert.fail(`${where}: ${f} ${a.gov[f]} became ${b.gov[f]}`);
            }
            done++; prefix++;
            if (a.gov.step !== last) { moves++; last = a.gov.step; }
            levels.add(last);
            if (b.gov.fail.some((x) => x > 0) || b.gov.paced > 0) { same = false; diverged++; }
          }
          prefixes.push(prefix);
        }
      }
    }
    prefixes.sort((x, y) => x - y);
    assert.equal(seeds.size, sequences, 'every sequence has its own seed');
    assert.ok(moves > 100, `the compared frames only moved the governor ${moves} times`);
    assert.equal(levels.size, 5, 'the compared frames visit every step');
    // The comparison must not be many copies of the same short opening.
    assert.ok(prefixes[Math.floor(prefixes.length / 2)] >= 600, `half the compared runs are under ${prefixes[Math.floor(prefixes.length / 2)]} frames`);
    assert.ok(prefixes[prefixes.length - 1] >= 5000, `the longest compared run is ${prefixes[prefixes.length - 1]} frames`);
    assert.ok(diverged >= 8, `only ${diverged} sequences reached the point where the two differ`);
    assert.ok(framesAfter >= 8 * AFTER * 0.5 && raisesAfter > 0, `after they differ: ${framesAfter} frames, ${raisesAfter} raises`);
    // Not required to be above zero here: a raise that a remembered failure
    // allows needs the cost to fall by a fifth, which governor-flap.test.mjs
    // sets up on purpose. Reported so a reader can see whether it happened.
    test.diagnostic?.(`sequences ${sequences}, diverged ${diverged}, compared-run lengths min/median/max ${prefixes[0]}/${prefixes[Math.floor(prefixes.length / 2)]}/${prefixes[prefixes.length - 1]}, raises after divergence ${raisesAfter}, of which allowed by memory ${allowedRetries}`);
    console.log(`  [${timer ? 'timer' : 'no-timer'}] sequences ${sequences}, diverged ${diverged}, compared-run lengths min/median/max ${prefixes[0]}/${prefixes[Math.floor(prefixes.length / 2)]}/${prefixes[prefixes.length - 1]}, moves ${moves}, frames after divergence ${framesAfter}, raises after ${raisesAfter}, allowed by memory ${allowedRetries}`);
  });
}

test('a host budget steps down where the original would not, and stops at the end', () => {
  const viz = { perf: { budgetMs: 2, minLevel: 0 } };
  const a = rig(ORIGINAL, { opts: { budgetMs: 9 } });
  const b = rig(PATCHED, { opts: { budgetMs: 9 }, viz });
  a.hw.gpu = b.hw.gpu = 5;                      // under 9, over 2, and no step helps
  a.run(60); b.run(60);
  assert.equal(a.gov.step, 0);
  assert.equal(b.gov.step, 4);
  assert.equal(b.gov.scale, 0.5);
  viz.perf = null;                              // the bundle's own budget applies again
  b.hw.gpu = 1;
  b.run(400);
  assert.equal(b.gov.step, 0);
});

test('the host budget also decides when to step back up', () => {
  const viz = { perf: { budgetMs: 3, minLevel: 0 } };
  const r = rig(PATCHED, { opts: { budgetMs: 9 }, viz });
  r.hw.gpu = 6; r.run(3);
  const low = r.gov.step;
  assert.ok(low > 0);
  r.hw.gpu = 2; r.run(120);                     // under half of 9, but not under half of 3
  assert.equal(r.gov.step, low);
});

for (const timer of [true, false]) {
  const path_ = timer ? 'timer' : 'no-timer';

  test(`floor: at once, never passed, lifted slowly (${path_})`, () => {
    const viz = { perf: { budgetMs: 0, minLevel: 0 } };
    const r = rig(PATCHED, { opts: { budgetMs: 9 }, timer, viz });
    r.hw.gpu = 0.5;
    r.run(5);
    assert.equal(r.gov.step, 0);
    viz.perf = { budgetMs: 0, minLevel: 3 };
    r.frame();
    assert.equal(r.gov.step, 3);
    assert.equal(r.gov.level, 3);
    assert.equal(r.gov.scale, 0.6);
    for (let i = 0; i < 60 * 300; i++) { r.frame(); assert.equal(r.gov.step, 3); }

    // Five easy minutes at the floor must not have been saved up.
    const wait = timer ? 5 : 20;
    viz.perf = { budgetMs: 0, minLevel: 1 };
    const seen = [];
    let t = 0;
    for (let last = 3; t < 200; t += 1 / 60) {
      r.frame();
      assert.ok(r.gov.step >= 1);
      if (r.gov.step !== last) { seen.push([r.gov.step, t]); last = r.gov.step; }
    }
    assert.deepEqual(seen.map((s) => s[0]), [2, 1]);
    assert.ok(seen[0][1] >= wait - 0.1, `first step up after ${seen[0][1]} s`);
    assert.ok(seen[1][1] - seen[0][1] >= wait - 0.1);
  });

  test(`floor: applies on a stalled frame too (${path_})`, () => {
    const viz = { perf: { budgetMs: 0, minLevel: 2 } };
    const r = rig(PATCHED, { timer, viz });
    r.frame(0.25);
    assert.equal(r.gov.step, 2);
  });

  test(`floor: clamps to a 4-entry ladder (${path_})`, () => {
    const viz = { perf: { budgetMs: 0.1, minLevel: 4 } };
    const r = rig(PATCHED, { opts: { budgetMs: 7, steps: [1, 0.85, 0.72, 0.6] }, timer, viz });
    r.hw.gpu = 20;
    for (let i = 0; i < 6000; i++) {
      r.frame(i % 2 ? 1 / 60 : 1 / 25);
      assert.equal(r.gov.step, 3);
      assert.equal(r.gov.scale, 0.6);
    }
  });
}

test('floor: a failed frame-time probe does not climb past it', () => {
  for (const [when, floor] of [['before the probe', 1], ['during the probe, at its step', 2]]) {
    const viz = { perf: { budgetMs: 0, minLevel: 1 } };
    const r = rig(PATCHED, { timer: false, viz });
    let guard = 0;
    while (!(r.gov.probe > 0)) { r.frame(1 / 30); assert.ok(++guard < 1000); }
    assert.equal(r.gov.step, 2);
    viz.perf = { budgetMs: 0, minLevel: floor };
    while (r.gov.probe > 0) r.frame(1 / 30);    // paced at 30 fps, so lowering cannot help
    assert.equal(r.gov.step, floor, when);
    assert.ok(r.gov.lock > 0, when);
  }
  // A floor that moves the step mid-probe calls the probe off.
  const viz = { perf: null };
  const r = rig(PATCHED, { timer: false, viz });
  while (!(r.gov.probe > 0)) r.frame(1 / 30);
  viz.perf = { budgetMs: 0, minLevel: 4 };
  r.frame(1 / 30);
  assert.equal(r.gov.step, 4);
  assert.equal(r.gov.probe, 0);
});

test('viz.stats is one object, always finite', () => {
  for (const timer of [true, false]) {
    const viz = { perf: { budgetMs: 3, minLevel: 0 } };
    const r = rig(PATCHED, { timer, viz });
    r.frame();
    const stats = viz.stats;
    assert.ok(stats);
    const rand = prng(99);
    let peak = 0;
    for (let i = 0; i < 5000; i++) {
      r.hw.gpu = rand() * 12;
      r.hw.disjoint = rand() < 0.1;
      if (i === 2500) { r.ctx.glGen++; r.hw.open = false; }
      r.frame(rand() < 0.01 ? 0.4 : 1 / 60);
      assert.equal(viz.stats, stats);
      for (const k of ['gpuMs', 'level', 'scale']) assert.ok(Number.isFinite(stats[k]), k);
      assert.equal(stats.level, r.gov.level);
      assert.equal(stats.scale, r.gov.scale);
      peak = Math.max(peak, stats.gpuMs);
    }
    assert.equal(peak > 0, timer);
  }
});

test('a frozen, null or read-only viz never throws', () => {
  const readOnly = Object.defineProperty({}, 'stats', { get: () => null });
  for (const strict of [false, true]) {
    for (const viz of [undefined, null, Object.freeze({}), readOnly]) {
      const r = rig(PATCHED, { viz, strict });
      r.run(1);
      assert.equal(r.gov.step, 0);
    }
  }
});
