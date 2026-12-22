import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnimatePace, gateFrame, oweFrames, type GateInputs } from './animatePace';

// Drives the decision every visualizer surface runs (gateFrame, called by
// useAnimateGate) one display tick at a time, and looks at the whole sequence of
// accepted frames. The loop parks and is woken like state/frameLoop.ts.

const DISPLAYS = [60, 144];
/** Callback times wobble by up to this much, ms. */
const JITTER = 0.4;

function rig(hz: number, surface: GateInputs, globalCap: number, seed = 7) {
  const live = { current: { live: true } };
  const app = { globalCap, hold: false, resting: false, hidden: false };
  const inputs: GateInputs = { liveRef: live, ...surface };
  const state = createAnimatePace(0);
  const tick = 1000 / hz;
  const frames: number[] = [];
  let n = 0, awake = true, asked = 0;
  return {
    state, app, inputs, live, frames, tick,
    now: () => n * tick,
    asked: () => asked,
    /** What every real change does: take effect, then wake a parked loop. */
    change(apply: () => void) { apply(); awake = true; },
    /** Run `ticks` display ticks and return the frames accepted in them. */
    run(ticks: number): number[] {
      const from = frames.length;
      for (let i = 0; i < ticks; i++, n++) {
        seed = (seed * 16807) % 2147483647;
        if (!awake) continue;
        const now = n * tick + (seed / 2147483647) * JITTER;
        asked++;
        if (gateFrame(now, state, inputs, app.globalCap, app.hold, app.resting, app.hidden)) frames.push(now);
        else awake = !state.parked;
      }
      return frames.slice(from);
    },
  };
}
type Rig = ReturnType<typeof rig>;

const gaps = (frames: number[]) => frames.slice(1).map((t, i) => t - frames[i]!);
const seconds = (r: Rig, s: number) => Math.round((s * 1000) / r.tick);

/** No gap over two intervals of `slow`; none under an interval of `fast`, give
 *  or take the display tick a frame has to wait for. */
function assertMoving(r: Rig, frames: number[], slow: number, fast: number, why: string) {
  const all = gaps(frames);
  const longest = Math.max(...all), shortest = Math.min(...all);
  assert.ok(longest <= 2000 / slow + JITTER, `${why}: stall of ${longest.toFixed(1)} ms`);
  assert.ok(shortest >= 1000 / fast - r.tick - JITTER, `${why}: burst, frames ${shortest.toFixed(1)} ms apart`);
  // On a 60 Hz display the gap test says nothing about a 60 cap; this one does.
  for (let i = 0; i < frames.length; i++) {
    const near = frames.filter((t) => t >= frames[i]! && t < frames[i]! + 200).length;
    assert.ok(near <= 200 / (1000 / fast) + 1.5, `${why}: burst of ${near} frames in 200 ms`);
  }
}
function assertRate(frames: number[], secs: number, cap: number, why: string) {
  const rate = frames.length / secs;
  assert.ok(Math.abs(rate - cap) <= 1, `${why}: ${rate.toFixed(1)} fps, wanted ${cap}`);
}

// 59.94 Hz drifts against a 60 cap, so the cadence starts over every 17 s or so.
test('59.94 Hz: a 60 cap loses no frames, whatever the wobble and however long it runs', () => {
  for (const seed of [7, 9 * 7919]) {
    const r = rig(59.94, {}, 60, seed);
    const frames = r.run(1500);
    assert.ok(frames.length >= 1499, `seed ${seed}: ${1500 - frames.length} of 1500 lost`);
  }
});

for (const hz of DISPLAYS) {
  test(`${hz} Hz, steady: the lower cap sets the rate, with no stall or burst`, () => {
    for (const [globalCap, maxFps, want] of [
      [60, undefined, 60], [60, 30, 30], [0, 30, 30], [120, 30, 30], [30, 60, 30],
    ] as const) {
      const r = rig(hz, { maxFps }, globalCap);
      const frames = r.run(seconds(r, 3));
      const why = `caps ${globalCap}/${maxFps}`;
      assertRate(frames, 3, want, why);
      assertMoving(r, frames, want, want, why);
    }
  });

  /** Switch at every phase of the cap interval, and back again. */
  const acrossSwitch = (surface: GateInputs, globalCap: number, there: (r: Rig) => void, back: (r: Rig) => void,
    before: number, after: number) => {
    for (let phase = 0; phase < 10; phase++) {
      const r = rig(hz, { ...surface }, globalCap);
      const slow = Math.min(before, after), fast = Math.max(before, after);
      const first = r.run(seconds(r, 0.4) + phase);
      r.change(() => there(r));
      const second = r.run(seconds(r, 0.5) + (phase % 3));
      r.change(() => back(r));
      const third = r.run(seconds(r, 0.5));
      const why = `phase ${phase}`;
      assertMoving(r, r.frames, slow, fast, why);
      assertMoving(r, first, before, before, `${why} before`);
      assertMoving(r, second, after, after, `${why} switched`);
      assertMoving(r, third, before, before, `${why} back`);
    }
  };

  test(`${hz} Hz, fade: a retired surface drops to 30 and back without a stall or burst`, () => {
    acrossSwitch({ followSound: true }, 60,
      (r) => { r.inputs.maxFps = 30; }, (r) => { r.inputs.maxFps = undefined; }, 60, 30);
  });

  test(`${hz} Hz, game ease: the global cap drops to 30 and back under a surface cap`, () => {
    for (const maxFps of [30, 45]) {
      acrossSwitch({ followSound: true, maxFps }, 60,
        (r) => { r.app.globalCap = 30; r.app.hold = true; },
        (r) => { r.app.globalCap = 60; r.app.hold = false; }, maxFps, 30);
    }
  });

  test(`${hz} Hz, paused to live: nothing while blocked, then moving at once with no catch-up`, () => {
    for (const maxFps of [undefined, 30]) for (const by of ['paused', 'resting'] as const) for (const hold of [false, true]) {
      const cap = maxFps ?? 60;
      const why = `cap ${cap}, ${by}, hold ${hold}`;
      const r = rig(hz, { followSound: true, maxFps }, 60);
      r.app.hold = hold;
      const block = (on: boolean) => { if (by === 'paused') r.inputs.paused = on; else r.app.resting = on; };
      r.run(seconds(r, 0.3));
      r.change(() => block(true));
      const asked = r.asked();
      assert.deepEqual(r.run(seconds(r, 10)), [], `${why}: drew while blocked`);
      assert.equal(r.asked() - asked, 1, `${why}: the loop parks`);
      const from = r.now();
      r.change(() => block(false));
      const frames = r.run(seconds(r, 2));
      assert.ok(frames[0]! - from <= 2 * r.tick, `${why}: first frame after ${(frames[0]! - from).toFixed(1)} ms`);
      // With hold on, a resume deliberately owes two draws, whatever the cap.
      const paced = frames.slice(hold ? 1 : 0);
      assertMoving(r, paced, cap, cap, why);
      assertRate(paced, 2, cap, why);
    }
  });

  test(`${hz} Hz, quiet then sound: holds still, then moves within two ticks under the cap`, () => {
    // Several wobble patterns: a cadence can start on an early or a late tick.
    for (const maxFps of [undefined, 30]) for (const seed of [7, 11, 101, 7919, 65537, 999_331]) {
      const cap = maxFps ?? 60;
      const r = rig(hz, { followSound: true, maxFps }, 60, seed);
      r.app.hold = true;
      r.run(seconds(r, 0.3));
      r.change(() => { r.live.current.live = false; });
      assert.deepEqual(r.run(seconds(r, 10)), [], 'held');
      const from = r.now();
      r.change(() => { r.live.current.live = true; });
      const frames = r.run(seconds(r, 2));
      assert.ok(frames[0]! - from <= 2 * r.tick, `cap ${cap}: first frame after ${(frames[0]! - from).toFixed(1)} ms`);
      assertMoving(r, frames, cap, cap, `cap ${cap}`);
      assertRate(frames, 2, cap, `cap ${cap}`);
    }
  });

  test(`${hz} Hz, owed redraws: drawn exactly as often as owed while paused, resting or held`, () => {
    for (const why of ['paused', 'resting', 'held'] as const) for (const owed of [1, 2]) {
      const r = rig(hz, { followSound: true, maxFps: 30 }, 60);
      r.app.hold = true;
      r.run(seconds(r, 0.3));
      r.change(() => {
        if (why === 'paused') r.inputs.paused = true;
        else if (why === 'resting') r.app.resting = true;
        else r.live.current.live = false;
      });
      assert.deepEqual(r.run(20), []);
      const from = r.now();
      r.change(() => oweFrames(r.state, owed));
      const drawn = r.run(seconds(r, 1));
      assert.equal(drawn.length, owed, `${why}: drew ${drawn.length} of ${owed}`);
      assert.ok(drawn[owed - 1]! - from <= owed * r.tick, `${why}: the 30 cap delayed it`);
      // Hidden: the debt waits, and is paid once when the window is back.
      r.change(() => { r.app.hidden = true; oweFrames(r.state, owed); });
      assert.deepEqual(r.run(20), [], 'hidden');
      if (why === 'held') continue; // showing the window is a resume, which owes two of its own
      r.change(() => { r.app.hidden = false; });
      assert.equal(r.run(seconds(r, 1)).length, owed, `${why}: after hiding`);
    }
  });

  test(`${hz} Hz, an owed redraw while running costs one frame, not a burst`, () => {
    for (let phase = 0; phase < 6; phase++) {
      const r = rig(hz, { maxFps: 30 }, 60);
      r.run(seconds(r, 0.3) + phase);
      const from = r.now();
      r.change(() => oweFrames(r.state, 1));
      const after = r.run(seconds(r, 1));
      assert.ok(after[0]! - from <= r.tick, 'drawn on the next tick');
      assertMoving(r, after, 30, 30, `phase ${phase}`);
    }
  });
}
