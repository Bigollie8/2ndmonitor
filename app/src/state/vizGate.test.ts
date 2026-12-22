import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrameLedger } from '../sandbox/backPressure';
import { createAnimatePace, gateFrame, oweFrames, type GateInputs } from './animatePace';
import { paceFrame } from './framePace';
import { idleFpsCap } from './idlePace';

// Drives the decision every visualizer surface runs (gateFrame, called by
// useAnimateGate) one display tick at a time, and looks at the whole sequence of
// accepted frames. The loop parks and is woken like state/frameLoop.ts.
//
// These are simulated ticks, not a display: they show what the rule does with a
// given sequence of times, not which times a real display and main thread give.

type State = ReturnType<typeof createAnimatePace>;

/** Reference: paceFrame as it was before commit 6cb02f0. A copy, not an import:
 *  a change to the live one must not move what these tests compare with. */
function paceFrameBefore6cb02f0(now: number, state: { nextDue: number }, minDelta: number): boolean {
  if (now < state.nextDue) return false;
  state.nextDue = now - state.nextDue > minDelta ? now + minDelta : state.nextDue + minDelta;
  return true;
}
/** Reference: animateFrame exactly as it was before commit 6cb02f0. Keep it
 *  frozen. Tests compare with it, so that "no worse than before" means that.
 *  It shares only the state's shape and the idle stages (idleFpsCap) with the
 *  live code: when a stage starts is not a pacing rule. */
function animateFrameBefore6cb02f0(now: number, state: State,
  blocked: boolean, live: boolean | undefined, maxFps: number,
  holdWhenQuiet = false, hidden = false): boolean {
  const off = blocked || hidden;
  const resumed = state.blocked && !off;
  const audioReturned = live === true && !state.live;
  if (live || resumed) state.lastLiveAt = now;
  state.live = live === true;
  state.blocked = off;
  if (!off) state.introMs = Math.max(0, state.introMs - Math.min(250, now - state.seenAt));
  state.seenAt = now;
  if (resumed && holdWhenQuiet) state.owed = Math.max(state.owed, 2);
  state.parked = false;
  if (state.owed > 0 && !hidden) {
    state.owed--;
    state.nextDue = now;
    return true;
  }
  if (off || (holdWhenQuiet && live === false && state.introMs <= 0)) {
    state.parked = true;
    return false;
  }
  const idleCap = live === false ? idleFpsCap(now - state.lastLiveAt) : null;
  const cap = Math.min(maxFps > 0 ? maxFps : Infinity, idleCap ?? Infinity);
  const interval = Number.isFinite(cap) ? 1000 / cap : 0;
  if (resumed || audioReturned || interval !== state.interval) state.nextDue = now;
  state.interval = interval;
  return interval === 0 || paceFrameBefore6cb02f0(now, state, interval);
}
/** The reference behind the same inputs. Only used with a global cap alone. */
const referenceGate: typeof gateFrame = (now, state, surface, globalMaxFps, holdWhenQuiet, resting, hidden) =>
  animateFrameBefore6cb02f0(now, state, !!surface.paused || (!!surface.followSound && resting),
    surface.liveRef?.current.live, globalMaxFps, !!surface.followSound && holdWhenQuiet, hidden);

/** How late a tick's callback reads the clock, ms, from a random 0..1. */
interface Wobble { name: string; max: number; late(r: number): number }
const SMALL: Wobble = { name: 'uniform 0-0.4 ms', max: 0.4, late: (r) => r * 0.4 };
const WIDE: Wobble = { name: 'uniform 0-2 ms', max: 2, late: (r) => r * 2 };
// One-sided with a long tail, as a busy main thread delays a callback.
const TAIL: Wobble = { name: 'long tail, mean 1 ms', max: 9.3, late: (r) => -Math.log(1 - r * 0.9999) };

// The same, and one tick in a hundred is 15 to 40 ms late.
const HITCHES: Wobble = { name: 'long tail and 1% hitches of 15-40 ms', max: 40,
  late: (r) => (r < 0.01 ? 15 + r * 2500 : TAIL.late((r - 0.01) / 0.99)) };

const seedsOf = (count: number) => Array.from({ length: count }, (_, k) => 1000 + k * 7919);
let simulated = 0;

interface RigOptions { surface?: GateInputs; cap?: number; wobble?: Wobble; seed?: number; gate?: typeof gateFrame }
const nextSeed = (seed: number) => (seed * 16807) % 2147483647;
function rig(hz: number, { surface = {}, cap = 0, wobble = SMALL, seed = 7, gate = gateFrame }: RigOptions) {
  const live = { current: { live: true } };
  const app = { globalCap: cap, hold: false, resting: false, hidden: false };
  const inputs: GateInputs = { liveRef: live, ...surface };
  const state = createAnimatePace(0);
  const tick = 1000 / hz;
  const frames: number[] = [];
  let n = 0, stalled = 0, last = 0, awake = true, asked = 0;
  return {
    state, app, inputs, live, frames, tick, wobble,
    now: () => n * tick + stalled,
    asked: () => asked,
    /** What every real change does: take effect, then wake a parked loop. */
    change(apply: () => void) { apply(); awake = true; },
    /** No ticks at all for `ms`. */
    stall(ms: number) { stalled += ms; },
    /** Run `ticks` display ticks and return the frames accepted in them. */
    run(ticks: number): number[] {
      const from = frames.length;
      for (let i = 0; i < ticks; i++, n++) {
        seed = nextSeed(seed);
        if (!awake) continue;
        // The clock does not run backwards when one callback is very late.
        const now = last = Math.max(last, n * tick + stalled + wobble.late(seed / 2147483647));
        asked++; simulated++;
        if (gate(now, state, inputs, app.globalCap, app.hold, app.resting, app.hidden)) frames.push(now);
        else awake = !state.parked;
      }
      return frames.slice(from);
    },
  };
}
type Rig = ReturnType<typeof rig>;

const gaps = (frames: number[]) => frames.slice(1).map((t, i) => t - frames[i]!);
const ticksIn = (r: Rig, s: number) => Math.round((s * 1000) / r.tick);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const spread = (xs: number[]) => { const m = sum(xs) / xs.length; return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / xs.length); };

/** Gaps under half an interval: two pictures where the eye expects one. */
const bunched = (frames: number[], cap: number) => gaps(frames).filter((g) => g < 500 / cap).length;

/** Most frames in any window of `ms`. */
function busiest(frames: number[], ms: number): number {
  let most = 0;
  for (let from = 0, to = 0; to < frames.length; to++) {
    while (frames[to]! - frames[from]! >= ms) from++;
    most = Math.max(most, to - from + 1);
  }
  return most;
}
/** Never more than one frame above the cap, over a second or a fifth of one. */
function assertCapHeld(frames: number[], cap: number, why: string) {
  for (const ms of [1000, 200]) {
    const most = busiest(frames, ms), allowed = Math.ceil((cap * ms) / 1000 - 1e-6) + 1;
    assert.ok(most <= allowed, `${why}: ${most} frames in ${ms} ms, at most ${allowed} under a cap of ${cap}`);
  }
}
/** Moving under one cap: no gap over two intervals, or over an interval and a
 *  tick; none under an interval less the tick a frame may have waited for. */
function assertMoving(r: Rig, frames: number[], cap: number, why: string) {
  assert.ok(frames.length >= 3, `${why}: only ${frames.length} frames`);
  const all = gaps(frames), interval = 1000 / cap, w = r.wobble.max;
  const longest = Math.max(...all), shortest = Math.min(...all);
  assert.ok(longest <= Math.max(interval, r.tick) + r.tick + w + 1e-6, `${why}: stall of ${longest.toFixed(1)} ms`);
  assert.ok(shortest >= interval - r.tick - w - 1e-6, `${why}: frames ${shortest.toFixed(1)} ms apart`);
  assertCapHeld(frames, cap, why);
}
function assertRate(frames: number[], secs: number, cap: number, why: string) {
  const rate = frames.length / secs;
  assert.ok(Math.abs(rate - cap) <= 1, `${why}: ${rate.toFixed(1)} fps, wanted ${cap}`);
}

// ── The display runs at the cap, or nearly ──────────────────────────────────

const NEAR = { ticks: 1200, seeds: 3 };
for (const [hz, cap] of [
  [59.94, 60], [60, 60], [60.02, 60], [60.05, 60], [60.1, 60],
  [119.88, 120], [120, 120], [120.1, 120],
  [29.97, 30], [30.02, 30], // the 30 cap of a preview or idle stage on a halved display
] as const) {
  for (const wobble of [SMALL, WIDE, TAIL]) {
    test(`${hz} Hz, cap ${cap}, ${wobble.name}, ${NEAR.seeds} seeds x ${NEAR.ticks} ticks: loses at most what the cap must and a frame or so, and in no seed more than before`, () => {
      const unavoidable = Math.max(0, NEAR.ticks * (1 - cap / hz));
      // One more than it must, because the first deadline is set by a tick that
      // may itself be early or late. A long tail can exceed the whole 8.3 ms of a
      // 120 cap, which no single deadline can absorb: up to 3 more in these seeds
      // (4 in 8 seeds tried by hand), where the old rule lost 6 to 28.
      const allowed = Math.ceil(unavoidable) + (wobble === TAIL && cap === 120 ? 3 : 1);
      const lost: number[] = [], before: number[] = [];
      for (const seed of seedsOf(NEAR.seeds)) {
        const r = rig(hz, { cap, wobble, seed });
        const frames = r.run(NEAR.ticks);
        lost.push(NEAR.ticks - frames.length);
        before.push(NEAR.ticks - rig(hz, { cap, wobble, seed, gate: referenceGate }).run(NEAR.ticks).length);
        assert.ok(lost.at(-1)! <= allowed, `seed ${seed}: lost ${lost.at(-1)}, unavoidable ${unavoidable.toFixed(1)}, allowed ${allowed}`);
        assert.ok(lost.at(-1)! <= before.at(-1)!, `seed ${seed}: lost ${lost.at(-1)}, before ${before.at(-1)}`);
        assertMoving(r, frames, cap, `seed ${seed}`);
      }
      const why = `lost ${lost}, before ${before}`;
      // Where the old rule lost many, this one must lose less than half of them.
      if (sum(before) > NEAR.seeds * (unavoidable + 5)) assert.ok(sum(lost) < sum(before) / 2, why);
    });
  }
}

// ── The display runs well above the cap ─────────────────────────────────────

for (const [hz, caps] of [[75, [30, 60]], [120, [30, 60]], [144, [30, 60, 120]], [165, [30, 60, 120]], [240, [30, 60, 120]]] as const) {
  for (const cap of caps) {
    test(`${hz} Hz, cap ${cap}, ${SMALL.name}, 2 seeds x 3 s: the very frames drawn before`, () => {
      for (const seed of seedsOf(2)) {
        const r = rig(hz, { cap, seed });
        const frames = r.run(ticksIn(r, 3));
        assert.deepEqual(frames, rig(hz, { cap, seed, gate: referenceGate }).run(ticksIn(r, 3)));
        assertRate(frames, 3, cap, `seed ${seed}`);
        assertMoving(r, frames, cap, `seed ${seed}`);
      }
    });
    test(`${hz} Hz, cap ${cap}, ${TAIL.name}, 2 seeds x 3 s: holds the rate, as evenly as before`, () => {
      const now: number[] = [], before: number[] = [];
      for (const seed of seedsOf(2)) {
        const r = rig(hz, { cap, wobble: TAIL, seed });
        const frames = r.run(ticksIn(r, 3));
        assertRate(frames, 3, cap, `seed ${seed}`);
        assertCapHeld(frames, cap, `seed ${seed}`);
        now.push(...gaps(frames));
        before.push(...gaps(rig(hz, { cap, wobble: TAIL, seed, gate: referenceGate }).run(ticksIn(r, 3))));
      }
      assert.ok(spread(now) <= spread(before) * 1.05, `gap spread ${spread(now).toFixed(2)} ms, before ${spread(before).toFixed(2)} ms`);
    });
  }
}

for (const hz of [60, 144]) {
  test(`${hz} Hz, uncapped, ${TAIL.name}, 1 seed x 2 s: every tick draws`, () => {
    const r = rig(hz, { wobble: TAIL });
    assert.equal(r.run(ticksIn(r, 2)).length, ticksIn(r, 2));
  });

  for (const [silentFor, fps] of [[10_000, 30], [120_000, 12]] as const) {
    test(`${hz} Hz, cap 60, silent for ${silentFor / 1000} s, ${SMALL.name}, 2 seeds x 4 s: 0.2 s after entering, the idle stage runs at ${fps}, within a frame of before`, () => {
      for (const seed of seedsOf(2)) {
        const [now, before] = [gateFrame, referenceGate].map((gate) => {
          const r = rig(hz, { cap: 60, seed, gate });
          r.live.current.live = false;
          r.run(3);
          r.state.lastLiveAt -= silentFor; // rather than simulate the wait
          r.run(ticksIn(r, 0.2));
          const frames = r.run(ticksIn(r, 4));
          assertMoving(r, frames, fps, `seed ${seed}`);
          return frames;
        });
        assert.ok(Math.abs(now!.length - before!.length) <= 1, `${now!.length} frames, before ${before!.length}`);
        assertRate(now!, 4, fps, `seed ${seed}`);
      }
    });
  }
}

// ── Stalls ──────────────────────────────────────────────────────────────────

for (const [hz, cap] of [[60, 60], [60, 30], [75, 60], [144, 30], [144, 60], [144, 120], [240, 60]] as const) {
  test(`${hz} Hz, cap ${cap}, ${SMALL.name}, stalls of 10 ms to 5 s at 4 phases: draws at once, at most one frame made up`, () => {
    for (const ms of [10, 25, 40, 100, 5000]) for (let phase = 0; phase < 4; phase++) {
      const r = rig(hz, { cap, seed: 1000 + phase });
      const why = `${ms} ms, phase ${phase}`;
      r.run(ticksIn(r, 0.2) + phase);
      r.stall(ms);
      const from = r.now();
      const after = r.run(ticksIn(r, 1));
      if (ms > 2000 / cap) assert.ok(after[0]! - from <= r.wobble.max, `${why}: first frame late`);
      assert.ok(after.length <= cap + 1, `${why}: ${after.length} frames in the next second`);
      assert.ok(after.length >= cap - 1, `${why}: only ${after.length} frames in the next second`);
      assertCapHeld(r.frames, cap, why);
    }
  });
}

// ── Cap changes ─────────────────────────────────────────────────────────────

/** Switch at ten phases of the cap interval, and back again. 0 is uncapped. */
function acrossSwitch(hz: number, options: RigOptions, there: (r: Rig) => void, back: (r: Rig) => void, before: number, after: number) {
  for (let phase = 0; phase < 10; phase++) {
    const r = rig(hz, { ...options, seed: 1000 + phase });
    const parts = [r.run(ticksIn(r, 0.3) + phase)];
    r.change(() => there(r));
    parts.push(r.run(ticksIn(r, 0.4) + (phase % 3)));
    r.change(() => back(r));
    parts.push(r.run(ticksIn(r, 0.4)));
    const caps = [before, after, before].map((cap) => cap || hz);
    parts.forEach((frames, i) => assertMoving(r, frames, caps[i]!, `phase ${phase}, part ${i}`));
    for (const i of [1, 2]) {
      const gap = parts[i]![0]! - parts[i - 1]!.at(-1)!;
      const own = 1000 / caps[i]!, slow = 1000 / Math.min(caps[i]!, caps[i - 1]!), w = r.wobble.max;
      // The new cap counts from the last frame: an extra one would come sooner.
      assert.ok(gap >= own - r.tick - w - 1e-6, `phase ${phase}, switch ${i}: extra frame after ${gap.toFixed(1)} ms`);
      assert.ok(gap <= slow + r.tick + w + 1e-6, `phase ${phase}, switch ${i}: stall of ${gap.toFixed(1)} ms`);
    }
  }
}

for (const hz of [59.94, 60, 75, 144, 240]) {
  test(`${hz} Hz, fade: surface cap none to 30 and back under a 60 cap, ${SMALL.name}, 10 phases and seeds: no stall, no extra frame`, () => {
    acrossSwitch(hz, { surface: { followSound: true }, cap: 60 },
      (r) => { r.inputs.maxFps = 30; }, (r) => { r.inputs.maxFps = undefined; }, 60, 30);
  });
  test(`${hz} Hz, game ease: global cap 60 to 30 and back, surface cap none, 30 or 45, ${SMALL.name}, 10 phases and seeds: no stall, no extra frame`, () => {
    for (const maxFps of [undefined, 30, 45]) {
      acrossSwitch(hz, { surface: { followSound: true, maxFps }, cap: 60 },
        (r) => { r.app.globalCap = 30; r.app.hold = true; },
        (r) => { r.app.globalCap = 60; r.app.hold = false; }, maxFps ?? 60, 30);
    }
  });
}
for (const [hz, from, to] of [[144, 120, 60], [144, 0, 60], [240, 120, 30], [60, 0, 30]] as const) {
  test(`${hz} Hz, global cap ${from || 'none'} to ${to} and back, ${SMALL.name}, 10 phases and seeds: no stall, no extra frame`, () => {
    acrossSwitch(hz, { cap: from }, (r) => { r.app.globalCap = to; }, (r) => { r.app.globalCap = from; }, from, to);
  });
}

// ── Pause, silence and owed redraws ─────────────────────────────────────────

for (const hz of [60, 144]) {
  test(`${hz} Hz, caps 60 and 30, ${SMALL.name}, 1 seed: paused, resting or hidden to live draws nothing, then moves at once with no catch-up`, () => {
    for (const maxFps of [undefined, 30]) for (const by of ['paused', 'resting', 'hidden'] as const) for (const hold of [false, true]) {
      const cap = maxFps ?? 60;
      const why = `cap ${cap}, ${by}, hold ${hold}`;
      const r = rig(hz, { surface: { followSound: true, maxFps }, cap: 60 });
      r.app.hold = hold;
      const block = (on: boolean) => { if (by === 'paused') r.inputs.paused = on; else r.app[by] = on; };
      r.run(ticksIn(r, 0.3));
      r.change(() => block(true));
      const asked = r.asked();
      assert.deepEqual(r.run(ticksIn(r, 10)), [], `${why}: drew while blocked`);
      assert.equal(r.asked() - asked, 1, `${why}: the loop parks`);
      const from = r.now();
      r.change(() => block(false));
      const frames = r.run(ticksIn(r, 2));
      assert.ok(frames[0]! - from <= 2 * r.tick, `${why}: first frame after ${(frames[0]! - from).toFixed(1)} ms`);
      // With hold on, a resume deliberately owes two draws, whatever the cap.
      const paced = frames.slice(hold ? 1 : 0);
      assertMoving(r, paced, cap, why);
      assertRate(paced, 2, cap, why);
      assert.ok(busiest(frames, 1000) <= cap + 1, `${why}: catch-up`);
    }
  });

  test(`${hz} Hz, caps 60 and 30, ${SMALL.name}, 4 seeds: quiet holds still, sound moves it within two ticks under the cap`, () => {
    for (const maxFps of [undefined, 30]) for (const seed of seedsOf(4)) {
      const cap = maxFps ?? 60;
      const r = rig(hz, { surface: { followSound: true, maxFps }, cap: 60, seed });
      r.app.hold = true;
      r.run(ticksIn(r, 0.3));
      r.change(() => { r.live.current.live = false; });
      assert.deepEqual(r.run(ticksIn(r, 10)), [], 'held');
      const from = r.now();
      r.change(() => { r.live.current.live = true; });
      const frames = r.run(ticksIn(r, 2));
      assert.ok(frames[0]! - from <= 2 * r.tick, `cap ${cap}: first frame after ${(frames[0]! - from).toFixed(1)} ms`);
      assertMoving(r, frames, cap, `cap ${cap}, seed ${seed}`);
      assertRate(frames, 2, cap, `cap ${cap}, seed ${seed}`);
    }
  });

  test(`${hz} Hz, cap 30, ${SMALL.name}, 1 seed: 1 or 2 owed redraws are drawn exactly as often as owed while paused, resting or held`, () => {
    for (const why of ['paused', 'resting', 'held'] as const) for (const owed of [1, 2]) {
      const r = rig(hz, { surface: { followSound: true, maxFps: 30 }, cap: 60 });
      r.app.hold = true;
      r.run(ticksIn(r, 0.3));
      r.change(() => {
        if (why === 'paused') r.inputs.paused = true;
        else if (why === 'resting') r.app.resting = true;
        else r.live.current.live = false;
      });
      assert.deepEqual(r.run(20), []);
      const from = r.now();
      r.change(() => oweFrames(r.state, owed));
      const drawn = r.run(ticksIn(r, 1));
      assert.equal(drawn.length, owed, `${why}: drew ${drawn.length} of ${owed}`);
      assert.ok(drawn[owed - 1]! - from <= owed * r.tick, `${why}: the 30 cap delayed it`);
      // Hidden: the debt waits, and is paid once when the window is back.
      r.change(() => { r.app.hidden = true; oweFrames(r.state, owed); });
      assert.deepEqual(r.run(20), [], 'hidden');
      if (why === 'held') continue; // showing the window is a resume, which owes two of its own
      r.change(() => { r.app.hidden = false; });
      assert.equal(r.run(ticksIn(r, 1)).length, owed, `${why}: after hiding`);
    }
  });

  test(`${hz} Hz, caps 60 and 30, ${SMALL.name}, 6 phases and seeds: 1 or 2 owed redraws while running come at once, with no extra frame after`, () => {
    for (const cap of [30, 60]) for (const owed of [1, 2]) for (let phase = 0; phase < 6; phase++) {
      const why = `cap ${cap}, owed ${owed}, phase ${phase}`;
      const r = rig(hz, { cap, seed: 1000 + phase });
      r.run(ticksIn(r, 0.3) + phase);
      const from = r.now();
      r.change(() => oweFrames(r.state, owed));
      const after = r.run(ticksIn(r, 1));
      assert.ok(after[owed - 1]! - from < owed * r.tick, `${why}: not drawn on the next ticks`);
      assert.equal(r.state.owed, 0, why);
      // From the last owed one on, an ordinary cadence.
      assertMoving(r, after.slice(owed - 1), cap, why);
      assert.ok(after.length <= cap + owed, `${why}: ${after.length} frames in the next second`);
    }
  });
}

// ── What the candidate gives up, or merely does differently ─────────────────
//
// Each compares it with the reference on the same ticks, and bounds the change
// so that a later one cannot make it worse unnoticed. The bounds are the numbers
// found plus some room. The numbers are printed by each test.

/** The same rig and ticks for the candidate and the reference. */
const both = (hz: number, options: RigOptions) =>
  [gateFrame, referenceGate].map((gate) => rig(hz, { ...options, gate })) as [Rig, Rig];
const f1 = (xs: number[]) => xs.map((x) => x.toFixed(1)).join(', ');

for (const [hz, cap, most] of [[144, 60, 40], [240, 60, 60], [144, 120, 110]] as const) {
  test(`TRADE-OFF: with frequent hitches the candidate draws more frames and spaces them less evenly (${hz} Hz, cap ${cap}, 3 seeds x 20 s)`, (t) => {
    for (const seed of seedsOf(3)) {
      const [now, before] = both(hz, { cap, wobble: HITCHES, seed }).map((r) => r.run(ticksIn(r, 20))) as [number[], number[]];
      const close = [bunched(now, cap), bunched(before, cap)] as const, sd = [spread(gaps(now)), spread(gaps(before))] as const;
      const why = `seed ${seed}: ${now.length} frames, before ${before.length}; ${close[0]} gaps under half an interval, before ${close[1]}; spread ${sd[0].toFixed(2)} ms, before ${sd[1].toFixed(2)} ms`;
      t.diagnostic(why);
      assert.ok(now.length > before.length, why);
      assert.ok(close[0] > close[1] && close[0] <= most, why);
      assert.ok(sd[0] > sd[1] && sd[0] <= sd[1] * 1.2, why);
      assert.ok(Math.max(...gaps(now)) <= Math.max(...gaps(before)) + 1e-6, `${why}: a longer stall than before`);
      assertCapHeld(now, cap, why);
    }
  });
}

test('TRADE-OFF: with frequent hitches on a display at the cap the candidate draws more frames, and some of them close together (60 Hz, cap 60, 3 seeds x 20 s)', (t) => {
  for (const seed of seedsOf(3)) {
    const [now, before] = both(60, { cap: 60, wobble: HITCHES, seed }).map((r) => r.run(ticksIn(r, 20))) as [number[], number[]];
    const why = `seed ${seed}: ${now.length} frames, before ${before.length}; ${bunched(now, 60)} gaps under half an interval, before ${bunched(before, 60)}; spread ${spread(gaps(now)).toFixed(2)} ms, before ${spread(gaps(before)).toFixed(2)} ms`;
    t.diagnostic(why);
    assert.ok(now.length > before.length, why);
    assert.ok(bunched(now, 60) > bunched(before, 60) && bunched(now, 60) <= 20, why);
    assert.ok(spread(gaps(now)) <= spread(gaps(before)) * 1.1, why);
  }
});

/** The first gaps after a stall, over five phases. */
const afterStall = (hz: number, cap: number, ms: number) => {
  const next: [number[], number[]] = [[], []], then: number[] = [];
  for (let phase = 0; phase < 5; phase++) both(hz, { cap, seed: 1000 + phase }).forEach((r, i) => {
    r.run(ticksIn(r, 0.2) + phase);
    r.stall(ms);
    const all = gaps(r.run(ticksIn(r, 0.2)));
    next[i]!.push(all[0]!);
    if (i === 0) then.push(all[1]!);
  });
  return { now: next[0], before: next[1], then };
};
for (const [hz, cap] of [[60, 30], [75, 60], [144, 30], [144, 60], [144, 120], [240, 60]] as const) {
  test(`TRADE-OFF: a stall of over two intervals is followed by one made-up frame on the very next tick, where the old rule waited an interval (${hz} Hz, cap ${cap}, 5 phases and seeds)`, (t) => {
    const interval = 1000 / cap, tick = 1000 / hz, w = SMALL.max + 1e-6;
    for (const ms of [2.4 * interval, 500]) {
      const { now, before, then } = afterStall(hz, cap, ms);
      const why = `stall of ${ms.toFixed(0)} ms: next frame after ${f1(now)} ms, before ${f1(before)} ms`;
      t.diagnostic(why);
      assert.ok(now.every((g) => g <= tick + w), why);
      assert.ok(before.every((g) => g >= interval - w), why);
      // One only: the frame after it is back on the cadence.
      assert.ok(then.every((g) => g >= interval - tick - w), `${why}, then ${f1(then)} ms`);
    }
  });
}
test('TRADE-OFF: an 18 ms stall, barely over an interval, is enough for the next tick to draw in every phase; the old rule did that in some (144 Hz, cap 60, 5 phases and seeds)', (t) => {
  const { now, before } = afterStall(144, 60, 18);
  const why = `next frame after ${f1(now)} ms, before ${f1(before)} ms`;
  t.diagnostic(why);
  assert.ok(now.every((g) => g < 7.4), why);
  assert.ok(before.some((g) => g < 7.4) && before.some((g) => g > 20), why);
});

/** A bundle that needs `ms` for each frame, one after the other, behind the
 *  host's real frame ledger: a tick is skipped while two frames are unanswered. */
function slowBundle(hz: number, ms: number, seed: number, gate: typeof gateFrame, secs = 10) {
  const state = createAnimatePace(0), ledger = createFrameLedger();
  const surface: GateInputs = { liveRef: { current: { live: true } } };
  const waiting: { seq: number; done: number }[] = [];
  let now = 0, free = 0, sent = 0, latency = 0;
  for (let i = 0; i < hz * secs; i++) {
    seed = nextSeed(seed);
    now = Math.max(now, (i * 1000) / hz + SMALL.late(seed / 2147483647));
    while (waiting.length && waiting[0]!.done <= now) ledger.drawn(waiting.shift()!.seq);
    if (ledger.full(now)) continue;
    simulated++;
    if (!gate(now, state, surface, 60, false, false, false)) continue;
    free = Math.max(free, now) + ms;
    waiting.push({ seq: ledger.sent(now), done: free });
    sent++;
    latency += free - now;
  }
  return { fps: sent / secs, latency: latency / sent };
}
for (const [hz, ms, gain, later] of [[60, 18, [3, 5], 4.5], [60, 20, [3, 5], 7], [60, 25, [0, 1], 9], [144, 18, [-0.2, 0.2], 1.5]] as const) {
  const what = gain[0] > 0 ? 'runs faster, with more delay' : 'runs about as fast, with more delay';
  test(`TRADE-OFF: a bundle that needs ${ms} ms a frame ${what} (${hz} Hz, cap 60, 3 seeds x 10 s)`, (t) => {
    for (const seed of seedsOf(3)) {
      const now = slowBundle(hz, ms, seed, gateFrame), before = slowBundle(hz, ms, seed, referenceGate);
      const why = `seed ${seed}: ${now.fps.toFixed(1)} fps, before ${before.fps.toFixed(1)}; ${now.latency.toFixed(1)} ms from tick to picture, before ${before.latency.toFixed(1)} ms`;
      t.diagnostic(why);
      const more = now.fps - before.fps, delay = now.latency - before.latency;
      assert.ok(more >= gain[0] - 1e-6 && more <= gain[1] + 1e-6, why);
      assert.ok(now.fps <= 1000 / ms + 0.21, `${why}: more than the bundle can draw`);
      assert.ok(delay > 0 && delay <= later, why);
    }
  });
}

for (const hz of [50, 55]) {
  test(`TRADE-OFF: a display below the cap draws every tick, where the old rule refused a few (${hz} Hz, cap 60, ${TAIL.name}, 3 seeds x 20 s)`, (t) => {
    for (const seed of seedsOf(3)) {
      const [now, before] = both(hz, { cap: 60, wobble: TAIL, seed }).map((r) => r.run(hz * 20).length) as [number, number];
      t.diagnostic(`seed ${seed}: ${now} of ${hz * 20} ticks, before ${before}`);
      assert.equal(now, hz * 20);
      assert.ok(before < now && before > now * 0.96, `before ${before}`);
    }
  });
}

for (const [hz, cap, owed] of [[60, 30, 1], [60, 30, 2], [144, 30, 1], [144, 30, 2], [144, 60, 1], [144, 60, 2]] as const) {
  test(`TRADE-OFF: ${owed} owed redraw${owed > 1 ? 's use' : ' uses'} up cadence, so the next second has fewer draws than before (${hz} Hz, cap ${cap}, 6 phases and seeds)`, (t) => {
    const fewer: number[] = [];
    for (let phase = 0; phase < 6; phase++) {
      const [now, before] = both(hz, { cap, seed: 1000 + phase }).map((r) => {
        r.run(ticksIn(r, 0.3) + phase);
        r.change(() => oweFrames(r.state, owed));
        return r.run(ticksIn(r, 1));
      }) as [number[], number[]];
      fewer.push(before.length - now.length);
      const tick = 1000 / hz, w = SMALL.max + 1e-6;
      // The old rule drew one more on the tick after the last owed one.
      assert.ok(before[owed]! - before[owed - 1]! <= tick + w, `phase ${phase}`);
      assert.ok(now[owed]! - now[owed - 1]! >= 1000 / cap - tick - w, `phase ${phase}`);
      assert.deepEqual(now.slice(0, owed), before.slice(0, owed), `phase ${phase}: the owed ones themselves`);
    }
    t.diagnostic(`fewer by ${fewer}`);
    assert.ok(fewer.every((n) => n >= 0 && n <= 2) && sum(fewer) > 0, `fewer by ${fewer}`);
  });
}

test('TRADE-OFF: ticks that come in pairs 1 ms apart draw more near-duplicates (60 Hz, cap 60, 1500 pairs without wobble and 3 seeds with 0-0.4 ms)', (t) => {
  for (const [first, amount] of [[1, 0], ...seedsOf(3).map((seed) => [seed, 1])] as [number, number][]) {
    const ticks: number[] = [];
    for (let i = 0, seed = first; i < 1500; i++) {
      seed = nextSeed(seed);
      const at = (i * 2000) / 60 + amount * SMALL.late(seed / 2147483647);
      ticks.push(at, at + 1);
    }
    const [now, before] = [gateFrame, referenceGate].map((gate) => {
      const state = createAnimatePace(0), surface: GateInputs = { liveRef: { current: { live: true } } };
      simulated += ticks.length;
      return gaps(ticks.filter((at) => gate(at, state, surface, 60, false, false, false))).filter((g) => g < 2).length;
    }) as [number, number];
    t.diagnostic(`${amount ? `seed ${first}` : 'no wobble'}: both of a pair drawn ${now} times in 1500, before ${before}`);
    assert.ok(now > before && now <= 1500, `${now}, before ${before}`);
    // With any wobble the old rule drew nearly every pair too.
    assert.ok(amount ? before > 1450 : before < 1200, `${now}, before ${before}`);
  }
});

for (const hz of [60, 144]) for (const [silentFor, fps, from] of [[10_000, 30, 60], [120_000, 12, 30]] as const) {
  test(`TRADE-OFF: entering the ${fps} fps idle stage, the first frame waits out the new interval, where the old rule drew on the tick of entry (${hz} Hz, cap 60, 10 phases and seeds, first 0.2 s)`, (t) => {
    const counts: [number[], number[]] = [[], []], firsts: [number[], number[]] = [[], []];
    for (let phase = 0; phase < 10; phase++) both(hz, { cap: 60, seed: 1000 + phase }).forEach((r, i) => {
      r.live.current.live = false;
      r.run(3);
      r.state.lastLiveAt -= silentFor - 300; // enter it from the stage before
      r.run(ticksIn(r, 0.1) + phase);
      assert.equal(r.state.interval, 1000 / from, 'still in the stage before');
      let last = 0, entry: number[] = [];
      while (r.state.interval !== 1000 / fps) { last = r.frames.at(-1)!; entry = r.run(1); }
      const start = r.now() - r.tick;
      const frames = [...entry, ...r.run(ticksIn(r, 0.2) - 1)];
      counts[i]!.push(frames.length);
      firsts[i]!.push(frames[0]! - last);
      const interval = 1000 / fps, w = SMALL.max + 1e-6, why = `phase ${phase}: ${f1(frames.map((at) => at - start))}`;
      if (i === 1) { assert.equal(entry.length, 1, why); return; }
      assert.ok(frames[0]! - last >= interval - r.tick - w && frames[0]! - last <= interval + r.tick + w, why);
      assert.ok(gaps(frames).every((g) => g >= interval - r.tick - w && g <= interval + r.tick + w), why);
    });
    t.diagnostic(`frames in 0.2 s: ${counts[0]}; before ${counts[1]}`);
    t.diagnostic(`last frame of the old stage to first of the new: ${f1(firsts[0])} ms; before ${f1(firsts[1])} ms`);
    // At 30 the first frame only comes later; at 12 the window holds one fewer.
    const fewer = fps === 12 ? 1 : 0;
    assert.deepEqual(counts[0], counts[1].map((n) => n - fewer), `before ${counts[1]}`);
  });
}

test('the frozen copy of paceFrame still agrees with the live one (144 Hz, 3 intervals x 3 seeds x 1000 ticks, with stalls)', () => {
  // If this fails, framePace.ts changed. Do not copy the change into the
  // reference: it stands for what shipped.
  for (const cap of [30, 60, 120]) for (let seed of seedsOf(3)) {
    const live = { nextDue: 0 }, frozen = { nextDue: 0 };
    let drawn = 0;
    for (let i = 0, off = 0; i < 1000; i++, simulated++) {
      seed = nextSeed(seed);
      const r = seed / 2147483647, at = (i * 1000) / 144 + off + TAIL.late(r);
      if (r < 0.01) off += r * 20_000;
      const drew = paceFrame(at, live, 1000 / cap);
      if (drew) drawn++;
      assert.equal(drew, paceFrameBefore6cb02f0(at, frozen, 1000 / cap));
      assert.equal(live.nextDue, frozen.nextDue);
    }
    assert.ok(drawn > 100 && drawn < 1000, `${drawn} drawn: both answers were seen`);
  }
});

test('the simulation stays small enough to run beside a game', (t) => {
  t.diagnostic(`${simulated} ticks simulated`);
  assert.ok(simulated > 100_000, 'the cases above ran');
  assert.ok(simulated < 595_000, `${simulated} ticks`);
});
