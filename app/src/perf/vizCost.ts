/** What reached each visualizer surface and what came back, as counts and times.
 *
 *  There are no verdicts here. Whether a run was smooth, slow or broken is for
 *  whoever compares two rows to say: earlier versions guessed it from timing and
 *  the guesses misled. VIZ_NOTES in perfLog.ts explains each field to a reader.
 *
 *  Ticks and sent frames are the host's own. Everything in an answer is the
 *  bundle's word: its code shares the frame with the runtime and can post any
 *  numbers it likes. So those are checked and clamped, and nothing but the perf
 *  HUD and the session log may read them.
 *
 *  Memory is the same however much happens: about 4.3 KB a surface (as
 *  Node counts it), most of it the three histograms and the send times. No call but takeRow allocates.
 *
 *  Pure, like perfLog.ts. debug.ts feeds it, only while perfDebug is on. */

/** Of the fields below. Rows without a `vizSchema` in their sample came from
 *  the version that labelled them. */
export const VIZ_SCHEMA = 2;

/** Waits in ms. p50 and p95 are nearest-rank, to the width of a bucket. */
export interface Gaps { p50: number; p95: number; max: number }

/** One surface over one row. All times are in ms. */
export interface VizCostSample {
  name: string;
  /** Canvas pixels the host asked for. 0 for a DOM surface, and until a frame
   *  has been sent. */
  width: number;
  height: number;
  /** How long the row is, for this surface. */
  elapsedMs: number;
  /** The surface went away, or changed to another bundle, and the row ends there. */
  removed: boolean;
  /** Animation callbacks that reached the surface's frame loop. */
  ticks: number;
  tickGap: Gaps | null;
  sent: number;
  sentGap: Gaps | null;
  /** `drawn` messages received. Two frames may be merged into one answer. */
  answered: number;
  answerGap: Gaps | null;
  /** Arithmetic on the fields above; null in a row shorter than a slice. */
  answeredPerSec: number | null;
  sentPerSec: number | null;
  /** Answers in which a frame handler finished, in which one threw (both can be
   *  true of one answer), and in which there was none to run. */
  handled: number;
  errors: number;
  noHandler: number;
  /** Answers given while the canvas had lost its WebGL context. */
  contextLost: number;
  /** Longest any frame had waited when its answer came in this row, wherever
   *  the wait began. */
  longestWaitMs: number | null;
  /** Frames without an answer at the end of the row, and the age of the oldest. */
  waitingAtEnd: number;
  oldestWaitingMs: number | null;
  /** The row in pieces of `ms`, from its start. */
  slices: { ms: number; n: number; minAnswered: number | null; maxAnswered: number | null; emptyCount: number };
  /** What is left after the last whole slice. */
  tailMs: number;
  /** From the start of the row. */
  firstAnswerAtMs: number | null;
  lastAnswerAtMs: number | null;
  /** Mean and longest time in the bundle's frame handlers, over `handled`. A
   *  WebGL bundle's drawing happens later, on the graphics card. */
  ms: number | null;
  maxMs: number | null;
  /** The last the bundle published through `viz.stats` in this row. */
  gpuMs: number | null;
  level: number | null;
  scale: number | null;
}

const SLICE_MS = 250;
/** Histogram buckets: three to a doubling, from 0.25 ms to 8.2 s. */
const FIRST_EDGE_MS = 0.25;
const PER_DOUBLING = 3;
const BUCKETS = 45;
/** Send times kept. The host re-sends every half second at the most, so a
 *  frame's own time is known for the first half minute of a freeze. */
const SENDS_KEPT = 64;

interface Stream {
  count: number;
  /** Kept across rows: a gap belongs to the row it ends in. */
  last: number | null;
  gaps: number;
  max: number;
  /** Per bucket. The sums make a percentile the mean of its bucket, so an even
   *  pace reads as itself and not as the middle of a bucket. */
  counts: Uint32Array;
  sums: Float64Array;
}

export interface VizCost {
  name: string;
  width: number;
  height: number;
  /** When the running row began. */
  start: number;
  ticks: Stream;
  sent: Stream;
  answers: Stream;
  /** Number of the newest frame sent, and of the newest one settled. */
  lastSent: number;
  lastAnswered: number;
  /** When the oldest unsettled frame was sent. Only valid if there is one. */
  oldestAt: number;
  /** By frame number, modulo the length. */
  sendTimes: Float64Array;
  /** Since the row began. */
  row: Row;
}

interface Row {
  handled: number; errors: number; noHandler: number; contextLost: number;
  longestWait: number;
  /** The running slice, its answers, and the finished ones before it. */
  slice: number; inSlice: number; minSlice: number; maxSlice: number; emptySlices: number;
  firstAt: number; lastAt: number;
  timed: number; ms: number; maxMs: number;
  gpuMs: number | null; level: number | null; scale: number | null;
}

function newStream(): Stream {
  return { count: 0, last: null, gaps: 0, max: 0, counts: new Uint32Array(BUCKETS), sums: new Float64Array(BUCKETS) };
}

function newRow(): Row {
  return {
    handled: 0, errors: 0, noHandler: 0, contextLost: 0, longestWait: -1,
    slice: 0, inSlice: 0, minSlice: Infinity, maxSlice: 0, emptySlices: 0,
    firstAt: 0, lastAt: 0, timed: 0, ms: 0, maxMs: 0, gpuMs: null, level: null, scale: null,
  };
}

export function createVizCost(name: string, now: number): VizCost {
  return {
    name, width: 0, height: 0, start: now,
    ticks: newStream(), sent: newStream(), answers: newStream(),
    lastSent: 0, lastAnswered: 0, oldestAt: 0, sendTimes: new Float64Array(SENDS_KEPT),
    row: newRow(),
  };
}

function mark(s: Stream, now: number): void {
  s.count++;
  if (s.last !== null) {
    const gap = Math.max(0, now - s.last);
    const i = gap > FIRST_EDGE_MS ? Math.min(BUCKETS - 1, Math.floor(Math.log2(gap / FIRST_EDGE_MS) * PER_DOUBLING)) : 0;
    s.counts[i]! += 1;
    s.sums[i]! += gap;
    s.gaps++;
    if (gap > s.max) s.max = gap;
  }
  s.last = now;
}

/** Count one animation callback of the surface's frame loop. */
export function addTick(c: VizCost, now: number): void {
  mark(c.ticks, now);
}

/** Count one frame sent. `seq` is its number, from the ledger in backPressure.ts:
 *  each is one more than the last. */
export function addSent(c: VizCost, seq: number, now: number, width: number, height: number): void {
  mark(c.sent, now);
  // The first we hear of: anything older was sent before we were listening.
  if (c.lastSent === 0) c.lastAnswered = seq - 1;
  if (c.lastAnswered === c.lastSent || c.lastSent === 0) c.oldestAt = now;
  c.lastSent = seq;
  c.sendTimes[seq % SENDS_KEPT] = now;
  c.width = width;
  c.height = height;
}

function clamped(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : null;
}

function isCount(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0;
}

/** The slices before number `index` are over. */
function endSlices(r: Row, index: number): void {
  if (index <= r.slice) return;
  const skipped = index - r.slice - 1;
  r.minSlice = Math.min(r.minSlice, skipped > 0 ? 0 : r.inSlice);
  r.maxSlice = Math.max(r.maxSlice, r.inSlice);
  r.emptySlices += skipped + (r.inSlice === 0 ? 1 : 0);
  r.slice = index;
  r.inSlice = 0;
}

const NOTHING: Record<string, unknown> = {};

/** Count one `drawn` answer. `msg` is whatever the frame sent. */
export function addDrawn(c: VizCost, msg: unknown, now: number): void {
  const m = typeof msg === 'object' && msg !== null ? msg as Record<string, unknown> : NOTHING;
  const r = c.row;
  if (c.answers.count === 0) r.firstAt = now;
  r.lastAt = now;
  mark(c.answers, now);
  endSlices(r, Math.floor((now - c.start) / SLICE_MS));
  r.inSlice++;

  // An answer settles every older frame too: they were merged into it, or lost
  // with a frame document that has been replaced.
  const seq = m.seq;
  if (isCount(seq) && seq > c.lastAnswered && seq <= c.lastSent) {
    r.longestWait = Math.max(r.longestWait, now - c.oldestAt);
    c.lastAnswered = seq;
    c.oldestAt = c.sendTimes[Math.max(seq + 1, c.lastSent - SENDS_KEPT + 1) % SENDS_KEPT]!;
  }

  if (isCount(m.ran)) {
    const threw = isCount(m.threw) ? Math.min(m.threw, m.ran) : 0;
    if (m.ran === 0) r.noHandler++;
    if (threw > 0) r.errors++;
    if (m.ran > threw) {
      r.handled++;
      const ms = clamped(m.ms, 10_000);
      if (ms !== null) { r.timed++; r.ms += ms; r.maxMs = Math.max(r.maxMs, ms); }
    }
  }
  if (m.lost === 1) r.contextLost++;
  r.gpuMs = clamped(m.gpuMs, 10_000) ?? r.gpuMs;
  r.level = clamped(m.level, 99) ?? r.level;
  r.scale = clamped(m.scale, 8) ?? r.scale;
}

/** To a hundredth, which is finer than the clock. */
const round = (v: number) => Math.round(v * 100) / 100;

function percentile(s: Stream, q: number): number {
  const rank = Math.ceil(q * s.gaps);
  let below = 0;
  for (let i = 0; i < BUCKETS; i++) {
    below += s.counts[i]!;
    if (below >= rank) return round(s.sums[i]! / s.counts[i]!);
  }
  return round(s.max);
}

function gapsOf(s: Stream): Gaps | null {
  return s.gaps === 0 ? null : { p50: percentile(s, 0.5), p95: percentile(s, 0.95), max: round(s.max) };
}

/** Begin a new row at `now` and forget the running one. What is still waiting
 *  goes on waiting, and gaps go on. */
export function restartRow(c: VizCost, now: number): void {
  for (const s of [c.ticks, c.sent, c.answers]) {
    s.count = s.gaps = s.max = 0;
    s.counts.fill(0);
    s.sums.fill(0);
  }
  c.start = now;
  c.row = newRow();
}

/** The row that ends at `now`. The next one begins there. */
export function takeRow(c: VizCost, now: number, removed = false): VizCostSample {
  const r = c.row;
  const elapsedMs = round(now - c.start);
  const n = Math.floor((now - c.start) / SLICE_MS);
  endSlices(r, n);
  const perSec = (count: number) => (elapsedMs < SLICE_MS ? null : round(count / (elapsedMs / 1000)));
  const answered = c.answers.count;
  const waiting = c.lastSent - c.lastAnswered;
  const sample: VizCostSample = {
    name: c.name,
    width: c.width,
    height: c.height,
    elapsedMs,
    removed,
    ticks: c.ticks.count,
    tickGap: gapsOf(c.ticks),
    sent: c.sent.count,
    sentGap: gapsOf(c.sent),
    answered,
    answerGap: gapsOf(c.answers),
    answeredPerSec: perSec(answered),
    sentPerSec: perSec(c.sent.count),
    handled: r.handled,
    errors: r.errors,
    noHandler: r.noHandler,
    contextLost: r.contextLost,
    longestWaitMs: r.longestWait < 0 ? null : round(r.longestWait),
    waitingAtEnd: waiting,
    oldestWaitingMs: waiting > 0 ? round(now - c.oldestAt) : null,
    slices: { ms: SLICE_MS, n, minAnswered: n ? r.minSlice : null, maxAnswered: n ? r.maxSlice : null, emptyCount: r.emptySlices },
    tailMs: round(now - c.start - n * SLICE_MS),
    firstAnswerAtMs: answered ? round(r.firstAt - c.start) : null,
    lastAnswerAtMs: answered ? round(r.lastAt - c.start) : null,
    ms: r.timed ? round(r.ms / r.timed) : null,
    maxMs: r.timed ? round(r.maxMs) : null,
    gpuMs: r.gpuMs,
    level: r.level,
    scale: r.scale,
  };
  restartRow(c, now);
  return sample;
}
