/** What each visualizer costs, from the `drawn` answers its frame sends.
 *
 *  All of it is the bundle's word: its code shares the frame with the runtime
 *  and can post any numbers it likes. So everything is checked and clamped, it
 *  takes constant memory however many answers arrive, and nothing but the perf
 *  HUD and the session log may read it.
 *
 *  Pure, like perfLog.ts. debug.ts feeds it, only while perfDebug is on. */

/** One surface over one stretch of time. Null means the bundle did not say. */
export interface VizCostSample {
  name: string;
  /** Pictures drawn per second. Frames merged into one picture count once. */
  fps: number;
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

interface Tally { draws: number; ms: number; maxMs: number }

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
    seconds: Array.from({ length: WINDOW_S + 1 }, () => ({ second: -1, draws: 0, ms: 0, maxMs: 0 })),
    since: { draws: 0, ms: 0, maxMs: 0 },
  };
}

function add(t: Tally, ms: number): void {
  t.draws++;
  t.ms += ms;
  if (ms > t.maxMs) t.maxMs = ms;
}

/** Count one `drawn` answer. `msg` is whatever the frame sent. */
export function addDrawn(c: VizCost, msg: unknown, width: number, height: number, now: number): void {
  const m = (typeof msg === 'object' && msg !== null ? msg : {}) as Record<string, unknown>;
  const ms = clamped(m.ms, 10_000) ?? 0;
  const second = Math.floor(now / 1000);
  const slot = c.seconds[second % c.seconds.length]!;
  if (slot.second !== second) { slot.second = second; slot.draws = 0; slot.ms = 0; slot.maxMs = 0; }
  add(slot, ms);
  add(c.since, ms);
  c.gpuMs = clamped(m.gpuMs, 10_000);
  c.level = clamped(m.level, 99);
  c.scale = clamped(m.scale, 8);
  c.width = width;
  c.height = height;
}

function sampleOf(c: VizCost, t: Tally, seconds: number): VizCostSample {
  return {
    name: c.name,
    fps: seconds > 0 ? t.draws / seconds : 0,
    ms: t.draws ? t.ms / t.draws : null,
    maxMs: t.draws ? t.maxMs : null,
    gpuMs: c.gpuMs, level: c.level, scale: c.scale, width: c.width, height: c.height,
  };
}

/** The last whole seconds, for the HUD. The running second is left out: half of
 *  it would read as half the frame rate. */
export function recentCost(c: VizCost, now: number): VizCostSample {
  const second = Math.floor(now / 1000);
  const total: Tally = { draws: 0, ms: 0, maxMs: 0 };
  for (const s of c.seconds) {
    if (s.second >= second || s.second < second - WINDOW_S) continue;
    total.draws += s.draws;
    total.ms += s.ms;
    total.maxMs = Math.max(total.maxMs, s.maxMs);
  }
  const from = Math.max(c.firstAt / 1000, second - WINDOW_S);
  // Under a second of history is too little to divide by.
  return sampleOf(c, total, Math.max(1, second - from));
}

/** Everything since the previous call, for the session log. */
export function takeCost(c: VizCost, elapsedMs: number): VizCostSample {
  const sample = sampleOf(c, c.since, elapsedMs / 1000);
  c.since.draws = 0;
  c.since.ms = 0;
  c.since.maxMs = 0;
  return sample;
}
