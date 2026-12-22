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
 *  Memory is the same however much happens: about 35 KB a surface, nearly all of
 *  it the four histograms. Counting an event makes no object; creating a record
 *  and ending or restarting a row do.
 *
 *  Pure, like perfLog.ts. debug.ts feeds it, only while perfDebug is on. */

/** Of the fields below. Rows without a `vizSchema` in their sample came from
 *  the version that labelled them. */
export const VIZ_SCHEMA = 3;

/** Times in ms. p50 and p95 are nearest-rank, to the width of a bucket (3%):
 *  see percentile. */
export interface Spread { p50: number; p95: number; max: number }
/** From one event to the next. */
export interface Gaps extends Spread { min: number }

/** One surface over one row. All times are in ms. */
export interface VizCostSample {
  /** The surface's number: the same in every row of it, whatever it shows. */
  id: number;
  name: string;
  /** Canvas pixels the host asked for. 0 for a DOM surface, and until a frame
   *  has been sent. */
  width: number;
  height: number;
  /** How long the row is, for this surface. */
  elapsedMs: number;
  /** The surface went away, or changed to another bundle, and the row ends there. */
  removed: boolean;
  /** The row began with the first thing that happened on the surface, so there
   *  is an event at its very start. */
  firstRow: boolean;
  /** Animation callbacks that reached the surface's frame loop. */
  ticks: number;
  /** Between the times the browser gave those frames. */
  tickGap: Gaps | null;
  /** From a frame's time to when this surface's callback ran. */
  tickLate: Spread | null;
  sent: number;
  sentGap: Gaps | null;
  /** `drawn` messages received. Two frames may be merged into one answer. */
  answered: number;
  answerGap: Gaps | null;
  /** Arithmetic on the fields above; null in a row without a whole slice. */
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
  /** What is left after the last whole slice, and the answers in it. */
  tailMs: number;
  tailAnswered: number;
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
/** Histogram buckets: 24 to a doubling. The first is for all up to 0.25 ms and
 *  the last for all from 8.4 s. */
const FIRST_EDGE_MS = 0.25;
const PER_DOUBLING = 24;
const BUCKETS = 1 + (15 * PER_DOUBLING + 1) + 1;
/** Send times kept: of this many of the oldest frames waiting, and of as many of
 *  the newest. The host re-sends every half second at the most, so all of them
 *  are known for the first minute of a freeze. */
const SENDS_KEPT = 64;

interface Histogram {
  n: number;
  min: number;
  max: number;
  /** Per bucket: how many, their sum, the shortest and the longest. The last
   *  three are only valid if there are any. */
  counts: Uint32Array;
  sums: Float64Array;
  lows: Float32Array;
  highs: Float32Array;
}

interface Stream {
  count: number;
  /** Kept across rows: a gap belongs to the row it ends in. */
  last: number | null;
  gaps: Histogram;
}

export interface VizCost {
  id: number;
  name: string;
  width: number;
  height: number;
  /** When the running row began. */
  start: number;
  firstRow: boolean;
  ticks: Stream;
  late: Histogram;
  sent: Stream;
  answers: Stream;
  /** Number of the newest frame sent, and of the newest one settled. */
  lastSent: number;
  lastAnswered: number;
  /** When the oldest unsettled frame was sent. Only valid if there is one. */
  oldestAt: number;
  /** The newest frames, by number modulo the length. */
  sendTimes: Float64Array;
  /** The oldest frames waiting, likewise, with the number each time is for. */
  oldTimes: Float64Array;
  oldSeqs: Float64Array;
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

function newHistogram(): Histogram {
  return {
    n: 0, min: 0, max: 0,
    counts: new Uint32Array(BUCKETS), sums: new Float64Array(BUCKETS),
    lows: new Float32Array(BUCKETS), highs: new Float32Array(BUCKETS),
  };
}

function newStream(): Stream {
  return { count: 0, last: null, gaps: newHistogram() };
}

function newRow(): Row {
  return {
    handled: 0, errors: 0, noHandler: 0, contextLost: 0, longestWait: -1,
    slice: 0, inSlice: 0, minSlice: Infinity, maxSlice: 0, emptySlices: 0,
    firstAt: 0, lastAt: 0, timed: 0, ms: 0, maxMs: 0, gpuMs: null, level: null, scale: null,
  };
}

/** `id` is the surface's number in the log. */
export function createVizCost(name: string, now: number, id: number): VizCost {
  return {
    id, name, width: 0, height: 0, start: now, firstRow: true,
    ticks: newStream(), late: newHistogram(), sent: newStream(), answers: newStream(),
    lastSent: 0, lastAnswered: 0, oldestAt: 0, sendTimes: new Float64Array(SENDS_KEPT),
    oldTimes: new Float64Array(SENDS_KEPT), oldSeqs: new Float64Array(SENDS_KEPT),
    row: newRow(),
  };
}

function add(h: Histogram, ms: number): void {
  const i = ms > FIRST_EDGE_MS ? Math.min(BUCKETS - 1, 1 + Math.floor(Math.log2(ms / FIRST_EDGE_MS) * PER_DOUBLING)) : 0;
  const first = h.counts[i]! === 0;
  h.sums[i] = first ? ms : h.sums[i]! + ms;
  if (first || ms < h.lows[i]!) h.lows[i] = ms;
  if (first || ms > h.highs[i]!) h.highs[i] = ms;
  h.counts[i]! += 1;
  if (h.n === 0 || ms < h.min) h.min = ms;
  if (ms > h.max) h.max = ms;
  h.n++;
}

function mark(s: Stream, now: number): void {
  s.count++;
  if (s.last !== null) add(s.gaps, Math.max(0, now - s.last));
  s.last = now;
}

/** Count one animation callback of the surface's frame loop. `frameAt` is the
 *  time the browser gave that frame, null if it is not known. */
export function addTick(c: VizCost, now: number, frameAt: number | null): void {
  if (frameAt === null) {
    c.ticks.count++;
    c.ticks.last = null;
    return;
  }
  mark(c.ticks, frameAt);
  add(c.late, Math.max(0, now - frameAt));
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
  if (seq - c.lastAnswered <= SENDS_KEPT) keepOld(c, seq, now);
  c.width = width;
  c.height = height;
}

/** Only for one of the SENDS_KEPT oldest waiting: the frame this writes over is
 *  then answered. */
function keepOld(c: VizCost, seq: number, at: number): void {
  c.oldTimes[seq % SENDS_KEPT] = at;
  c.oldSeqs[seq % SENDS_KEPT] = seq;
}

/** When frame `seq` was sent, or the first one after it whose time is known. */
function sentAt(c: VizCost, seq: number): number {
  for (; seq <= c.lastSent - SENDS_KEPT; seq++) {
    if (c.oldSeqs[seq % SENDS_KEPT] === seq) return c.oldTimes[seq % SENDS_KEPT]!;
  }
  return c.sendTimes[seq % SENDS_KEPT]!;
}

function clamped(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : null;
}

function isCount(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0;
}

/** Which slice a moment is in. The hair is for clock arithmetic: 2000 ms after
 *  2000.1 comes out a little short. */
function sliceAt(c: VizCost, now: number): number {
  return Math.floor((now - c.start + 1e-6) / SLICE_MS);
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
  endSlices(r, sliceAt(c, now));
  r.inSlice++;

  // An answer settles every older frame too: they were merged into it, or lost
  // with a frame document that has been replaced.
  const seq = m.seq;
  if (isCount(seq) && seq > c.lastAnswered && seq <= c.lastSent) {
    r.longestWait = Math.max(r.longestWait, now - c.oldestAt);
    c.lastAnswered = seq;
    if (seq < c.lastSent) c.oldestAt = sentAt(c, seq + 1);
    // Frames that were newest only and are now among the oldest.
    const newest = Math.max(seq, c.lastSent - SENDS_KEPT) + 1;
    for (let s = newest; s <= Math.min(seq + SENDS_KEPT, c.lastSent); s++) keepOld(c, s, c.sendTimes[s % SENDS_KEPT]!);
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

/** The mean of the bucket the rank falls in, so one odd time among many hardly
 *  moves it. The bucket's first and last rank are its shortest and longest time,
 *  which are known. An even pace reads as itself. */
function percentile(h: Histogram, q: number): number {
  const rank = Math.ceil(q * h.n);
  let below = 0;
  for (let i = 0; i < BUCKETS; i++) {
    const n = h.counts[i]!;
    if (below + n >= rank) {
      const low = h.lows[i]!, high = h.highs[i]!;
      const at = rank === below + 1 ? low : rank === below + n ? high : Math.max(low, Math.min(high, h.sums[i]! / n));
      // The bucket's ends are kept in single precision, these two are not.
      return round(Math.max(h.min, Math.min(h.max, at)));
    }
    below += n;
  }
  return round(h.max);
}

function spreadOf(h: Histogram): Spread | null {
  return h.n === 0 ? null : { p50: percentile(h, 0.5), p95: percentile(h, 0.95), max: round(h.max) };
}

function gapsOf(s: Stream): Gaps | null {
  const spread = spreadOf(s.gaps);
  return spread && { min: round(s.gaps.min), ...spread };
}

function empty(h: Histogram): void {
  h.n = h.min = h.max = 0;
  h.counts.fill(0);
}

/** Begin a new row at `now` and forget the running one. What is still waiting
 *  goes on waiting, and gaps go on. */
export function restartRow(c: VizCost, now: number): void {
  for (const s of [c.ticks, c.sent, c.answers]) {
    s.count = 0;
    empty(s.gaps);
  }
  empty(c.late);
  c.start = now;
  c.firstRow = false;
  c.row = newRow();
}

/** The row that ends at `now`. The next one begins there. */
export function takeRow(c: VizCost, now: number, removed = false): VizCostSample {
  const r = c.row;
  const elapsedMs = round(now - c.start);
  const n = sliceAt(c, now);
  endSlices(r, n);
  const perSec = (count: number) => (n === 0 ? null : round(count / (elapsedMs / 1000)));
  const answered = c.answers.count;
  const waiting = c.lastSent - c.lastAnswered;
  const sample: VizCostSample = {
    id: c.id,
    name: c.name,
    width: c.width,
    height: c.height,
    elapsedMs,
    removed,
    firstRow: c.firstRow,
    ticks: c.ticks.count,
    tickGap: gapsOf(c.ticks),
    tickLate: spreadOf(c.late),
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
    tailMs: round(Math.max(0, now - c.start - n * SLICE_MS)),
    tailAnswered: r.inSlice,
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
