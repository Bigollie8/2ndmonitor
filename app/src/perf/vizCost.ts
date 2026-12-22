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
 *   - `partial`: it drew for some of the stretch only, its rate changed on the
 *     way, or there is too little to go by. `fps` is null;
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

/** Least time to divide by: one draw is not 200 fps. */
const MIN_RATE_MS = 500;
/** Share of a stretch that may pass without drawing and still leave a rate. */
const MAX_SILENCE = 0.1;
/** A wait is silence when it is over this many times the usual one, or this
 *  many ms longer. Anything less is uneven pacing, and counts as drawing: 60 a
 *  second on a 144 Hz display waits two refreshes, then three. */
const SILENT_GAP = 2.5;
const SILENT_EXTRA_MS = 25;
/** Answers this soon after one another came at one moment: the app's thread was
 *  busy, or the bundle handed in two at once. Each still counts as a picture. */
const MOMENT_MS = 4;
/** The pace is compared between pieces at least this long. The piece the
 *  stretch ends on may be shorter, but not so short that one wait decides. */
const PIECE_MS = 500;
const LAST_PIECE_MS = 300;
/** How much slower than the fastest piece the slowest may be: this share, or
 *  one picture, which is all a slow rate can differ by. */
const MAX_CHANGE = 0.15;
/** More frames than this for each picture is not merging, it is not answering. */
const MAX_MERGED = 3;
/** The waits between answers are counted by length, four sizes to a doubling
 *  from 1 ms to 16 s, which gives a median without keeping the waits. */
const GAP_SIZES = 56;

interface Tally {
  sent: number; draws: number; ms: number; maxMs: number;
  /** When the first answer arrived, and when the newest moment began. */
  first: number; last: number;
  /** How long frames had been waiting when the first answer came (which can
   *  reach back before this stretch), and the longest such wait after it. */
  firstWait: number; maxWait: number;
  /** Per size: how many waits between moments, and their sum. */
  gaps: Float64Array; gapSums: Float64Array;
  /** Pictures in the newest moment. */
  atLast: number;
  /** The running piece: the moment it began at, the pictures and waits since
   *  (the newest moment's not yet counted), and its longest wait. */
  pieceFrom: number; pieceDraws: number; pieceGaps: number; pieceLongest: number;
  /** Pictures per ms of the fastest and slowest finished pieces, and how long
   *  the slowest was. */
  fast: number; slow: number; slowMs: number;
}

function emptyTally(): Tally {
  return {
    sent: 0, draws: 0, ms: 0, maxMs: 0, first: 0, last: 0, firstWait: 0, maxWait: 0,
    gaps: new Float64Array(GAP_SIZES), gapSums: new Float64Array(GAP_SIZES),
    atLast: 0, pieceFrom: 0, pieceDraws: 0, pieceGaps: 0, pieceLongest: 0, fast: 0, slow: Infinity, slowMs: 0,
  };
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
  /** When the newest frame was sent. */
  sentAt: number;
  /** Since the session log last asked. */
  since: Tally;
  /** The row the log got then, for the HUD. */
  row: VizCostSample;
}

function clamped(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : null;
}

export function createVizCost(name: string, now: number): VizCost {
  return {
    name, firstAt: now, gpuMs: null, level: null, scale: null, width: 0, height: 0,
    lastSent: 0, lastAnswered: 0, waitingSince: null, sentAt: now,
    since: emptyTally(),
    row: {
      name, fps: null, partial: false, stalled: false, sent: 0, answered: 0,
      ms: null, maxMs: null, gpuMs: null, level: null, scale: null, width: 0, height: 0,
    },
  };
}

function addGap(t: Tally, gap: number): void {
  const size = gap > 1 ? Math.min(GAP_SIZES - 1, Math.floor(Math.log2(gap) * 4)) : 0;
  t.gaps[size]! += 1;
  t.gapSums[size]! += Math.max(0, gap);
}

/** Is a wait of `gap` more than uneven pacing, where `usual` is the rule? */
function isSilence(gap: number, usual: number): boolean {
  return gap > Math.min(usual * SILENT_GAP, usual + SILENT_EXTRA_MS);
}

/** The newest moment is over: count its pictures, and end the piece on it if
 *  that is `least` ms long. */
function endMoment(t: Tally, least: number): void {
  t.pieceDraws += t.atLast;
  t.atLast = 0;
  const ms = t.last - t.pieceFrom;
  if (ms < least) return;
  // One long wait is a hold or a blocked thread, which coversStretch judges,
  // not a slower pace. After a block the missed pictures may all come at once
  // or never, so the piece counts as slow only if it is without that wait, and
  // as fast only if it is with it.
  const usual = (ms - t.pieceLongest) / Math.max(1, t.pieceGaps - 1);
  const active = t.pieceGaps > 1 && isSilence(t.pieceLongest, usual) ? ms - t.pieceLongest + usual : ms;
  t.fast = Math.max(t.fast, t.pieceDraws / ms);
  if (t.pieceDraws / active < t.slow) {
    t.slow = t.pieceDraws / active;
    t.slowMs = active;
  }
  t.pieceFrom = t.last;
  t.pieceDraws = t.pieceGaps = t.pieceLongest = 0;
}

function add(t: Tally, ms: number, waited: number, now: number): void {
  if (t.draws === 0) {
    t.first = t.last = t.pieceFrom = now;
    t.firstWait = waited;
  } else {
    t.maxWait = Math.max(t.maxWait, waited);
    const gap = now - t.last;
    if (gap < MOMENT_MS) {
      t.atLast++;
    } else {
      // The pictures a piece begins on belong to the wait before them.
      if (t.last > t.first) endMoment(t, PIECE_MS);
      addGap(t, gap);
      t.pieceGaps++;
      t.pieceLongest = Math.max(t.pieceLongest, gap);
      t.last = now;
      t.atLast = 1;
    }
  }
  t.draws++;
  t.ms += ms;
  if (ms > t.maxMs) t.maxMs = ms;
}

/** Was the surface drawing for the stretch as a whole? Held, paused, new or
 *  stopped for part of it, draws over time would be a rate it never ran at.
 *
 *  Its usual wait is the median one. What each long wait, and the time before
 *  the first answer and after the last, has beyond that is silence, and all of
 *  it together may be a tenth of the stretch. So 60 can read 53 over the log's
 *  2 s, never 45 because of a hold. What it can still average is stutter: 60
 *  with every fifth picture skipped reads 48, which is what was on screen.
 *
 *  Under three moments there is no usual wait to go by: a surface drawing once
 *  a second looks just like a held one redrawn twice. So a steady 1 fps or
 *  slower is partial in the log's 2 s rows, and has to be read from `answered`.
 *  From 2 fps up, a steady rate is always given. For the same reason single
 *  pictures at even distances are a slow rate, whatever was meant by them. */
function coversStretch(t: Tally, from: number, to: number): boolean {
  let waits = 0;
  for (let i = 0; i < GAP_SIZES; i++) waits += t.gaps[i]!;
  if (to - from < MIN_RATE_MS || waits < 2) return false;
  // The lower of two middle ones: pairs of pictures with a hold between them
  // are as many short waits as long ones.
  let below = 0;
  let usual = 0;
  for (let i = 0; i < GAP_SIZES; i++) {
    below += t.gaps[i]!;
    if (below * 2 >= waits) { usual = t.gapSums[i]! / t.gaps[i]!; break; }
  }
  let silent = Math.max(0, t.first - from - usual) + Math.max(0, to - t.last - usual);
  for (let i = 0; i < GAP_SIZES; i++) {
    const n = t.gaps[i]!;
    if (n > 0 && isSilence(t.gapSums[i]! / n, usual)) silent += t.gapSums[i]! - n * usual;
  }
  return silent <= (to - from) * MAX_SILENCE;
}

/** Did it keep one pace? 60 a second and then 30 is no silence, but 45 was never
 *  on screen. A regular stutter is as slow in one piece as in the next. What
 *  gets by is a change that lasts under about 200 ms. An irregular stutter that
 *  falls mostly in one piece does not. */
function keptPace(t: Tally): boolean {
  return t.slow >= t.fast * (1 - MAX_CHANGE) || (t.fast - t.slow) * t.slowMs <= 1;
}

/** Count one frame sent to the bundle. `seq` is its number, from the ledger in
 *  backPressure.ts. */
export function addSent(c: VizCost, seq: number, now: number): void {
  // The first we hear of: anything older is not ours to wait for.
  if (c.lastSent === 0) c.lastAnswered = seq - 1;
  c.lastSent = seq;
  // An active host asks again every ACK_TIMEOUT_MS, so a longer pause was its
  // own: hidden, or held. The bundle did not keep it waiting then.
  if (c.waitingSince === null || now - c.sentAt > 2 * ACK_TIMEOUT_MS) c.waitingSince = now;
  c.sentAt = now;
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
  add(c.since, ms, waited, now);
  c.gpuMs = clamped(m.gpuMs, 10_000);
  c.level = clamped(m.level, 99);
  c.scale = clamped(m.scale, 8);
  c.width = width;
  c.height = height;
}

/** The row for the stretch `from` to `to`. Call once: it ends the tally. */
function sampleOf(c: VizCost, from: number, to: number): VizCostSample {
  const t = c.since;
  // A held picture keeps its last answer. Repeating it would count idle time as
  // active cost.
  const drew = t.draws > 0;
  if (t.last > t.first) endMoment(t, LAST_PIECE_MS);
  const covered = coversStretch(t, from, to);
  // The longest it left a frame waiting, within this stretch.
  const waited = Math.max(
    drew ? Math.min(t.firstWait, t.first - from) : 0,
    t.maxWait,
    c.waitingSince === null ? 0 : to - Math.max(c.waitingSince, from),
  );
  // The host gives up on an answer after ACK_TIMEOUT_MS; so does this. A slow
  // bundle that keeps a steady pace has a rate all the same, unless most of
  // what it was sent came to nothing. The newest frames may still be on their
  // way. A bundle still compiling before its first picture is stalled too, and
  // so is one the browser holds back because it is out of view, or whose answers
  // sat waiting while the app's own thread was blocked. With nothing sent it is
  // not: a frozen bundle on an active surface is asked again every half second,
  // and one that is hidden or paused with frames unanswered is not asked.
  const stalled = t.draws * MAX_MERGED < t.sent - MAX_OUTSTANDING
    || (t.sent > 0 && !covered && waited >= ACK_TIMEOUT_MS);
  // A surface newer than the stretch was not idle in it: it was not there.
  const idle = !drew && t.sent === 0 && to - Math.max(from, c.firstAt) >= MIN_RATE_MS;
  const partial = !stalled && !idle && !(covered && keptPace(t));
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

/** Everything since the previous call, `elapsedMs` ago, for the session log. */
export function takeCost(c: VizCost, elapsedMs: number, now: number): VizCostSample {
  c.row = sampleOf(c, now - elapsedMs, now);
  c.since = emptyTally();
  return c.row;
}

/** The rate as the HUD words it: a number only where the row has one. */
export function rateLabel(s: VizCostSample): string {
  if (s.stalled) return 'stalled';
  if (s.partial) return 'partial';
  if (s.fps == null) return '—';
  return s.fps > 0 ? `${s.fps.toFixed(1)}/s` : 'idle';
}
