// HELD CANDIDATE. Not installed by the tool. See held/README.md.
//
// Does the governor settle, or keep changing level for ever?
//
// A level change is visible (resolution, anti-aliasing) and rebuilds every
// render target, so a governor that steps down, back up and down again is
// worse than one that stays down. These tests drive the real governor code
// with a model of what each level costs. They are deliberately small: a few
// fixed cases of ten simulated minutes. No graphics card is involved, so they
// show what the logic does, not what any real scene costs.
//
// Run: node --test scripts/viz-perf/held/governor-memory.candidate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rig, simulate } from '../rig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(HERE, f), 'utf8').replace(/\r\n/g, '\n');
const ORIGINAL = read('../fixtures/governor-kit.js');
const PATCHED = read('governor-memory.candidate.js');

const B = 8;                                    // budget, ms
const TEN_MIN = 600;
// Anti-aliasing by level, the table most bundles use. `strong` is a card on
// which samples are most of the cost; `mild` one on which they are not.
const strong = { aa: [4, 4, 2, 0, 0], aaCost: { 4: 1, 2: 0.65, 0: 0.45 } };
const mild = { aa: [4, 4, 2, 0, 0], aaCost: { 4: 1, 2: 0.85, 0: 0.7 } };
const after = (moves, t) => moves.filter((m) => m.t > t);
const raises = (moves) => moves.filter((m) => m.to < m.from);

// Costs chosen so one level is just over budget and the next, because it also
// drops anti-aliasing, is under half of it: the case the old rule gets wrong.
const TRAPS = [
  ['between levels 1 and 2', { ...strong, fillMs: 1.43 * B }, 2],
  ['between levels 2 and 3', { ...strong, fillMs: 3.03 * B }, 3],
];

for (const [name, model, rest] of TRAPS) {
  test(`the original governor keeps changing level ${name}`, () => {
    const { moves } = simulate(ORIGINAL, { model, seconds: TEN_MIN, budgetMs: B });
    assert.ok(after(moves, TEN_MIN / 2).length >= 4, `only ${after(moves, TEN_MIN / 2).length} changes in the last five minutes`);
  });

  test(`the patched governor tries the raise once ${name}, then stays`, () => {
    const { moves, gov } = simulate(PATCHED, { model, seconds: TEN_MIN, budgetMs: B });
    assert.equal(raises(moves).length, 1, JSON.stringify(moves));
    assert.equal(after(moves, 60).length, 0, JSON.stringify(after(moves, 60)));
    assert.equal(gov.level, rest);
  });

  test(`the patched governor stays put ${name} with noisy readings`, () => {
    for (const seed of [1, 2, 3]) {
      const { moves, gov } = simulate(PATCHED, { model, seconds: TEN_MIN, budgetMs: B, noise: 0.15, seed });
      assert.ok(raises(moves).length <= 1, `seed ${seed}: ${JSON.stringify(moves)}`);
      assert.equal(after(moves, TEN_MIN / 2).length, 0, `seed ${seed}`);
      assert.equal(gov.level, rest, `seed ${seed}`);
    }
  });
}

test('where a step saves less than half, both governors settle the same way', () => {
  for (const model of [{ fillMs: 1.43 * B }, { ...mild, fillMs: 1.43 * B }, { ...mild, fillMs: 3.03 * B }]) {
    const a = simulate(ORIGINAL, { model, seconds: TEN_MIN, budgetMs: B });
    const b = simulate(PATCHED, { model, seconds: TEN_MIN, budgetMs: B });
    assert.deepEqual(b.moves, a.moves);
    assert.equal(raises(a.moves).length, 0);
  }
});

test('a remembered failure does not stop quality returning when the scene gets lighter', () => {
  // Five minutes in the trap, then the music calms and everything costs 35% less.
  const model = { ...strong, fillMs: 1.43 * B };
  const { moves, gov } = simulate(PATCHED, { model, seconds: TEN_MIN, budgetMs: B, load: (t) => (t < 300 ? 1 : 0.65) });
  assert.equal(raises(after(moves, 300)).length, 1, JSON.stringify(moves));
  assert.equal(gov.level, 1, 'level 1 now fits the budget, level 0 still does not');
  assert.equal(after(moves, 400).length, 0);
});

test('a resized tile, a new context or a new host budget lets the raise be tried again', () => {
  const model = { ...strong, fillMs: 1.43 * B };
  for (const change of ['resize', 'context', 'budget']) {
    const viz = { perf: null };
    const r = rig(PATCHED, { opts: { budgetMs: B }, viz });
    const run = (seconds) => {
      let ups = 0, last = r.gov.step;
      for (let t = 0; t < seconds; t += 1 / 60) {
        r.hw.gpu = model.fillMs * r.gov.scale ** 2 * model.aaCost[model.aa[r.gov.level]];
        r.frame(1 / 60);
        if (r.gov.step < last) ups++;
        last = r.gov.step;
      }
      return ups;
    };
    assert.equal(run(300), 1, change);
    assert.equal(run(300), 0, `${change}: nothing changed, so no second try`);
    if (change === 'resize') r.hw.width = 1280;
    else if (change === 'context') r.ctx.glGen++;
    else viz.perf = { budgetMs: B - 0.1, minLevel: 0 };   // still a budget this cost model is trapped under
    // Same cost model, so the raise fails again: what matters is that it was tried.
    assert.equal(run(300), 1, `${change}: one more try`);
  }
});

// ---- no GPU timer: all the governor sees is when frames arrive

test('no timer, host pacing at 30 fps: the original probes again and again', () => {
  const { moves } = simulate(ORIGINAL, { model: { fillMs: 2 }, seconds: TEN_MIN, fps: 30, timer: false });
  assert.ok(moves.length >= 6, `${moves.length} changes`);
  assert.ok(after(moves, 200).length >= 2);
});

test('no timer, host pacing at 30 fps: the patched governor probes once', () => {
  const { moves, gov } = simulate(PATCHED, { model: { fillMs: 2 }, seconds: TEN_MIN, fps: 30, timer: false });
  assert.equal(moves.length, 2, JSON.stringify(moves));
  assert.equal(gov.level, 0);
});

test('no timer: when the host lifts its 30 fps cap and frames then run late, it reacts again', () => {
  const r = rig(PATCHED, { opts: { budgetMs: B }, timer: false });
  for (let t = 0; t < 60; t += 1 / 30) r.frame(1 / 30);          // paced: one probe, back to full
  assert.equal(r.gov.level, 0);
  for (let t = 0; t < 30; t += 1 / 60) r.frame(1 / 60);          // cap lifted, frames on time
  assert.equal(r.gov.paced, 0);
  for (let t = 0; t < 10; t += 0.024) r.frame(0.024 * r.gov.scale);   // a slow card: lowering helps
  assert.ok(r.gov.level > 0);
});

// A card where level 1 holds 60 fps and level 0 does not quite.
const lateAtFull = { model: { fillMs: 22 }, seconds: TEN_MIN, timer: false };

test('no timer, a level that cannot hold 60 fps: the original keeps going back to it', () => {
  const { moves } = simulate(ORIGINAL, lateAtFull);
  assert.ok(raises(moves).length >= 3, JSON.stringify(moves));
});

test('no timer, a level that cannot hold 60 fps: the patched governor tries it once', () => {
  const { moves, gov } = simulate(PATCHED, lateAtFull);
  assert.equal(raises(moves).length, 1, JSON.stringify(moves));
  assert.equal(gov.level, 1);
});

test('no context at all (the Canvas 2D fallback): the governor still runs', () => {
  const r = rig(PATCHED, { opts: { budgetMs: B }, timer: false });
  r.ctx.gl = null;
  for (let i = 0; i < 300; i++) r.frame(1 / 60);
  assert.equal(r.gov.level, 0);
});

// ---- why it is held: the reviewer's counterexamples, kept as tests of the defect.
// Each asserts what the candidate does WRONG today. When a better design makes
// one of these fail, that is progress: rewrite the assertion to the right answer.

test('KNOWN DEFECT (timer): louder music soon after a raise pins quality low for good', () => {
  // Plain resolution scaling, no trap: heavy 20 s, quiet 13 s, heavy 20 s, then quiet.
  const run = (block) => simulate(block, { model: { fillMs: 24 }, seconds: 720, budgetMs: B, load: (t) => (t < 20 ? 1 : t < 33 ? 0.2 : t < 53 ? 1 : 0.2) }).gov.level;
  assert.equal(run(ORIGINAL), 0, 'the original gets back to full quality');
  assert.ok(run(PATCHED) >= 2, 'the candidate is still low twelve minutes later');
});

test('KNOWN DEFECT (timer): a load that falls by 15% does not bring quality back', () => {
  const model = { ...strong, fillMs: 1.43 * B };
  const run = (block) => simulate(block, { model, seconds: 480, budgetMs: B, load: (t) => (t < 60 ? 1 : Math.max(0.85, 1 - 0.15 * (t - 60) / 120)) }).gov.level;
  assert.equal(run(ORIGINAL), 1);
  assert.equal(run(PATCHED), 2);
});

test('KNOWN DEFECT (no timer): one busy spell leaves quality three levels low', () => {
  const run = (block) => simulate(block, { model: { fillMs: 10 }, seconds: 840, timer: false, load: (t) => (t < 40 ? 4.5 : 1), frameMsAt: (c) => Math.max(16.7, c) }).gov.level;
  assert.equal(run(ORIGINAL), 0);
  assert.ok(run(PATCHED) >= 2);
});
