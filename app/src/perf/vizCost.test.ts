import test from 'node:test';
import assert from 'node:assert/strict';
import { ACK_TIMEOUT_MS, createFrameLedger } from '../sandbox/backPressure';
import { addDrawn, addSent, createVizCost, rateLabel, takeCost } from './vizCost';
import * as debug from './debug';

test('viz cost: rate and handler time', () => {
  const c = createVizCost('a', 0);
  for (let i = 0; i < 90; i++) addDrawn(c, { ms: i % 2 ? 1 : 3, level: 1, scale: 0.85 }, 1920, 1080, i * (1000 / 30));
  const r = takeCost(c, 3000, 3000);
  assert.equal(r.fps, 30);
  assert.equal(r.ms, 2);
  assert.equal(r.maxMs, 3);
  assert.deepEqual([r.width, r.height], [1920, 1080]);
  assert.equal(r.gpuMs, null);
  assert.deepEqual([r.level, r.scale], [1, 0.85]);
});

test('viz cost: the session log takes each stretch once', () => {
  const c = createVizCost('a', 0);
  for (let i = 0; i < 60; i++) addDrawn(c, { ms: 2, gpuMs: 4, level: 1, scale: 0.85 }, 100, 50, i * 33);
  assert.deepEqual(takeCost(c, 2000, 2000), {
    name: 'a', fps: 30, partial: false, stalled: false, sent: 0, answered: 60, ms: 2, maxMs: 2, gpuMs: 4, level: 1, scale: 0.85, width: 100, height: 50,
  });
  const next = takeCost(c, 2000, 4000);
  assert.deepEqual([next.fps, next.partial], [0, false], 'drew nothing');
  assert.equal(next.ms, null);
  assert.deepEqual([next.gpuMs, next.level, next.scale], [null, null, null], 'a held picture has no current figures');
  addDrawn(c, { ms: 1, gpuMs: 6, level: 2, scale: 0.7 }, 100, 50, 4100);
  const again = takeCost(c, 2000, 6000);
  assert.deepEqual([again.gpuMs, again.level, again.scale], [6, 2, 0.7], 'they return with the next picture');
});

/** Draw at `fps` from `from` until `to`. */
function drawAt(c: ReturnType<typeof createVizCost>, fps: number, from: number, to: number) {
  for (let i = 0; from + i * (1000 / fps) < to - 1e-6; i++) {
    addDrawn(c, { ms: 1, gpuMs: 4, level: 1, scale: 0.85 }, 1, 1, from + i * (1000 / fps));
  }
}

test('viz cost: a steady rate is a rate, however low', () => {
  for (const fps of [60, 30, 12, 3]) for (const phase of [0, 0.5, 0.95]) {
    const c = createVizCost('a', 0);
    drawAt(c, fps, (phase * 1000) / fps, 10_000);
    takeCost(c, 2000, 10_000);
    drawAt(c, fps, 10_000 + (phase * 1000) / fps, 12_000);
    const r = takeCost(c, 2000, 12_000);
    assert.equal(r.partial, false, `${fps} fps, phase ${phase}`);
    assert.ok(Math.abs(r.fps! - fps) <= 0.5, `${fps} fps read as ${r.fps}`);
  }
});

test('viz cost: a surface that did not draw the whole interval has no rate', () => {
  const cases: [string, [number, number, number][]][] = [
    ['resumed 0.4 s before the tick', [[60, 11_600, 12_000]]],
    ['stopped 0.5 s in', [[60, 10_000, 10_500]]],
    ['held for a second in the middle', [[60, 10_000, 10_500], [60, 11_500, 12_000]]],
    ['held, with two redraws for a resize', [[60, 11_000, 11_030]]],
    ['held, with redraws at both ends', [[60, 10_010, 10_020], [60, 11_980, 11_990]]],
    ['idling at 12 fps, then stopped', [[12, 10_000, 11_400]]],
  ];
  for (const [why, runs] of cases) {
    const c = createVizCost('a', 0);
    drawAt(c, 60, 9000, 10_000);
    takeCost(c, 2000, 10_000);
    for (const [fps, from, to] of runs) drawAt(c, fps, from, to);
    const r = takeCost(c, 2000, 12_000);
    assert.deepEqual([r.fps, r.partial], [null, true], why);
    assert.deepEqual([r.ms, r.maxMs, r.gpuMs, r.level, r.scale], [1, 1, 4, 1, 0.85], `${why}: per-frame figures stand`);
    drawAt(c, 60, 12_000, 14_000);
    const next = takeCost(c, 2000, 14_000);
    assert.deepEqual([next.fps, next.partial], [60, false], `${why}: the next full interval is measured`);
  }
});

test('viz cost: a new surface follows the same rule', () => {
  for (const [born, partial] of [[8000, false], [8200, false], [8300, true], [9000, true], [9800, true]] as const) {
    const c = createVizCost('a', 0);
    drawAt(c, 60, born, 10_000);
    const r = takeCost(c, 2000, 10_000);
    assert.equal(r.partial, partial, `born ${born - 8000} ms in`);
    assert.equal(r.fps === null, partial);
  }
});

type Cost = ReturnType<typeof createVizCost>;

test('viz cost: a rate is within 10% and one picture of the pace while drawing, or it is not given', () => {
  // Where nothing is drawn, in ms of a 2 s interval.
  const silences: [string, [number, number][]][] = [
    ['none', []],
    ['80 ms at each end', [[0, 80], [1920, 2000]]],
    ['250 ms at each end', [[0, 250], [1750, 2000]]],
    ['250 ms at each end and in the middle', [[0, 250], [900, 1150], [1750, 2000]]],
    ['150 ms in the middle', [[900, 1050]]],
    ['600 ms in the middle', [[700, 1300]]],
    ['six pieces of 100 ms', [0, 1, 2, 3, 4, 5].map((i) => [150 + i * 300, 250 + i * 300])],
    ['50 ms bursts, 250 ms holds', [0, 1, 2, 3, 4, 5, 6].map((i) => [i * 300, i * 300 + 250])],
    ['the second half', [[1000, 2000]]],
  ];
  for (const fps of [144, 60, 30, 12, 2]) for (const [why, holes] of silences) for (const phase of [0, 0.5, 0.95]) {
    // Bursts of a single picture are a slow steady rate.
    if (why.includes('bursts') && fps < 60) continue;
    const c = createVizCost('a', 0);
    for (let t = (phase * 1000) / fps; t < 2000 - 1e-6; t += 1000 / fps) {
      if (!holes.some(([a, b]) => t >= a && t < b)) addDrawn(c, { ms: 1 }, 1, 1, 10_000 + t);
    }
    const r = takeCost(c, 2000, 12_000);
    const at = `${fps} fps, silent: ${why}, phase ${phase}, read ${r.fps}`;
    if (r.fps !== null) assert.ok(Math.abs(r.fps - fps) <= fps * 0.1 + 0.5 + 1e-6, at);
    const silent = holes.reduce((sum, [a, b]) => sum + b - a, 0);
    if (silent === 0) assert.equal(r.partial, false, at);
    if (silent >= 500 && fps >= 12) assert.deepEqual([r.fps, r.partial], [null, true], at);
  }
});

test('viz cost: uneven pacing is drawing, not silence', () => {
  // 60 a second on a 144 Hz display: waits of two and three refreshes.
  const c = createVizCost('a', 0);
  let t = 0;
  for (let i = 0; t < 2000; i++) { addDrawn(c, { ms: 1 }, 1, 1, t); t += (i % 5 < 3 ? 2 : 3) * (1000 / 144); }
  const r = takeCost(c, 2000, 2000);
  assert.equal(r.partial, false);
  assert.ok(Math.abs(r.fps! - 60) <= 1, `read ${r.fps}`);
  // Every fifth picture skipped at 60: that is the rate on screen.
  const d = createVizCost('b', 0);
  for (let i = 0; i < 120; i++) if (i % 5) addDrawn(d, { ms: 1 }, 1, 1, (i * 1000) / 60);
  assert.equal(takeCost(d, 2000, 2000).fps, 48);
});

test('viz cost: one picture a second or fewer is partial in a 2 s row', () => {
  for (const fps of [1, 0.6]) {
    const d = createVizCost('b', 0);
    for (let t = 300; t < 2000; t += 1000 / fps) addDrawn(d, { ms: 1 }, 1, 1, t);
    const r = takeCost(d, 2000, 2000);
    assert.deepEqual([r.fps, r.partial, r.stalled], [null, true, false], `${fps} fps`);
    assert.ok(r.answered >= 1, 'the count is there to go by');
  }
});

/** The host's own loop at 60 a second, against a frame that answers the ones
 *  `answers` accepts, 5 ms after they were sent. */
function pump(c: Cost, ledger: ReturnType<typeof createFrameLedger>, from: number, to: number, answers: (seq: number, now: number) => boolean) {
  for (let i = 0; from + (i * 1000) / 60 < to - 6; i++) {
    const now = from + (i * 1000) / 60;
    if (ledger.full(now)) continue;
    const seq = ledger.sent(now);
    addSent(c, seq, now);
    if (answers(seq, now)) {
      ledger.drawn(seq);
      addDrawn(c, { ms: 1, seq }, 1, 1, now + 5);
    }
  }
}

test('viz cost: a held picture is idle, not stalled', () => {
  const c = createVizCost('a', 0);
  pump(c, createFrameLedger(), 0, 2000, () => true);
  const drawing = takeCost(c, 2000, 2000);
  assert.deepEqual([drawing.fps, drawing.sent, drawing.answered, drawing.partial, drawing.stalled], [60, 120, 120, false, false]);
  for (let at = 4000; at <= 10_000; at += 2000) {
    const r = takeCost(c, 2000, at);
    assert.deepEqual([r.fps, r.sent, r.answered, r.partial, r.stalled], [0, 0, 0, false, false]);
    assert.equal(rateLabel(r), 'idle');
  }
});

test('viz cost: a frozen bundle is stalled for as long as it is asked', () => {
  for (const intervals of [1, 2, 5]) {
    const c = createVizCost('a', 0);
    const ledger = createFrameLedger();
    pump(c, ledger, 0, 2000, () => true);
    takeCost(c, 2000, 2000);
    for (let i = 0; i < intervals; i++) {
      const from = 2000 + i * 2000;
      // The host tries again every half second.
      pump(c, ledger, from, from + 2000, () => false);
      const r = takeCost(c, 2000, from + 2000);
      const why = `${intervals} intervals, row ${i}`;
      assert.deepEqual([r.fps, r.stalled, r.partial, r.answered], [null, true, false, 0], why);
      assert.ok(r.sent > 0 && r.sent <= 6, `${why} sent ${r.sent}`);
    }
    const thaw = 2000 + intervals * 2000;
    pump(c, ledger, thaw, thaw + 2000, () => true);
    takeCost(c, 2000, thaw + 2000); // the host's half second runs out in it
    pump(c, ledger, thaw + 2000, thaw + 4000, () => true);
    const r = takeCost(c, 2000, thaw + 4000);
    assert.deepEqual([r.fps, r.stalled, r.partial], [60, false, false], 'over');
  }
});

test('viz cost: hidden or paused with two frames unanswered is idle, not stalled', () => {
  for (const hidden of [1, 2, 5]) {
    const c = createVizCost('a', 0);
    const ledger = createFrameLedger();
    pump(c, ledger, 0, 1950, () => true);
    pump(c, ledger, 1950, 2000, () => false);
    assert.equal(takeCost(c, 2000, 2000).fps !== null, true, 'they were only just sent');
    for (let i = 1; i <= hidden; i++) {
      const r = takeCost(c, 2000, 2000 + i * 2000);
      assert.deepEqual([r.fps, r.stalled, r.partial, r.sent, r.answered], [0, false, false, 0, 0], `row ${i} of ${hidden}`);
    }
    // Shown again halfway through a row: the time hidden was not a wait.
    const shown = 2000 + hidden * 2000 + 1000;
    pump(c, ledger, shown, shown + 1000, () => true);
    const back = takeCost(c, 2000, shown + 1000);
    assert.deepEqual([back.fps, back.partial, back.stalled], [null, true, false], 'shown again');
    pump(c, ledger, shown + 1000, shown + 3000, () => true);
    assert.equal(takeCost(c, 2000, shown + 3000).fps, 60);
  }
  // The late answers arrive after all, with nothing asked: neither idle nor stalled.
  const c = createVizCost('b', 0);
  addSent(c, 1, 1990);
  takeCost(c, 2000, 2000);
  takeCost(c, 2000, 4000);
  addDrawn(c, { ms: 1, seq: 1 }, 1, 1, 5000);
  const late = takeCost(c, 2000, 6000);
  assert.deepEqual([late.fps, late.partial, late.stalled, late.sent, late.answered], [null, true, false, 0, 1]);
  assert.equal(takeCost(c, 2000, 8000).fps, 0);
});

/** One 2 s row of answers at these times (ms into the row). */
function rowOf(times: number[]) {
  const c = createVizCost('a', 0);
  times.forEach((t, i) => {
    addSent(c, i + 1, 10_000 + t - 2);
    addDrawn(c, { ms: 1, seq: i + 1 }, 1, 1, 10_000 + t);
  });
  return takeCost(c, 2000, 12_000);
}

/** Waits repeated in turn, from `start` into the row. */
function pattern(waits: number[], start: number, skip = 0): number[] {
  const out: number[] = [];
  for (let t = start, i = skip; t < 2000 - 1e-6; i++) { out.push(t); t += waits[i % waits.length]!; }
  return out;
}

const V60 = 1000 / 60;
const V144 = 1000 / 144;

test('viz cost: a rate that changes inside the row is not given as one', () => {
  for (const [a, b] of [[60, 30], [144, 60], [120, 60], [60, 25], [30, 12], [30, 60], [60, 144], [12, 60]] as const) {
    for (const at of [500, 600, 900, 1000, 1100, 1500, 1600]) for (const phase of [0.1, 0.5, 0.9]) {
      const times: number[] = [];
      for (let t = (phase * 1000) / a; t < 2000; t += 1000 / (t < at ? a : b)) times.push(t);
      const r = rowOf(times);
      assert.deepEqual([r.fps, r.partial, r.stalled], [null, true, false], `${a} then ${b} at ${at}, phase ${phase}`);
      assert.equal(r.answered, times.length);
    }
  }
});

test('viz cost: a dip of half a second is a change of rate too', () => {
  for (const from of [0, 250, 500, 777, 1100, 1500]) {
    const times: number[] = [];
    for (let t = 3; t < 2000; t += t >= from && t < from + 500 ? 2 * V60 : V60) times.push(t);
    assert.equal(rowOf(times).partial, true, `at ${from}`);
  }
});

test('viz cost: a steady pace has a rate, even or not, wherever the row starts', () => {
  const paces: [string, number[]][] = [
    ['240', [1000 / 240]], ['144', [V144]], ['60', [V60]], ['30', [2 * V60]], ['25', [40]], ['12', [1000 / 12]], ['3', [1000 / 3]], ['2', [500]],
    ['144 Hz, gaps of 7 and 14', [V144, 2 * V144]],
    ['120 on 144 Hz', [V144, V144, V144, V144, 2 * V144]],
    ['60 on 144 Hz', [2, 2, 2, 3, 3].map((n) => n * V144)],
    ...[3, 4, 5, 10].flatMap((k): [string, number[]][] => [
      [`60, every ${k}th skipped`, [...Array<number>(k - 2).fill(V60), 2 * V60]],
      [`144, every ${k}th skipped`, [...Array<number>(k - 2).fill(V144), 2 * V144]],
    ]),
    ['7 fps, waits a tenth off', [130, 156]],
  ];
  for (const [why, waits] of paces) for (let skip = 0; skip < waits.length; skip++) for (const phase of [0, 0.3, 0.6, 0.9]) {
    const r = rowOf(pattern(waits, phase * waits[skip]!, skip));
    const mean = (1000 * waits.length) / waits.reduce((a, b) => a + b, 0);
    assert.deepEqual([r.partial, r.stalled], [false, false], `${why}, phase ${skip + phase}`);
    assert.ok(Math.abs(r.fps! - mean) <= 1, `${why} read as ${r.fps}`);
  }
});

test('viz cost: answers that come in bunches are pictures all the same', () => {
  for (const waits of [[0.5, 2 * V60 - 0.5], [3, 2 * V60 - 3], [0, 0, 3 * V60]]) for (const start of [0, 5, 14]) for (const skip of [0, 1]) {
    const r = rowOf(pattern(waits, start, skip));
    assert.equal(r.partial, false, `${waits}, start ${start}`);
    assert.ok(Math.abs(r.fps! - 60) <= 1, `${waits} read as ${r.fps}`);
    const held = rowOf(pattern(waits, start, skip).filter((t) => t < 900 || t >= 1150));
    assert.deepEqual([held.fps, held.partial], [null, true], 'a hold of 250 ms still shows');
  }
  // A bunch lasts a few ms from its first answer, so a flood does not become one moment.
  const flood = rowOf(pattern([1], 0));
  assert.deepEqual([flood.fps, flood.partial], [1000, false]);
});

test('viz cost: one block or hold of a tenth of a second leaves the rate', () => {
  for (const at of [100, 440, 500, 560, 940, 1000, 1310, 1500, 1700]) {
    // The app's own thread was blocked: the answers come late, all at once.
    const blocked = rowOf(pattern([V60], 3).map((t) => (t > at && t < at + 120 ? at + 120 + (t - at) * 0.001 : t)));
    assert.deepEqual([blocked.fps, blocked.partial], [60, false], `blocked at ${at}`);
    const held = rowOf(pattern([V60], 3).filter((t) => t < at || t >= at + 120));
    assert.equal(held.partial, false, `held at ${at}`);
    assert.ok(held.fps! >= 56 && held.fps! < 57, `read ${held.fps}`);
    const longer = rowOf(pattern([V60], 3).filter((t) => t < at || t >= at + 250));
    assert.equal(longer.partial, true, `held for longer at ${at}`);
  }
});

test('viz cost: a freeze that starts or ends inside a row leaves it without a rate', () => {
  const c = createVizCost('a', 0);
  const ledger = createFrameLedger();
  pump(c, ledger, 0, 1000, () => true);
  pump(c, ledger, 1000, 2000, () => false);
  const r = takeCost(c, 2000, 2000);
  assert.deepEqual([r.fps, r.stalled], [null, true]);
  assert.ok(r.answered >= 59, 'the pictures before it are counted');
  // Asked 0.1 s before the row ends and not answered yet: neither idle nor stalled.
  const late = createVizCost('b', 0);
  addSent(late, 1, 1900);
  const l = takeCost(late, 2000, 2000);
  assert.deepEqual([l.fps, l.partial, l.stalled], [null, true, false]);
  assert.ok(2000 - 1900 < ACK_TIMEOUT_MS);
  addDrawn(late, { ms: 1, seq: 1 }, 1, 1, 2010);
  takeCost(late, 2000, 4000);
  assert.equal(takeCost(late, 2000, 6000).fps, 0, 'answered, then held');
});

test('viz cost: a bundle that answers one frame in ten is stalled', () => {
  const c = createVizCost('a', 0);
  const ledger = createFrameLedger();
  pump(c, ledger, 0, 1000, () => true);
  takeCost(c, 1000, 1000);
  for (let from = 1000; from < 21_000; from += 2000) {
    pump(c, ledger, from, from + 2000, (seq) => seq % 10 === 0);
    const r = takeCost(c, 2000, from + 2000);
    assert.deepEqual([r.fps, r.stalled], [null, true], `at ${from}: ${r.answered} of ${r.sent}`);
  }
  // Even if the host never held back, and the answers came evenly.
  const even = createVizCost('b', 0);
  for (let seq = 1; seq <= 120; seq++) {
    addSent(even, seq, seq * 16);
    if (seq % 10 === 0) addDrawn(even, { ms: 1, seq }, 1, 1, seq * 16 + 5);
  }
  const r = takeCost(even, 2000, 2000);
  assert.deepEqual([r.fps, r.stalled, r.sent, r.answered], [null, true, 120, 12]);
});

test('viz cost: two frames merged into one picture are not a stall', () => {
  const c = createVizCost('a', 0);
  for (let seq = 1; seq <= 120; seq++) {
    addSent(c, seq, seq * 16);
    if (seq % 2 === 0) addDrawn(c, { ms: 14, seq }, 1, 1, seq * 16 + 5);
  }
  const r = takeCost(c, 2000, 2000);
  assert.deepEqual([r.fps, r.stalled, r.partial, r.sent, r.answered], [30, false, false, 120, 60]);
});

test('viz cost: perf debug switched on, or a frame replaced, halfway through', () => {
  const c = createVizCost('a', 0);
  addSent(c, 5001, 100);
  addDrawn(c, { ms: 1, seq: 4999 }, 1, 1, 101);
  addDrawn(c, { ms: 1, seq: 5001 }, 1, 1, 110);
  assert.equal(takeCost(c, 2000, 2000).stalled, false);
  assert.equal(takeCost(c, 2000, 4000).fps, 0, 'frames from before are not owed');
  addSent(c, 5002, 4100); // lost with the old frame
  addSent(c, 5003, 4200);
  addDrawn(c, { ms: 1, seq: 5003 }, 1, 1, 4210);
  takeCost(c, 2000, 6000);
  assert.equal(takeCost(c, 2000, 8000).fps, 0, 'the newest answer settles the older ones');
});

test('viz cost: the HUD says what the row says', () => {
  const c = createVizCost('a', 0);
  assert.equal(rateLabel(c.row), '—', 'no row yet');
  addSent(c, 1, 100);
  const row = takeCost(c, 2000, 2000);
  assert.equal(c.row, row);
  assert.equal(rateLabel(row), 'stalled');
  assert.equal(rateLabel({ ...row, stalled: false, partial: true }), 'partial');
  assert.equal(rateLabel({ ...row, stalled: false, fps: 0 }), 'idle');
  assert.equal(rateLabel({ ...row, stalled: false, fps: 59.96 }), '60.0/s');
});

test('viz cost: whatever a bundle sends, the figures stay sane and small', () => {
  const c = createVizCost('a', 0);
  const junk = [null, undefined, 7, 'x', {}, { ms: NaN }, { ms: -5 }, { ms: '9' }, { ms: { valueOf: () => 9 } },
    { ms: Infinity, gpuMs: -1, level: 1e9, scale: 1e9 }];
  junk.forEach((m, i) => addDrawn(c, m, 1, 1, i * 100));
  const r = takeCost(c, 1000, 1000);
  assert.equal(r.fps, junk.length);
  assert.equal(r.ms, 0);
  assert.deepEqual([r.gpuMs, r.level, r.scale], [0, 99, 8]);
  addDrawn(c, { ms: 1e12, gpuMs: 1e12 }, 1, 1, 10);
  assert.equal(takeCost(c, 1000, 2000).maxMs, 10_000);
  for (let i = 0; i < 50_000; i++) addDrawn(c, { ms: 0 }, 1, 1, i);
  assert.ok(JSON.stringify(c).length < 2000, 'a flood of answers takes no more memory');
});

test('debug: visualizer costs are kept only while perf debug is on', () => {
  const key = {};
  debug.recordVizCost(key, 'a', { ms: 1 }, 10, 10);
  debug.recordVizSent(key, 'a', 1);
  debug.enable();
  try {
    assert.deepEqual(debug.getSnapshot().vizCosts, []);
    debug.recordVizCost(key, 'a', { ms: 1 }, 10, 10);
    debug.recordVizCost({}, 'a', { ms: 1 }, 20, 20);
    assert.equal(debug.getSnapshot().vizCosts.length, 2, 'same bundle, two surfaces');
    assert.deepEqual(debug.getSnapshot().vizCosts.map(rateLabel), ['—', '—'], 'nothing to show before the first row');
    const logged = debug.collectSessionSample().viz!;
    assert.equal(logged.length, 2);
    debug.recordVizCost(key, 'a', { ms: 9 }, 10, 10);
    assert.deepEqual(debug.getSnapshot().vizCosts, logged, 'the HUD shows the newest log row, until the next one');
    debug.recordVizCost(key, 'b', { ms: 1 }, 10, 10);
    assert.deepEqual(debug.getSnapshot().vizCosts.map((c) => c.name).sort(), ['a', 'b'], 'a switch starts afresh');
    const frozen = {};
    debug.recordVizSent(frozen, 'c', 1);
    assert.equal(debug.getSnapshot().vizCosts.length, 3, 'a bundle that never answers has a row too');
    debug.dropVizCost(frozen);
    debug.dropVizCost(key);
    assert.equal(debug.getSnapshot().vizCosts.length, 1);
  } finally {
    debug.disable();
  }
  assert.deepEqual(debug.getSnapshot().vizCosts, []);
});

test('debug: a crowded sample keeps the rows that matter and says how many it left out', () => {
  debug.enable();
  try {
    // Ten answered in the last interval and are held now; one owes an answer.
    for (let i = 0; i < 10; i++) debug.recordVizCost({}, `held ${i}`, { ms: 1 }, 1, 1);
    debug.collectSessionSample();
    debug.recordVizSent({}, 'asked', 1);
    const s = debug.collectSessionSample();
    assert.equal(s.viz?.length, 8);
    assert.equal(s.viz?.[0]?.name, 'asked');
    assert.equal(s.vizCut, 3);
  } finally {
    debug.disable();
  }
});
