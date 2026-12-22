// An open problem, written down as tests so it is not forgotten.
//
// The kit governor steps quality down when a frame costs more than its budget
// and back up when the cost is under half of it. If one step saves more than
// half the cost (it changes anti-aliasing or counts as well as resolution), it
// keeps going down and up for as long as it runs. These tests show the ORIGINAL
// governor doing that in a model, and show that the block this tool installs
// (the host hint only) behaves the same: the tool does not fix it.
//
// A fix was tried and is held: see held/README.md. Whether any real bundle on
// any real graphics card has such a step is not known. The model is the
// governor's own code driven by made-up costs; it is not a measurement.
//
// Run: node --test scripts/viz-perf/governor-open-problem.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simulate } from './rig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(HERE, f), 'utf8').replace(/\r\n/g, '\n');
const ORIGINAL = read('fixtures/governor-kit.js');
const INSTALLED = read('governor-host-hint.v1.js');

const B = 8, TEN_MIN = 600;
const strong = { aa: [4, 4, 2, 0, 0], aaCost: { 4: 1, 2: 0.65, 0: 0.45 } };
const mild = { aa: [4, 4, 2, 0, 0], aaCost: { 4: 1, 2: 0.85, 0: 0.7 } };
const late = (moves) => moves.filter((m) => m.t > TEN_MIN / 2).length;

for (const [name, model] of [
  ['between levels 1 and 2', { ...strong, fillMs: 1.43 * B }],
  ['between levels 2 and 3', { ...strong, fillMs: 3.03 * B }],
]) {
  test(`OPEN: a step that saves over half keeps the governor changing level ${name}`, () => {
    const a = simulate(ORIGINAL, { model, seconds: TEN_MIN, budgetMs: B });
    const b = simulate(INSTALLED, { model, seconds: TEN_MIN, budgetMs: B });
    assert.ok(late(a.moves) >= 4, `only ${late(a.moves)} changes in the last five minutes`);
    assert.deepEqual(b.moves, a.moves, 'the installed block does not change this');
  });
}

test('where a step saves less than half, the governor settles and stays', () => {
  for (const model of [{ fillMs: 1.43 * B }, { ...mild, fillMs: 1.43 * B }, { ...mild, fillMs: 3.03 * B }]) {
    const a = simulate(ORIGINAL, { model, seconds: TEN_MIN, budgetMs: B });
    const b = simulate(INSTALLED, { model, seconds: TEN_MIN, budgetMs: B });
    assert.equal(late(a.moves), 0);
    assert.deepEqual(b.moves, a.moves);
  }
});

test('OPEN, no GPU timer: under a 30 fps host cap it lowers quality again and again to find out', () => {
  const o = { model: { fillMs: 2 }, seconds: TEN_MIN, fps: 30, timer: false };
  const a = simulate(ORIGINAL, o), b = simulate(INSTALLED, o);
  assert.ok(a.moves.length >= 6, `${a.moves.length} changes`);
  assert.deepEqual(b.moves, a.moves);
});

test('OPEN, no GPU timer: it keeps going back to a level that cannot hold the frame rate', () => {
  const o = { model: { fillMs: 22 }, seconds: TEN_MIN, timer: false };
  const a = simulate(ORIGINAL, o), b = simulate(INSTALLED, o);
  assert.ok(a.moves.filter((m) => m.to < m.from).length >= 3, JSON.stringify(a.moves));
  assert.deepEqual(b.moves, a.moves);
});
