/** Long-running performance session log.
 *
 * `debug.ts` measures things live (draw names, mounted surfaces, GPU samples,
 * fps, long tasks, resize fires) but only keeps a few seconds of history —
 * enough to explain a spike, not enough to see how the app behaves over an
 * hour of idle, or which viz creeps up in cost after a mode change. This
 * module adds that history: a fixed-capacity ring buffer of periodic samples
 * plus the aggregation and export helpers the HUD uses.
 *
 * It is deliberately pure — no DOM, no React, no import of debug.ts — so the
 * whole thing runs under `tsx --test` in plain node. debug.ts owns the data
 * source: it builds each `PerfSample` from its own counters (there is NO
 * second measurement path here) and drives `SessionLog.tick()` from a
 * `setInterval` that exists only while perfDebug is enabled.
 *
 * Memory bound (the reason the buffer is a ring, not a growing array):
 *   - DEFAULT_INTERVAL_MS = 2000, DEFAULT_CAPACITY = 3600 → 2 hours retained.
 *   - A sample is ~14 scalar/short-string fields (~200 B shaped object) plus a
 *     surfaces array (typically 0–6 short names, ~150 B) and a topDrawers list
 *     (≤ MAX_TOP_DRAWERS small objects, ~250 B) and a list of visualizer rows
 *     (≤ MAX_VIZ_COSTS, ~1 KB each, typically one).
 *     That is ~1.7 KB with one surface and ~17 KB with sixteen, so 3600 samples
 *     are ~6 MB typically and ~60 MB if sixteen surfaces stay up for two hours.
 *   - Once full, the oldest sample is overwritten; nothing is ever appended
 *     beyond capacity. On perfDebug disable the whole buffer is dropped.
 */

// ─── Sample shape ────────────────────────────────────────────────────────────

import { VIZ_SCHEMA, type VizCostSample } from './vizCost';

export interface DrawCount {
  name: string;
  count: number;
}

export interface PerfSample {
  /** Native process-tree CPU% and resident MB; optional for older exports. */
  cpu?: number | null;
  ramMb?: number | null;
  /** Epoch ms (Date.now()) when the sample was taken. */
  t: number;
  /** Mean GPU% of the sysmon samples that arrived since the previous sample;
   *  null when none arrived in the interval. */
  gpu: number | null;
  /** Max GPU% over the same window (null when none). */
  gpuMax: number | null;
  /** Most recent rAF-measured fps. */
  fps: number;
  perfMode: string;
  vizMode: string;
  /** Names of surfaces mounted at sample time (deduped). */
  surfaces: string[];
  /** Long tasks observed since the previous sample. */
  longTasks: number;
  /** Total long-task duration (ms) since the previous sample. */
  longTaskMs: number;
  /** Window `resize` events since the previous sample. */
  resizeFires: number;
  /** ResizeObserver callback entries since the previous sample. */
  roFires: number;
  /** Per-name draw counts since the previous sample, sorted desc, capped. */
  topDrawers: DrawCount[];
  /** `performance.memory.usedJSHeapSize` in bytes, or null if unavailable. */
  memory: number | null;
  /** What the fields below mean. Absent in samples from before there was a
   *  number for it, whose rows have other fields. */
  vizSchema?: number;
  /** One row per visualizer surface, over the time since the previous sample;
   *  capped, see keepVizRows. */
  viz?: VizCostSample[];
  /** How many rows there were (a surface that changed bundle has two), and how
   *  many of them are not in `viz`. */
  vizRows?: number;
  vizCut?: number;
  /** The rows left out, added up. The wait is the longest among them, over or
   *  still going on. */
  vizCutSent?: number;
  vizCutAnswered?: number;
  vizCutLongestWaitMs?: number | null;
}

export const DEFAULT_INTERVAL_MS = 2000;
export const DEFAULT_CAPACITY = 3600; // 2 h at 2 s
/** Cap on per-sample topDrawers so a pathological viz set can't inflate a sample. */
export const MAX_TOP_DRAWERS = 8;
/** The same for visualizer costs. A gallery page can have many previews. */
export const MAX_VIZ_COSTS = 16;

const longestWait = (r: VizCostSample) => Math.max(r.longestWaitMs ?? -1, r.oldestWaitingMs ?? -1);

/** As viz-sandbox-surface.tsx names the surface of a preview card. */
const isPreview = (r: VizCostSample) => r.name.endsWith(' (preview)');

/** The visualizer part of a sample. Rows of surfaces with nothing sent, answered
 *  or waiting are left out first, then previews, then the others: a slow or
 *  stuck main visualizer sends little, and is the row to look at. Among equals
 *  the shortest wait goes first (over or still going on), then the fewest frames
 *  sent, then the newest surface. Not by ticks: those differ by one from surface
 *  to surface by chance. What is left out is still added up. */
export function keepVizRows(rows: readonly VizCostSample[]): Pick<PerfSample,
  'vizSchema' | 'viz' | 'vizRows' | 'vizCut' | 'vizCutSent' | 'vizCutAnswered' | 'vizCutLongestWaitMs'> {
  const active = (r: VizCostSample) => Number(r.sent > 0 || r.answered > 0 || r.waitingAtEnd > 0);
  const cut = new Set([...rows]
    .sort((a, b) => active(b) - active(a) || Number(isPreview(a)) - Number(isPreview(b))
      || longestWait(b) - longestWait(a) || b.sent - a.sent || a.id - b.id)
    .slice(MAX_VIZ_COSTS));
  let sent = 0, answered = 0, wait = -1;
  for (const r of cut) {
    sent += r.sent;
    answered += r.answered;
    wait = Math.max(wait, longestWait(r));
  }
  return {
    vizSchema: VIZ_SCHEMA,
    // The sort is stable: of two rows of one surface the ended one comes first.
    viz: rows.filter((r) => !cut.has(r)).sort((a, b) => a.id - b.id),
    vizRows: rows.length,
    vizCut: cut.size,
    vizCutSent: sent,
    vizCutAnswered: answered,
    vizCutLongestWaitMs: wait < 0 ? null : wait,
  };
}

// ─── Ring buffer ─────────────────────────────────────────────────────────────

export class RingBuffer<T> {
  readonly capacity: number;
  private buf: (T | undefined)[];
  private head = 0; // index of the oldest element
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError(`RingBuffer capacity must be a positive integer, got ${capacity}`);
    }
    this.capacity = capacity;
    this.buf = new Array<T | undefined>(capacity);
  }

  get size(): number {
    return this.count;
  }

  /** Append; overwrites the oldest element once full. */
  push(item: T): void {
    if (this.count < this.capacity) {
      this.buf[(this.head + this.count) % this.capacity] = item;
      this.count++;
    } else {
      this.buf[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  /** Oldest → newest. */
  toArray(): T[] {
    const out: T[] = new Array(this.count);
    for (let i = 0; i < this.count; i++) {
      out[i] = this.buf[(this.head + i) % this.capacity] as T;
    }
    return out;
  }

  /** Newest element or undefined when empty. */
  last(): T | undefined {
    if (this.count === 0) return undefined;
    return this.buf[(this.head + this.count - 1) % this.capacity];
  }

  clear(): void {
    // Release references so the retained samples can be collected.
    this.buf = new Array<T | undefined>(this.capacity);
    this.head = 0;
    this.count = 0;
  }
}

// ─── Aggregation ─────────────────────────────────────────────────────────────

export interface Stats {
  n: number;
  min: number;
  avg: number;
  max: number;
  /** Nearest-rank 95th percentile. */
  p95: number;
}

/** min/avg/max/p95 over `pick(sample)`; null/non-finite picks are skipped.
 *  Returns null when nothing finite was picked. */
export function stats(samples: readonly PerfSample[], pick: (s: PerfSample) => number | null | undefined): Stats | null {
  const vals: number[] = [];
  for (const s of samples) {
    const v = pick(s);
    if (v != null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length === 0) return null;
  vals.sort((a, b) => a - b);
  let sum = 0;
  for (const v of vals) sum += v;
  const rank = Math.max(1, Math.ceil(0.95 * vals.length));
  return {
    n: vals.length,
    min: vals[0]!,
    avg: sum / vals.length,
    max: vals[vals.length - 1]!,
    p95: vals[rank - 1]!,
  };
}

/** Sum per-name draw counts across samples → top N by total draws. */
export function topDrawers(samples: readonly PerfSample[], n = 10): DrawCount[] {
  const totals = new Map<string, number>();
  for (const s of samples) {
    for (const d of s.topDrawers) {
      totals.set(d.name, (totals.get(d.name) ?? 0) + d.count);
    }
  }
  return sortCounts(totals).slice(0, n);
}

/** How many samples each surface was mounted in → top N by frequency. */
export function topSurfaces(samples: readonly PerfSample[], n = 10): DrawCount[] {
  const freq = new Map<string, number>();
  for (const s of samples) {
    for (const name of s.surfaces) {
      freq.set(name, (freq.get(name) ?? 0) + 1);
    }
  }
  return sortCounts(freq).slice(0, n);
}

/** Reduce a raw name→count map to a sorted, capped topDrawers list. Used by
 *  debug.ts when building a sample, and by the reducers above. */
export function sortCounts(counts: ReadonlyMap<string, number>, cap = Infinity): DrawCount[] {
  const list: DrawCount[] = [];
  for (const [name, count] of counts) {
    if (count > 0) list.push({ name, count });
  }
  list.sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return cap === Infinity ? list : list.slice(0, cap);
}

export interface SessionSummary {
  samples: number;
  /** Time between the first and last sample, ms (0 for < 2 samples). */
  spanMs: number;
  gpu: Stats | null;
  fps: Stats | null;
  memory: Stats | null;
  longTaskCount: number;
  longTaskMs: number;
  resizeFires: number;
  roFires: number;
  topDrawers: DrawCount[];
  topSurfaces: DrawCount[];
}

export function summarize(samples: readonly PerfSample[]): SessionSummary {
  const first = samples[0];
  const last = samples[samples.length - 1];
  let longTaskCount = 0, longTaskMs = 0, resizeFires = 0, roFires = 0;
  for (const s of samples) {
    longTaskCount += s.longTasks;
    longTaskMs += s.longTaskMs;
    resizeFires += s.resizeFires;
    roFires += s.roFires;
  }
  return {
    samples: samples.length,
    spanMs: first && last && samples.length > 1 ? last.t - first.t : 0,
    gpu: stats(samples, (s) => s.gpu),
    fps: stats(samples, (s) => s.fps),
    memory: stats(samples, (s) => s.memory),
    longTaskCount,
    longTaskMs,
    resizeFires,
    roFires,
    topDrawers: topDrawers(samples, 5),
    topSurfaces: topSurfaces(samples, 5),
  };
}

/** `hh:mm` for a span in ms (hours are not wrapped, so 26 h → "26:00"). */
export function formatSpan(ms: number): string {
  const totalMin = Math.floor(Math.max(0, ms) / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}

// ─── Serialisation ───────────────────────────────────────────────────────────

export interface PerfLogJSON {
  version: 1;
  intervalMs: number;
  capacity: number;
  /** ISO time the export was produced. */
  exportedAt: string;
  /** VIZ_SCHEMA and VIZ_NOTES at the time. Absent in older exports. */
  vizSchema?: number;
  notes?: readonly string[];
  samples: PerfSample[];
}

/** How to read the visualizer figures: `notes` in the JSON export. Not in the
 *  CSV, whose first line has to be the column names. */
export const VIZ_NOTES: readonly string[] = [
  'viz has one row for each visualizer surface, for the time since the previous sample. The fps of the sample itself is the app window, not a visualizer. The rows hold counts and times only: whether a run was good or bad is for the reader to say.',
  'id is the number of the surface, given out in the order surfaces first did something and never given to another one while perf debug stays on. Follow a surface by its id: two surfaces can have the same name, and one surface can change to another visualizer. The rows of a sample are in id order. A surface that changed since the previous sample has a row for each, with the same id, the ended one first.',
  'All times are in ms, to a hundredth. name is the bundle, with (preview) for a small card. width and height are the canvas pixels the app asked for: 0 for a visualizer without a canvas, and until a frame has been sent to it.',
  'elapsedMs is the length of the row. It runs from the previous sample (or from when the log was cleared), or from the first thing that happened on this surface if that was later, to this sample. removed is true if the surface went away or changed to another visualizer; its row then ends at that moment.',
  'firstRow is true if the row began with the first thing that happened on the surface under this name. A tick or frame at the very start of a row makes its quotients read high (12 a second can read 12.5), and a visualizer may still be loading, so do not compare the quotients of such a row with those of others.',
  'ticks counts the animation callbacks that reached this surface. When nothing is to be drawn (a held or silent picture, or a paused one) or the window is hidden, the surface stops asking for them and there are few or none. That says nothing about the display.',
  'sent counts the frames the app sent to the visualizer. answered counts the answers that came back. The runtime merges frames that arrive together and answers once, so answered can be lower than sent. An answer means the runtime took the frame, not that a picture was drawn: see handled.',
  'tickGap, sentGap and answerGap are the times between one tick, frame or answer and the next. A gap counts in the row it ends in, in full, even if it began many rows earlier or before the log was cleared. The first tick, frame or answer of a surface has no gap. They are null when no gap ended in the row.',
  'tickGap is taken between the timestamps the browser gave the animation frames, so it shows the display\'s pace, the frames this window missed and any time the surface was not asking for them, and not how late a callback ran. sentGap and answerGap are taken when the app sent the frame or heard the answer, so they include that lateness. tickLate is how long after its frame\'s timestamp the callback of this surface ran: time the app\'s own thread was busy, with other surfaces\' callbacks too. tickGap and tickLate are null in a row with ticks if the browser gave no timestamps.',
  'In a gap, min and max are exact; in tickLate, max is. p50 and p95 are the nearest-rank median and 95th percentile, found in buckets a 24th of a doubling wide from 0.25 ms to 8.2 s. Each is the mean of the times in its bucket, or the shortest or longest of them if the rank is that one\'s, so it is within 3% of the exact value, apart from the rounding, but may be a time that never occurred. A difference between two runs\' p50 or p95 smaller than the resolution (3%) is not evidence of a difference, and where many times lie close to the edge of a bucket the buckets alone can make one of nearly twice that. p50 equal to p95 means the same within that 3%, not that the pace was even: look at min and max too (the CSV has no min for tickGap). Below 0.25 ms they are within 0.25 ms, and above 8.2 s only min and max can be relied on.',
  'answeredPerSec is answered divided by elapsedMs in seconds, and sentPerSec is the same for sent. They are averages over the whole row and may be rates it never ran at: compare slices and answerGap. They are null in a row under 250 ms, which is one where the n of slices is 0: elapsedMs is rounded and can then read 250.',
  'handled counts the answers in which at least one frame handler of the visualizer returned without throwing. errors counts those in which at least one threw. An answer can be in both. A handler that returns a promise has returned: if it fails later it still counts as handled, and the failure is not in the log. noHandler counts the answers in which there was no frame handler to run. That is so when the code did not load, and also for a visualizer that draws from an animation loop of its own. An answer that did not say is in none of the three.',
  'Everything that comes with an answer is the visualizer\'s own word: answered, answerGap, longestWaitMs, waitingAtEnd, oldestWaitingMs, slices, tailAnswered, handled, errors, noHandler, contextLost, ms, maxMs, gpuMs, level and scale. Its code can send false answers or hold true ones back, so these describe a visualizer that does not try to mislead. elapsedMs, ticks, tickGap, tickLate, sent and sentGap are the app\'s own, though what a visualizer answers decides when the next frame is sent.',
  'contextLost counts the answers given while the canvas had lost its WebGL context, so that nothing drawn on it can be seen. It covers only the canvas the app provides.',
  'longestWaitMs is the longest time from sending a frame to the answer that covered it, among the answers that came in this row. It is measured in full even if the frame was sent rows earlier, so it includes time the window was hidden (ticks is then 0 in the rows between), time the app itself was busy (tickGap max or tickLate max is then long too), and a reload of the visualizer, whose lost frames count as answered by the first answer after it. It is null if no frame was answered.',
  'waitingAtEnd is how many frames had no answer yet when the row ended, and oldestWaitingMs how long the oldest of them had waited, in full; null if there are none. One or two are usually just on their way.',
  'longestWaitMs and oldestWaitingMs are exact as long as no more than 128 frames wait at once, which takes about a minute without an answer. With more, the send times of the 64 oldest and the 64 newest are known. If an answer then covers more than those oldest but not up to those newest, the frames left are timed from the next one that is known, and both read short.',
  'slices cuts the row into pieces of ms length from its start. n is how many whole ones there are, minAnswered and maxAnswered are the fewest and most answers in one of them (null if n is 0), and emptyCount is how many had none. tailMs is what is left after the last whole one and tailAnswered the answers in it. A row is about 2 s but not exactly, so one run has 7 slices and a long tail where the next has 8 and a short one: minAnswered, maxAnswered and emptyCount can be compared only between rows with the same n, together with the tail.',
  'A slice at an even 60 a second holds 15 answers, and 14 to 16 with a millisecond of wobble. Below about 4 answers a second there is less than one for each slice, so empty ones mostly show the rate. A rate that alternates faster than a slice shows in answerGap instead.',
  'firstAnswerAtMs and lastAnswerAtMs are when the first and last answer came, from the start of the row. They are null if there was none.',
  'ms and maxMs are the mean and longest time spent in the visualizer\'s own frame handlers, over the answers counted in handled. This is script time, not graphics card time. They are null if there was no such answer.',
  'gpuMs, level and scale are the last values the visualizer itself reported in this row. They are null if it reported none, which says nothing about its cost.',
  'vizSchema is the version of these rules; a sample without it, or with another number, was made under other ones. vizRows is how many rows there were, and vizCut how many of those were left out because a sample keeps 16. Rows with nothing sent, nothing answered and nothing waiting are left out first, then those of previews, then the others. Within each of these three the row with the shortest wait goes first (the longer of longestWaitMs and oldestWaitingMs, none being the shortest), then the one with the fewest frames sent, then the one with the highest id. vizCutSent and vizCutAnswered are the sums over the rows left out, and vizCutLongestWaitMs is the longest wait among them, over or still going on.',
  'The CSV has these in its viz cell, except the min of tickGap, firstAnswerAtMs, lastAnswerAtMs and the ms of slices: one [name] and key=value list for each row, with characters that would break the cell written as _ in the name. Null values are left out, px if the size is 0, and firstRow and removed unless they are true. This JSON has all of them.',
  'The perf debug HUD shows the newest sample, so it is up to one interval old. Its draw rates, long tasks and resizes cover the last 5 seconds.',
];

export const CSV_COLUMNS = [
  't', 'iso', 'gpu', 'gpuMax', 'fps', 'perfMode', 'vizMode',
  'surfaceCount', 'surfaces', 'longTasks', 'longTaskMs',
  'resizeFires', 'roFires', 'topDrawers', 'memoryBytes', 'cpu', 'ramMb', 'viz', 'vizCut',
  'vizSchema', 'vizRows', 'vizCutSent', 'vizCutAnswered', 'vizCutLongestWaitMs',
] as const;

/** RFC 4180-style quoting: wrap when the value holds a comma, quote, CR or
 *  LF; double any embedded quotes. Plain values pass through untouched. */
export function csvEscape(v: string | number | null | undefined): string {
  if (v == null) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** `name:count;name:count` — compact per-sample drawer cell. Names are
 *  sanitised so the two separators can't be confused with content. */
export function encodeDrawers(list: readonly DrawCount[]): string {
  return list
    .map((d) => `${d.name.replace(/[:;]/g, '_')}:${d.count}`)
    .join(';');
}

/** `[name] id=1 elapsed=2000 ticks=288 sent=120 answered=120 ...`, one per surface,
 *  joined with `;`. A figure that is null, or that a row from an older export
 *  does not have, is left out, and so are a size of 0 and a flag that is not set.
 *  The bracket keeps a bundle name from starting the cell: a spreadsheet would
 *  run one that begins with `=`, `+`, `-` or `@`. */
export function encodeVizCosts(list: readonly Partial<VizCostSample>[] | undefined): string {
  const part = (key: string, v: number | null | undefined) => (v == null ? '' : ` ${key}=${round(v, 2)}`);
  return (list ?? []).map((c) => `[${(c.name ?? '').replace(/[[\];=",\p{C}\p{Zl}\p{Zp}]/gu, '_')}]`
    + part('id', c.id) + part('elapsed', c.elapsedMs) + (c.width ? ` px=${c.width}x${c.height}` : '')
    + part('ticks', c.ticks) + part('tick50', c.tickGap?.p50) + part('tick95', c.tickGap?.p95) + part('tickMax', c.tickGap?.max)
    + part('late50', c.tickLate?.p50) + part('late95', c.tickLate?.p95) + part('lateMax', c.tickLate?.max)
    + part('sent', c.sent) + part('sentGapMin', c.sentGap?.min) + part('sentGap50', c.sentGap?.p50) + part('sentGap95', c.sentGap?.p95) + part('sentGapMax', c.sentGap?.max)
    + part('answered', c.answered) + part('gapMin', c.answerGap?.min) + part('gap50', c.answerGap?.p50) + part('gap95', c.answerGap?.p95) + part('gapMax', c.answerGap?.max)
    + part('perSec', c.answeredPerSec) + part('sentPerSec', c.sentPerSec)
    + part('wait', c.longestWaitMs) + part('waiting', c.waitingAtEnd) + part('oldest', c.oldestWaitingMs)
    + part('slices', c.slices?.n) + part('sliceMin', c.slices?.minAnswered) + part('sliceMax', c.slices?.maxAnswered) + part('empty', c.slices?.emptyCount)
    + part('tail', c.tailMs) + part('tailAnswered', c.tailAnswered)
    + part('handled', c.handled) + part('errors', c.errors) + part('noHandler', c.noHandler) + part('contextLost', c.contextLost)
    + part('ms', c.ms) + part('max', c.maxMs) + part('gpu', c.gpuMs) + part('level', c.level) + part('scale', c.scale)
    + (c.firstRow ? ' firstRow=1' : '') + (c.removed ? ' removed=1' : '')).join(';');
}

export function toCSV(samples: readonly PerfSample[]): string {
  const lines: string[] = [CSV_COLUMNS.join(',')];
  for (const s of samples) {
    lines.push([
      s.t,
      new Date(s.t).toISOString(),
      s.gpu == null ? '' : round(s.gpu, 2),
      s.gpuMax == null ? '' : round(s.gpuMax, 2),
      s.fps,
      s.perfMode,
      s.vizMode,
      s.surfaces.length,
      s.surfaces.map((n) => n.replace(/\|/g, '_')).join('|'),
      s.longTasks,
      round(s.longTaskMs, 1),
      s.resizeFires,
      s.roFires,
      encodeDrawers(s.topDrawers),
      s.memory == null ? '' : s.memory,
      s.cpu == null ? '' : round(s.cpu, 2),
      s.ramMb == null ? '' : round(s.ramMb, 2),
      encodeVizCosts(s.viz),
      s.vizCut,
      s.vizSchema,
      s.vizRows,
      s.vizCutSent,
      s.vizCutAnswered,
      s.vizCutLongestWaitMs,
    ].map(csvEscape).join(','));
  }
  return lines.join('\n') + '\n';
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

// ─── Session log (buffer + tick driver) ──────────────────────────────────────

export interface SessionLogOptions {
  /** Builds one sample from the live counters. Provided by debug.ts. */
  collect: () => PerfSample;
  capacity?: number;
  intervalMs?: number;
}

/** A ring of samples plus the `tick()` that fills it. Timer-agnostic so it is
 *  testable; `startSessionLog` adds the real `setInterval`. */
export class SessionLog {
  readonly capacity: number;
  readonly intervalMs: number;
  private readonly ring: RingBuffer<PerfSample>;
  private readonly collect: () => PerfSample;
  /** Of the samples as they are now. The HUD asks far more often than they change. */
  private summed: SessionSummary | null = null;
  /** What explains the rows. A log loaded from an export keeps the export's
   *  own, or none: today's notes are not true of rows made under other rules. */
  private about: Pick<PerfLogJSON, 'vizSchema' | 'notes'> = { vizSchema: VIZ_SCHEMA, notes: VIZ_NOTES };

  constructor(opts: SessionLogOptions) {
    this.capacity = opts.capacity ?? DEFAULT_CAPACITY;
    this.intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.ring = new RingBuffer<PerfSample>(this.capacity);
    this.collect = opts.collect;
  }

  get size(): number {
    return this.ring.size;
  }

  /** Take one sample now. Collector errors are swallowed so a broken probe
   *  can't take the interval down with it. */
  tick(): void {
    let s: PerfSample;
    try {
      s = this.collect();
    } catch (e) {
      console.warn('perf session log collector threw', e);
      return;
    }
    this.ring.push(s);
    this.summed = null;
  }

  samples(): PerfSample[] {
    return this.ring.toArray();
  }

  last(): PerfSample | undefined {
    return this.ring.last();
  }

  clear(): void {
    this.ring.clear();
    this.summed = null;
  }

  summary(): SessionSummary {
    return this.summed ??= summarize(this.samples());
  }

  toJSON(): PerfLogJSON {
    return {
      version: 1,
      intervalMs: this.intervalMs,
      capacity: this.capacity,
      exportedAt: new Date().toISOString(),
      ...this.about,
      samples: this.samples(),
    };
  }

  toJSONString(): string {
    return JSON.stringify(this.toJSON());
  }

  toCSV(): string {
    return toCSV(this.samples());
  }

  /** Rebuild a log from an export (oldest → newest preserved; extra samples
   *  beyond `capacity` wrap exactly as live sampling would). */
  static fromJSON(json: PerfLogJSON, collect: () => PerfSample = () => { throw new Error('no collector'); }): SessionLog {
    if (json.version !== 1) throw new Error(`unsupported perf log version ${String((json as { version: unknown }).version)}`);
    const log = new SessionLog({ collect, capacity: json.capacity, intervalMs: json.intervalMs });
    log.about = {
      ...(json.vizSchema !== undefined && { vizSchema: json.vizSchema }),
      ...(json.notes !== undefined && { notes: json.notes }),
    };
    for (const s of json.samples) log.ring.push(s);
    return log;
  }
}

export interface RunningSessionLog {
  log: SessionLog;
  /** Stops the interval and drops every retained sample. */
  stop: () => void;
}

/** Start sampling on a `setInterval`. The first sample is taken after one
 *  interval (not immediately) so its "since last sample" deltas cover a full
 *  window. Call `stop()` on perfDebug disable — it clears the buffer too. */
export function startSessionLog(opts: SessionLogOptions): RunningSessionLog {
  const log = new SessionLog(opts);
  const id = setInterval(() => log.tick(), log.intervalMs);
  return {
    log,
    stop: () => {
      clearInterval(id);
      log.clear();
    },
  };
}

/** `performance.memory.usedJSHeapSize` where the runtime exposes it
 *  (Chromium/WebView2); null elsewhere. Safe to call under node. */
export function readUsedJSHeap(): number | null {
  if (typeof performance === 'undefined') return null;
  const mem = (performance as unknown as { memory?: { usedJSHeapSize?: unknown } }).memory;
  const v = mem?.usedJSHeapSize;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
