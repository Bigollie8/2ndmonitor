/** What each visualizer costs, from the `drawn` answers its frame sends.
 *
 *  All of it is the bundle's word: its code shares the frame with the runtime
 *  and can post any numbers it likes. So everything is checked and clamped, it
 *  takes constant memory however many answers arrive, and nothing but the perf
 *  HUD and the session log may read it. The one figure of our own is how many
 *  frames were sent, which tells a frozen bundle from a held picture.
 *
 *  Pure, like perfLog.ts. debug.ts feeds it, only while perfDebug is on. */

import { ACK_TIMEOUT_MS, MAX_OUTSTANDING } from '../sandbox/backPressure';

/** One surface over one stretch of time. Null means the bundle did not say, or
 *  drew nothing in that stretch.
 *
 *  A row is one of four things:
 *   - steady: `fps` is a rate it kept up for the whole stretch;
 *   - idle: `fps` is 0, nothing was asked of it and it drew nothing;
 *   - `partial`: it drew for some of the stretch only, or there is too little
 *     to go by. `fps` is null;
 *   - `stalled`: it was asked for pictures and did not deliver. `fps` is null. */
export interface VizCostSample {
  name: string;
  /** Pictures drawn per second. Frames merged into one picture count once. */
  fps: number | null;
  partial: boolean;
  /** Never together with `partial`. */
  stalled: boolean;
  /** Frames sent to the bundle and pictures it answered with, in this stretch.
   *  Two frames may be merged into one picture. */
  sent: number;
  answered: number;
  /** Mean and longest run of the bundle's frame handler. Script time: a WebGL
   *  bundle's drawing happens later, on the graphics card, and is in `gpuMs`. */
  ms: number | null;
  maxMs: number | null;
  /** Latest figures the bundle published through `viz.stats`. */
  gpuMs: number | null;
  level: number | null;
  scale: number | null;
  /** Canvas pixels, from the host. 0 for a DOM surface, which has no canvas,
   *  and until the first answer. */
  width: number;
  height: number;
}

/** Whole seconds the HUD's figures cover. */
const WINDOW_S = 5;
/** Least time to divide by: one draw is not 200 fps. */
const MIN_RATE_MS = 500;
/** Share of a stretch that may pass without drawing and still leave a rate. */
const MAX_SILENCE = 0.1;
/** A wait is silence when it is over this many times the usual one, or this
 *  many ms longer. Anything less is uneven pacing, and counts as drawing: 60 a
 *  second on a 144 Hz display waits two refreshes, then three. */
const SILENT_GAP = 2.5;
const SILENT_EXTRA_MS = 25;
/** More frames than this for each picture is not merging, it is not answering. */
const MAX_MERGED = 3;
/** The waits between answers are counted by length, four sizes to a doubling
 *  from 1 ms to 16 s, which gives a median without keeping the waits. */
const GAP_SIZES = 56;

interface Tally {
  sent: number; draws: number; ms: number; maxMs: number;
  /** When the first and last answers arrived. */
  first: number; last: number;
  /** How long frames had been waiting when the first answer came (which can
   *  reach back before this stretch), and the longest such wait after it. */
  firstWait: number; maxWait: number;
  /** Per size: how many waits between answers, and their sum. */
  gaps: Float64Array; gapSums: Float64Array;
}

function emptyTally(): Tally {
  return {
    sent: 0, draws: 0, ms: 0, maxMs: 0, first: 0, last: 0, firstWait: 0, maxWait: 0,
    gaps: new Float64Array(GAP_SIZES), gapSums: new Float64Array(GAP_SIZES),
  };
}

function clear(t: Tally): void {
  t.sent = t.draws = t.ms = t.maxMs = t.first = t.last = t.firstWait = t.maxWait = 0;
  t.gaps.fill(0);
  t.gapSums.fill(0);
}

export interface VizCost {
  name: string;
  firstAt: number;
  gpuMs: number | null;
  level: number | null;
  scale: number | null;
  width: number;
  height: number;
  /** Numbers of the newest frame sent and the newest answered. */
  lastSent: number;
  lastAnswered: number;
  /** Since when a sent frame has waited without any answer; null when none is
   *  waiting. */
  waitingSince: number | null;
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
    lastSent: 0, lastAnswered: 0, waitingSince: null,
    seconds: Array.from({ length: WINDOW_S + 1 }, () => Object.assign(emptyTally(), { second: -1 })),
    since: emptyTally(),
  };
}

function addGap(t: Tally, gap: number): void {
  const size = gap > 1 ? Math.min(GAP_SIZES - 1, Math.floor(Math.log2(gap) * 4)) : 0;
  t.gaps[size]! += 1;
  t.gapSums[size]! += Math.max(0, gap);
}

function add(t: Tally, ms: number, waited: number, now: number): void {
  if (t.draws === 0) {
    t.first = now;
    t.firstWait = waited;
  } else {
    addGap(t, now - t.last);
    t.maxWait = Math.max(t.maxWait, waited);
  }
  t.last = now;
  t.draws++;
  t.ms += ms;
  if (ms > t.maxMs) t.maxMs = ms;
}

/** The running second's tally. */
function slotAt(c: VizCost, now: number): Tally {
  const second = Math.floor(now / 1000);
  const slot = c.seconds[second % c.seconds.length]!;
  if (slot.second !== second) {
    clear(slot);
    slot.second = second;
  }
  return slot;
}

/** Was the surface drawing for the stretch as a whole? Held, paused, new or
 *  stopped for part of it, draws over time would be a rate it never ran at.
 *
 *  Its usual wait is the median one. What each long wait, and the time before
 *  the first answer and after the last, has beyond that is silence, and all of
 *  it together may be a tenth of the stretch. So `fps` is within 10%, plus or
 *  minus one picture in the stretch, of the rate while drawing: 60 can read 53
 *  over the log's 2 s, never 45 because of a hold. What it can still average
 *  is stutter: 60 with every fifth picture skipped reads 48, which is what was
 *  on screen.
 *
 *  Under three pictures there is no usual wait to go by: a surface drawing once
 *  a second looks just like a held one redrawn twice. So a steady 1 fps or
 *  slower is partial in the log's 2 s rows, and has to be read from `answered`.
 *  From 2 fps up, a steady rate is always given. For the same reason single
 *  pictures at even distances are a slow rate, whatever was meant by them. */
function coversStretch(t: Tally, from: number, to: number): boolean {
  if (to - from < MIN_RATE_MS || t.draws < 3) return false;
  // The lower of two middle ones: pairs of pictures with a hold between them
  // are as many short waits as long ones.
  let below = 0;
  let usual = 0;
  for (let i = 0; i < GAP_SIZES; i++) {
    below += t.gaps[i]!;
    if (below * 2 >= t.draws - 1) { usual = t.gapSums[i]! / t.gaps[i]!; break; }
  }
  let silent = Math.max(0, t.first - from - usual) + Math.max(0, to - t.last - usual);
  const longest = Math.min(usual * SILENT_GAP, usual + SILENT_EXTRA_MS);
  for (let i = 0; i < GAP_SIZES; i++) {
    const n = t.gaps[i]!;
    if (n > 0 && t.gapSums[i]! / n > longest) silent += t.gapSums[i]! - n * usual;
  }
  return silent <= (to - from) * MAX_SILENCE;
}

/** Count one frame sent to the bundle. `seq` is its number, from the ledger in
 *  backPressure.ts. */
export function addSent(c: VizCost, seq: number, now: number): void {
  // The first we hear of: anything older is not ours to wait for.
  if (c.lastSent === 0) c.lastAnswered = seq - 1;
  c.lastSent = seq;
  if (c.waitingSince === null) c.waitingSince = now;
  slotAt(c, now).sent++;
  c.since.sent++;
}

/** Count one `drawn` answer. `msg` is whatever the frame sent. */
export function addDrawn(c: VizCost, msg: unknown, width: number, height: number, now: number): void {
  const m = (typeof msg === 'object' && msg !== null ? msg : {}) as Record<string, unknown>;
  const ms = clamped(m.ms, 10_000) ?? 0;
  const waited = c.waitingSince === null ? 0 : now - c.waitingSince;
  const seq = m.seq;
  // An answer settles every older frame too: they were merged, or lost with a
  // frame document that has been replaced.
  if (typeof seq === 'number' && Number.isInteger(seq) && seq > c.lastAnswered && seq <= c.lastSent) c.lastAnswered = seq;
  c.waitingSince = c.lastAnswered < c.lastSent ? now : null;
  add(slotAt(c, now), ms, waited, now);
  add(c.since, ms, waited, now);
  c.gpuMs = clamped(m.gpuMs, 10_000);
  c.level = clamped(m.level, 99);
  c.scale = clamped(m.scale, 8);
  c.width = width;
  c.height = height;
}

/** `waitingSince` as it stood at `to`. */
function sampleOf(c: VizCost, t: Tally, from: number, to: number, waitingSince: number | null): VizCostSample {
  // A held picture keeps its last answer. Repeating it would count idle time as
  // active cost.
  const drew = t.draws > 0;
  const covered = coversStretch(t, from, to);
  // The longest it left a frame waiting, within this stretch.
  const waited = Math.max(
    drew ? Math.min(t.firstWait, t.first - from) : 0,
    t.maxWait,
    waitingSince === null ? 0 : to - Math.max(waitingSince, from),
  );
  // The host gives up on an answer after ACK_TIMEOUT_MS; so does this. A slow
  // bundle that keeps a steady pace has a rate all the same, unless most of
  // what it was sent came to nothing. The newest frames may still be on their
  // way. A bundle still compiling before its first picture is stalled too, and
  // so is one the browser holds back because it is out of view, or whose answers
  // sat waiting while the app's own thread was blocked.
  const stalled = t.draws * MAX_MERGED < t.sent - MAX_OUTSTANDING || (!covered && waited >= ACK_TIMEOUT_MS);
  // A surface newer than the stretch was not idle in it: it was not there.
  const idle = !drew && t.sent === 0 && waited <= 0 && to - Math.max(from, c.firstAt) >= MIN_RATE_MS;
  const partial = !stalled && !covered && !idle;
  return {
    name: c.name,
    fps: stalled || partial ? null : t.draws / ((to - from) / 1000),
    partial,
    stalled,
    sent: t.sent,
    answered: t.draws,
    ms: drew ? t.ms / t.draws : null,
    maxMs: drew ? t.maxMs : null,
    gpuMs: drew ? c.gpuMs : null,
    level: drew ? c.level : null,
    scale: drew ? c.scale : null,
    width: c.width,
    height: c.height,
  };
}

/** The last whole seconds, for the HUD, by the same rule as the log. The
 *  running second is left out: half of it would read as half the frame rate. So
 *  a new surface is partial until it has drawn for the whole window. */
export function recentCost(c: VizCost, now: number): VizCostSample {
  const second = Math.floor(now / 1000);
  const total = emptyTally();
  // Oldest first: the wait across two seconds counts too.
  for (let at = Math.max(0, second - WINDOW_S); at < second; at++) {
    const s = c.seconds[at % c.seconds.length]!;
    if (s.second !== at) continue;
    total.sent += s.sent;
    if (s.draws === 0) continue;
    if (total.draws === 0) {
      total.first = s.first;
      total.firstWait = s.firstWait;
    } else {
      addGap(total, s.first - total.last);
      total.maxWait = Math.max(total.maxWait, s.firstWait);
    }
    for (let i = 0; i < GAP_SIZES; i++) {
      total.gaps[i]! += s.gaps[i]!;
      total.gapSums[i]! += s.gapSums[i]!;
    }
    total.maxWait = Math.max(total.maxWait, s.maxWait);
    total.last = s.last;
    total.draws += s.draws;
    total.ms += s.ms;
    total.maxMs = Math.max(total.maxMs, s.maxMs);
  }
  // An answer in the running second ended the wait that the window ended on.
  const running = c.seconds[second % c.seconds.length]!;
  const answeredSince = running.second === second && running.draws > 0;
  const waitingSince = answeredSince
    ? (running.firstWait > 0 ? running.first - running.firstWait : null)
    : c.waitingSince;
  return sampleOf(c, total, Math.max(0, second - WINDOW_S) * 1000, second * 1000, waitingSince);
}

/** Everything since the previous call, `elapsedMs` ago, for the session log. */
export function takeCost(c: VizCost, elapsedMs: number, now: number): VizCostSample {
  const sample = sampleOf(c, c.since, now - elapsedMs, now, c.waitingSince);
  clear(c.since);
  return sample;
}

/** The rate as the HUD words it: a number only where the row has one. */
export function rateLabel(s: VizCostSample): string {
  if (s.stalled) return 'stalled';
  if (s.partial) return 'partial';
  if (s.fps == null) return '—';
  return s.fps > 0 ? `${s.fps.toFixed(1)}/s` : 'idle';
}
