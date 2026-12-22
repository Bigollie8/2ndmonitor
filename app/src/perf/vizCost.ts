/** What each visualizer costs, from the `drawn` answers its frame sends.
 *
 *  All of it is the bundle's word: its code shares the frame with the runtime
 *  and can post any numbers it likes. So everything is checked and clamped, it
 *  takes constant memory however many answers arrive, and nothing but the perf
 *  HUD and the session log may read it.
 *
 *  Pure, like perfLog.ts. debug.ts feeds it, only while perfDebug is on. */

/** One surface over one stretch of time. Null means the bundle did not say, or
 *  drew nothing in that stretch. */
export interface VizCostSample {
  name: string;
  /** Pictures drawn per second. Frames merged into one picture count once.
   *  Null when `partial`. */
  fps: number | null;
  /** The surface was not drawing for the whole stretch, so there is no rate to
   *  give (see coversStretch). The per-frame figures still stand. */
  partial: boolean;
  /** Mean and longest run of the bundle's frame handler. Script time: a WebGL
   *  bundle's drawing happens later, on the graphics card, and is in `gpuMs`. */
  ms: number | null;
  maxMs: number | null;
  /** Latest figures the bundle published through `viz.stats`. */
  gpuMs: number | null;
  level: number | null;
  scale: number | null;
  /** Canvas pixels, from the host. 0 for a DOM surface, which has no canvas. */
  width: number;
  height: number;
}

/** Whole seconds the HUD's figures cover. */
const WINDOW_S = 5;
/** Least time to divide by: one draw is not 200 fps. */
const MIN_RATE_MS = 500;
/** How long a surface may go without a picture, on top of its usual gap between
 *  frames, and still count as drawing. */
const MAX_SILENCE_MS = 250;

interface Tally {
  draws: number; ms: number; maxMs: number;
  /** When the first and last answers arrived, and the longest wait between two. */
  first: number; last: number; maxGap: number;
}

const emptyTally = (): Tally => ({ draws: 0, ms: 0, maxMs: 0, first: 0, last: 0, maxGap: 0 });

export interface VizCost {
  name: string;
  firstAt: number;
  gpuMs: number | null;
  level: number | null;
  scale: number | null;
  width: number;
  height: number;
  /** One tally per second, reused in a ring: the window plus the running one. */
  seconds: (Tally & { second: number })[];
  /** Since the session log last asked. */
  since: Tally;
}

function clamped(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : null;
}

export function createVizCost(name: string, now: number): VizCost {
  return {
    name, firstAt: now, gpuMs: null, level: null, scale: null, width: 0, height: 0,
    seconds: Array.from({ length: WINDOW_S + 1 }, () => ({ second: -1, ...emptyTally() })),
    since: emptyTally(),
  };
}

function add(t: Tally, ms: number, now: number): void {
  if (t.draws === 0) t.first = now;
  else t.maxGap = Math.max(t.maxGap, now - t.last);
  t.last = now;
  t.draws++;
  t.ms += ms;
  if (ms > t.maxMs) t.maxMs = ms;
}

/** Was the surface drawing all the way from `from` to `to`? Held, paused, new or
 *  stopped for part of it, draws over time would be a rate it never ran at.
 *  Its usual gap is the mean without the longest one, which may be the pause
 *  itself. Under three pictures there is no usual gap to go by. */
function coversStretch(t: Tally, from: number, to: number): boolean {
  if (to - from < MIN_RATE_MS) return false;
  const usual = t.draws > 2 ? (t.last - t.first - t.maxGap) / (t.draws - 2) : 0;
  return Math.max(t.first - from, to - t.last, t.maxGap) <= usual + MAX_SILENCE_MS;
}

/** Count one `drawn` answer. `msg` is whatever the frame sent. */
export function addDrawn(c: VizCost, msg: unknown, width: number, height: number, now: number): void {
  const m = (typeof msg === 'object' && msg !== null ? msg : {}) as Record<string, unknown>;
  const ms = clamped(m.ms, 10_000) ?? 0;
  const second = Math.floor(now / 1000);
  const slot = c.seconds[second % c.seconds.length]!;
  if (slot.second !== second) Object.assign(slot, emptyTally(), { second });
  add(slot, ms, now);
  add(c.since, ms, now);
  c.gpuMs = clamped(m.gpuMs, 10_000);
  c.level = clamped(m.level, 99);
  c.scale = clamped(m.scale, 8);
  c.width = width;
  c.height = height;
}

function sampleOf(c: VizCost, t: Tally, from: number, to: number): VizCostSample {
  // A held picture keeps its last answer. Repeating it would count idle time as
  // active cost.
  const drew = t.draws > 0;
  const partial = drew && !coversStretch(t, from, to);
  return {
    name: c.name,
    fps: partial ? null : drew ? t.draws / ((to - from) / 1000) : 0,
    partial,
    ms: drew ? t.ms / t.draws : null,
    maxMs: drew ? t.maxMs : null,
    gpuMs: drew ? c.gpuMs : null,
    level: drew ? c.level : null,
    scale: drew ? c.scale : null,
    width: c.width,
    height: c.height,
  };
}

/** The last whole seconds, for the HUD. The running second is left out: half of
 *  it would read as half the frame rate. A new surface is rated over its own
 *  time, so its figures need not wait for the window to fill. */
export function recentCost(c: VizCost, now: number): VizCostSample {
  const second = Math.floor(now / 1000);
  const total = emptyTally();
  // Oldest first: the wait across two seconds counts too.
  for (let at = Math.max(0, second - WINDOW_S); at < second; at++) {
    const s = c.seconds[at % c.seconds.length]!;
    if (s.second !== at || s.draws === 0) continue;
    if (total.draws === 0) total.first = s.first;
    else total.maxGap = Math.max(total.maxGap, s.first - total.last);
    total.maxGap = Math.max(total.maxGap, s.maxGap);
    total.last = s.last;
    total.draws += s.draws;
    total.ms += s.ms;
    total.maxMs = Math.max(total.maxMs, s.maxMs);
  }
  return sampleOf(c, total, Math.max(c.firstAt, (second - WINDOW_S) * 1000), second * 1000);
}

/** Everything since the previous call, `elapsedMs` ago, for the session log. */
export function takeCost(c: VizCost, elapsedMs: number, now: number): VizCostSample {
  const sample = sampleOf(c, c.since, now - elapsedMs, now);
  Object.assign(c.since, emptyTally());
  return sample;
}
