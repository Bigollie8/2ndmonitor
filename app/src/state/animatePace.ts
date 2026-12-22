import { idleFpsCap } from './idlePace';

/** How long a freshly started visualizer plays its idle animation before a
 *  capped mode holds it still, when there is no sound. */
export const INTRO_MS = 5_000;

export function createAnimatePace(now: number) {
  return {
    nextDue: 0, lastLiveAt: now, blocked: true, live: false, interval: 0,
    /** Draws owed whatever the pause or silence state says. */
    owed: 0,
    /** Idle animation left before a silent surface may be held. */
    introMs: 0, seenAt: now,
    /** True when the last tick was refused for a reason only an outside change
     *  can lift, so the caller can stop its frame loop. */
    parked: false,
  };
}
type PaceStateOf = ReturnType<typeof createAnimatePace>;

/** Owe the surface a few draws: its picture is missing or the wrong size. */
export function oweFrames(state: PaceStateOf, frames: number): void {
  state.owed = Math.max(state.owed, frames);
}

/** New content (a style, a preset): draw it now and let it play for a moment. */
export function startIntro(state: PaceStateOf): void {
  oweFrames(state, 3);
  state.introMs = INTRO_MS;
}

/** The lower of two frame-rate caps, where 0 (or none given) is no cap. */
export function lowerFpsCap(a: number, b = 0): number {
  if (!(a > 0)) return b > 0 ? b : 0;
  return b > 0 ? Math.min(a, b) : a;
}

/** A frame was drawn now: set the deadline of the next one.
 *
 *  Deadlines are absolute, so a display above the cap skips ticks evenly, and
 *  they never fall behind the frame just drawn: at one cap, any `n` frames in a
 *  row span at least `n - 2` intervals.
 *
 *  Unlike paceFrame, being more than an interval late does not start the cadence
 *  over. On a display that runs at the cap a refused tick makes the next one an
 *  interval late, give or take the wobble. That lateness is what carries the
 *  following ticks clear of their deadlines; dropping it refuses them again.
 *
 *  The price is evenness. A frame drawn an interval or more past its deadline is
 *  followed by one made-up frame on the very next tick, however soon that is
 *  (7 ms on a 144 Hz display), and then the cadence goes on from there. Every
 *  stall of over two intervals does this, and one of over one interval does if a
 *  frame was nearly due when it began. paceFrame waited at least an interval
 *  instead. So with frequent hitches this draws more frames, less evenly spaced,
 *  and a bundle slower than the cap is sent more of them. The `TRADE-OFF` tests
 *  in vizGate.test.ts hold the amounts; they are simulated ticks, not a display. */
function advance(now: number, state: PaceStateOf): void {
  const next = Math.max(now, state.nextDue + state.interval);
  // Only an owed frame is drawn before its deadline. It is this interval's frame:
  // the next one waits, so an owed redraw adds no draw to the cadence after it.
  state.nextDue = Math.min(next, now + state.interval);
}

/** One deadline for all caps. Observe transitions even on rejected frames. */
export function animateFrame(now: number, state: PaceStateOf,
  blocked: boolean, live: boolean | undefined, maxFps: number,
  /** Hold the last picture while there is no sound, instead of idling on. */
  holdWhenQuiet = false,
  /** Nobody can see the window: not even an owed frame is drawn. */
  hidden = false): boolean {
  const off = blocked || hidden;
  const resumed = state.blocked && !off;
  const audioReturned = live === true && !state.live;
  if (live || resumed) state.lastLiveAt = now;
  if (resumed || audioReturned) state.nextDue = now;
  state.live = live === true;
  state.blocked = off;
  if (!off) state.introMs = Math.max(0, state.introMs - Math.min(250, now - state.seenAt));
  state.seenAt = now;
  // Whatever covered the surface may have come with a new size.
  if (resumed && holdWhenQuiet) oweFrames(state, 2);
  state.parked = false;
  if (state.owed > 0 && !hidden) {
    state.owed--;
    advance(now, state);
    return true;
  }
  if (off || (holdWhenQuiet && live === false && state.introMs <= 0)) {
    state.parked = true;
    return false;
  }
  const idleCap = live === false ? idleFpsCap(now - state.lastLiveAt) : null;
  const cap = Math.min(maxFps > 0 ? maxFps : Infinity, idleCap ?? Infinity);
  const interval = Number.isFinite(cap) ? 1000 / cap : 0;
  // A new cap counts from the last frame: neither an extra frame now nor a wait.
  // Entering an idle stage is a new cap too, so it does not draw at once.
  if (interval !== state.interval && !resumed && !audioReturned) {
    state.nextDue = Math.max(now, state.nextDue + interval - state.interval);
  }
  state.interval = interval;
  // Uncapped, the deadline follows the frames, ready for a cap to count from.
  if (interval > 0 && now < state.nextDue) return false;
  advance(now, state);
  return true;
}

/** What one surface asks of its gate. */
export interface GateInputs {
  paused?: boolean;
  liveRef?: { current: { live: boolean } };
  followSound?: boolean;
  maxFps?: number;
}

/** The whole per-frame decision of `useAnimateGate` (components/viz.tsx): the
 *  surface's own inputs together with the app-wide ones. */
export function gateFrame(now: number, state: PaceStateOf, surface: GateInputs,
  globalMaxFps: number, holdWhenQuiet: boolean, resting: boolean, hidden: boolean): boolean {
  return animateFrame(now, state,
    !!surface.paused || (!!surface.followSound && resting), surface.liveRef?.current.live,
    lowerFpsCap(globalMaxFps, surface.maxFps),
    !!surface.followSound && holdWhenQuiet, hidden);
}
