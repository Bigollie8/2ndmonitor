import { paceFrame } from './framePace';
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
  state.live = live === true;
  state.blocked = off;
  if (!off) state.introMs = Math.max(0, state.introMs - Math.min(250, now - state.seenAt));
  state.seenAt = now;
  // Whatever covered the surface may have come with a new size.
  if (resumed && holdWhenQuiet) oweFrames(state, 2);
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
