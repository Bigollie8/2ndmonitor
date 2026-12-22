import test from 'node:test';
import assert from 'node:assert/strict';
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

/** Reference: animateFrame exactly as it was before commit 6cb02f0. Keep it
 *  frozen. Tests compare with it, so that "no worse than before" means that. */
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
  return interval === 0 || paceFrame(now, state, interval);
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

const seedsOf = (count: number) => Array.from({ length: count }, (_, k) => 1000 + k * 7919);
let simulated = 0;

interface RigOptions { surface?: GateInputs; cap?: number; wobble?: Wobble; seed?: number; gate?: typeof gateFrame }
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
        seed = (seed * 16807) % 2147483647;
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
    test(`${hz} Hz, cap ${cap}, ${wobble.name}, ${NEAR.seeds} seeds x ${NEAR.ticks} ticks: loses about what the cap must, never more than before`, () => {
      const unavoidable = Math.max(0, NEAR.ticks * (1 - cap / hz));
      // One for the start of the cadence and one for rounding. A long tail can
      // use up most of the short interval of a 120 cap, so allow it more.
      const allowed = Math.ceil(unavoidable) + (wobble === TAIL && cap === 120 ? 4 : 2);
      const lost: number[] = [], before: number[] = [];
      for (const seed of seedsOf(NEAR.seeds)) {
        const r = rig(hz, { cap, wobble, seed });
        const frames = r.run(NEAR.ticks);
        lost.push(NEAR.ticks - frames.length);
        before.push(NEAR.ticks - rig(hz, { cap, wobble, seed, gate: referenceGate }).run(NEAR.ticks).length);
        assert.ok(lost.at(-1)! <= allowed, `seed ${seed}: lost ${lost.at(-1)}, unavoidable ${unavoidable.toFixed(1)}, allowed ${allowed}`);
        assertMoving(r, frames, cap, `seed ${seed}`);
      }
      const why = `lost ${lost}, before ${before}`;
      assert.ok(sum(lost) <= sum(before), why);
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
    test(`${hz} Hz, cap 60, silent for ${silentFor / 1000} s, ${SMALL.name}, 2 seeds x 4 s: the idle stage runs at ${fps} as before`, () => {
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

test('the simulation stays small enough to run beside a game', (t) => {
  t.diagnostic(`${simulated} ticks simulated`);
  assert.ok(simulated > 100_000, 'the cases above ran');
  assert.ok(simulated < 400_000, `${simulated} ticks`);
});
