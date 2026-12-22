/** Performance debugging instrumentation.
 *
 * Goal: when GPU% spikes, identify the *root cause* by capturing what was
 * happening on the main thread and which surfaces were mounted at the moment
 * of the spike. Everything in this module is gated behind `enable()` so it
 * costs nothing in production unless the user flips the perfDebug tweak.
 *
 * Wiring summary:
 *   - useAnimateGate (viz.tsx) tags each draw with a name → `recordDraw(name)`
 *   - HiFiVizSurface registers the active viz name        → `registerSurface()`
 *   - VizGallery / EditOverlay / Onboarding can also register themselves
 *   - App.tsx pipes sysmon GPU samples in                  → `recordGpuSample()`
 *   - App.tsx pipes rAF-measured fps in                    → `recordFps()`
 *   - Window resize listener increments                    → `recordResize()`
 *   - SandboxVizSurface tells of each tick of its loop     → `recordVizTick()`
 *     each frame it sends                                  → `recordVizSent()`
 *     and each `drawn` answer                              → `recordVizCost()`
 *   - PerformanceObserver('longtask') is set up on enable
 *   - ResizeObserver constructor is wrapped on enable so we count callback fires
 *   - A session log (perfLog.ts) samples all of the above every 2 s into a
 *     2 h ring buffer while enabled; the HUD exports it as JSON/CSV
 *
 * Output: a snapshot you can read live (HUD) or freeze when a spike fires,
 * plus the long-running session log for offline trend analysis.
 *
 * No React imports — this is a plain TS module. The HUD lives in PerfDebugHUD.tsx.
 */

import { useEffect, useSyncExternalStore } from 'react';
import {
  type PerfSample,
  type SessionLog,
  MAX_TOP_DRAWERS,
  keepVizRows,
  readUsedJSHeap,
  sortCounts,
  startSessionLog,
} from './perfLog';
import { addDrawn, addSent, addTick, createVizCost, restartRow, takeRow, type VizCost, type VizCostSample } from './vizCost';

let resources: { cpu: number | null; ramMb: number | null; at: number } = { cpu: null, ramMb: null, at: -Infinity };
export function recordAppResources(cpu: number, ramMb: number): void {
  if (state.enabled) resources = { cpu, ramMb, at: performance.now() };
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface LongTaskRecord {
  ts: number;             // performance.now() at task start
  duration: number;       // ms
  /** Most-recent draw name when the long task fired (heuristic attribution). */
  attributedTo: string | null;
}

export interface SpikeRecord {
  ts: number;             // performance.now() when detected
  wallTime: string;       // human-readable HH:MM:SS.mmm
  gpu: number;            // sample value (%, 0..~100 — or whatever NVML returns)
  baseline: number;       // rolling baseline at moment of spike
  delta: number;          // gpu - baseline
  fps: number;            // rAF rate at the time
  perfMode: string;
  vizMode: string;
  surfaces: string[];     // mounted surfaces at moment of spike
  /** Long tasks observed in the 2 seconds prior. */
  recentLongTasks: { duration: number; attributedTo: string | null }[];
  /** Window-resize and ResizeObserver fires in the 2 seconds prior. */
  resizesPrior: number;
  roFiresPrior: number;
  /** Top per-viz draw counts in the 2 seconds prior. */
  topDrawers: { name: string; count: number }[];
}

interface DrawWindowEntry {
  ts: number;
  name: string;
}

interface ResizeWindowEntry {
  ts: number;
  source: 'window' | 'resize-observer';
}

interface State {
  enabled: boolean;
  surfaces: Map<string, number>;        // name → mount count (allows duplicates)
  drawWindow: DrawWindowEntry[];        // last 5s of draws (for rate calc + topDrawers)
  longTasks: LongTaskRecord[];          // last 50
  spikes: SpikeRecord[];                // last 20
  gpuSamples: { ts: number; value: number }[];  // last 30s
  fps: number;                          // most recent rAF fps
  perfMode: string;
  vizMode: string;
  resizeWindow: ResizeWindowEntry[];    // last 5s
  /** Most-recent draw name — heuristic for long-task attribution. */
  lastDrawName: string | null;
  /** When was the GPU baseline last computed? */
  baseline: number;
  spikeThreshold: number;               // %-points over baseline that triggers
  spikeCooldownMs: number;              // suppress double-fires
  lastSpikeAt: number;
  /** Cumulative counters since enable — the session log diffs these between
   *  ticks so each sample carries exact "since last sample" deltas without a
   *  second measurement path. Only touched while enabled. */
  totals: Totals;
  /** Keyed by an object the surface owns. */
  vizCosts: Map<object, VizCost>;
  /** Last rows of surfaces that went away since the last sample. */
  vizGone: VizCostSample[];
  /** The number each surface has in the log, by the same key, and the last one
   *  given out. A surface that goes and comes back has the one it had. */
  vizIds: WeakMap<object, number>;
  lastVizId: number;
}

interface Totals {
  longTaskCount: number;
  longTaskMs: number;
  resizeFires: number;
  roFires: number;
  draws: Map<string, number>;           // name → cumulative draw count
}

function freshTotals(): Totals {
  return { longTaskCount: 0, longTaskMs: 0, resizeFires: 0, roFires: 0, draws: new Map() };
}

const state: State = {
  enabled: false,
  surfaces: new Map(),
  drawWindow: [],
  longTasks: [],
  spikes: [],
  gpuSamples: [],
  fps: 60,
  perfMode: 'unknown',
  vizMode: 'unknown',
  resizeWindow: [],
  lastDrawName: null,
  baseline: 0,
  spikeThreshold: 15,    // 15 %-points above rolling baseline → spike
  spikeCooldownMs: 1000, // don't fire more than once per second
  lastSpikeAt: 0,
  totals: freshTotals(),
  vizCosts: new Map(),
  vizGone: [],
  vizIds: new WeakMap(),
  lastVizId: 0,
};

// ─── Subscribers (HUD live updates) ───────────────────────────────────────────

type Listener = () => void;
const listeners = new Set<Listener>();

function notify(): void {
  for (const l of listeners) {
    try { l(); } catch (e) { console.warn('perf debug listener threw', e); }
  }
}

export function subscribe(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

// ─── Long-task observer ──────────────────────────────────────────────────────

let longTaskObserver: PerformanceObserver | null = null;

function startLongTaskObserver(): void {
  if (longTaskObserver) return;
  if (typeof PerformanceObserver === 'undefined') return;
  // 'longtask' isn't supported in every webview, so guard.
  const supported = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] })
    .supportedEntryTypes;
  if (supported && !supported.includes('longtask')) return;
  try {
    longTaskObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      for (const e of entries) {
        const rec: LongTaskRecord = {
          ts: e.startTime,
          duration: e.duration,
          attributedTo: state.lastDrawName,
        };
        state.longTasks.push(rec);
        if (state.longTasks.length > 50) state.longTasks.shift();
        state.totals.longTaskCount++;
        state.totals.longTaskMs += e.duration;
      }
      if (entries.length) notify();
    });
    longTaskObserver.observe({ entryTypes: ['longtask'] });
  } catch (e) {
    console.warn('longtask observer not available', e);
    longTaskObserver = null;
  }
}

function stopLongTaskObserver(): void {
  if (longTaskObserver) {
    longTaskObserver.disconnect();
    longTaskObserver = null;
  }
}

// ─── ResizeObserver wrap (counts callback fires globally) ────────────────────

let originalResizeObserver: typeof ResizeObserver | null = null;

function wrapResizeObserver(): void {
  if (originalResizeObserver) return;
  if (typeof window === 'undefined' || typeof window.ResizeObserver === 'undefined') return;
  originalResizeObserver = window.ResizeObserver;
  const Wrapped = function (this: ResizeObserver, cb: ResizeObserverCallback): ResizeObserver {
    const wrappedCb: ResizeObserverCallback = (entries, observer) => {
      // Each entry counts as one fire; this matches "how many resize events
      // are landing per second across all observers."
      if (!state.enabled) { cb(entries, observer); return; }
      const ts = performance.now();
      for (let i = 0; i < entries.length; i++) {
        state.resizeWindow.push({ ts, source: 'resize-observer' });
      }
      state.totals.roFires += entries.length;
      pruneResizeWindow();
      cb(entries, observer);
    };
    return new originalResizeObserver!(wrappedCb);
  } as unknown as typeof ResizeObserver;
  // Preserve prototype chain so `instanceof ResizeObserver` still works.
  Wrapped.prototype = originalResizeObserver.prototype;
  window.ResizeObserver = Wrapped;
}

function unwrapResizeObserver(): void {
  if (originalResizeObserver && typeof window !== 'undefined') {
    window.ResizeObserver = originalResizeObserver;
    originalResizeObserver = null;
  }
}

// ─── Window resize listener ──────────────────────────────────────────────────

let windowResizeListener: (() => void) | null = null;

function startWindowResizeListener(): void {
  if (windowResizeListener) return;
  if (typeof window === 'undefined') return;
  windowResizeListener = () => {
    state.resizeWindow.push({ ts: performance.now(), source: 'window' });
    state.totals.resizeFires++;
    pruneResizeWindow();
  };
  window.addEventListener('resize', windowResizeListener);
}

function stopWindowResizeListener(): void {
  if (windowResizeListener && typeof window !== 'undefined') {
    window.removeEventListener('resize', windowResizeListener);
    windowResizeListener = null;
  }
}

function pruneResizeWindow(): void {
  const cutoff = performance.now() - 5000;
  while (state.resizeWindow.length && state.resizeWindow[0]!.ts < cutoff) {
    state.resizeWindow.shift();
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

export function enable(): void {
  if (state.enabled) return;
  state.enabled = true;
  resources = { cpu: null, ramMb: null, at: -Infinity };
  state.totals = freshTotals();
  startLongTaskObserver();
  wrapResizeObserver();
  startWindowResizeListener();
  startSessionSampler();
  notify();
}

export function disable(): void {
  if (!state.enabled) return;
  state.enabled = false;
  stopSessionSampler();
  stopLongTaskObserver();
  unwrapResizeObserver();
  stopWindowResizeListener();
  // Reset transient state so a re-enable starts fresh.
  state.surfaces.clear();
  state.drawWindow = [];
  state.longTasks = [];
  state.spikes = [];
  state.gpuSamples = [];
  state.resizeWindow = [];
  state.lastDrawName = null;
  state.baseline = 0;
  state.totals = freshTotals();
  state.vizCosts.clear();
  state.vizGone = [];
  state.vizIds = new WeakMap();
  state.lastVizId = 0;
  notify();
}

// ─── Session log (long-running sampler) ──────────────────────────────────────

let session: ReturnType<typeof startSessionLog> | null = null;
/** Totals as of the previous tick, so each sample is an exact delta. */
let lastTotals: Totals = freshTotals();
/** performance.now() of the previous tick — bounds the GPU-average window. */
let lastTickTs = 0;

function startSessionSampler(): void {
  if (session) return;
  if (typeof setInterval === 'undefined') return;
  lastTotals = freshTotals();
  lastTickTs = performance.now();
  session = startSessionLog({ collect: collectSessionSample });
}

function stopSessionSampler(): void {
  if (!session) return;
  session.stop(); // clears the interval AND releases the buffer
  session = null;
  lastTotals = freshTotals();
}

/** Build one session-log sample from the live counters. Exported so the
 *  behaviour is inspectable, but only the sampler should normally call it. */
export function collectSessionSample(): PerfSample {
  const now = performance.now();
  const t = state.totals;

  // GPU: average / max of sysmon samples that landed since the last tick.
  let gpuSum = 0, gpuMax = -Infinity, gpuN = 0;
  for (const s of state.gpuSamples) {
    if (s.ts <= lastTickTs) continue;
    gpuSum += s.value;
    if (s.value > gpuMax) gpuMax = s.value;
    gpuN++;
  }

  // Draw deltas per name.
  const drawDelta = new Map<string, number>();
  for (const [name, count] of t.draws) {
    const d = count - (lastTotals.draws.get(name) ?? 0);
    if (d > 0) drawDelta.set(name, d);
  }

  const vizRows = state.vizGone;
  state.vizGone = [];
  for (const c of state.vizCosts.values()) vizRows.push(takeRow(c, now));

  const freshResources = now - resources.at < 15000;
  const sample: PerfSample = {
    t: Date.now(),
    cpu: freshResources ? resources.cpu : null,
    ramMb: freshResources ? resources.ramMb : null,
    gpu: gpuN ? gpuSum / gpuN : null,
    gpuMax: gpuN ? gpuMax : null,
    fps: state.fps,
    perfMode: state.perfMode,
    vizMode: state.vizMode,
    surfaces: Array.from(state.surfaces.keys()),
    longTasks: t.longTaskCount - lastTotals.longTaskCount,
    longTaskMs: t.longTaskMs - lastTotals.longTaskMs,
    resizeFires: t.resizeFires - lastTotals.resizeFires,
    roFires: t.roFires - lastTotals.roFires,
    topDrawers: sortCounts(drawDelta, MAX_TOP_DRAWERS),
    memory: readUsedJSHeap(),
    ...keepVizRows(vizRows),
  };

  lastTotals = {
    longTaskCount: t.longTaskCount,
    longTaskMs: t.longTaskMs,
    resizeFires: t.resizeFires,
    roFires: t.roFires,
    draws: new Map(t.draws),
  };
  lastTickTs = now;
  return sample;
}

/** The running session log, or null while perfDebug is off. */
export function getSessionLog(): SessionLog | null {
  return session?.log ?? null;
}

/** Start over: no count from before is in the first sample after (a gap or wait
 *  still under way is measured in full when it ends). That sample comes a
 *  whole interval later. */
export function clearSessionLog(): void {
  if (!session) return;
  stopSessionSampler();
  state.totals = freshTotals();
  state.vizGone = [];
  const now = performance.now();
  for (const c of state.vizCosts.values()) restartRow(c, now);
  startSessionSampler();
  notify();
}

export function isEnabled(): boolean {
  return state.enabled;
}

/** Called from useAnimateGate every time shouldDraw() returns true. */
export function recordDraw(name: string): void {
  if (!state.enabled) return;
  const ts = performance.now();
  state.drawWindow.push({ ts, name });
  state.lastDrawName = name;
  state.totals.draws.set(name, (state.totals.draws.get(name) ?? 0) + 1);
  // Keep last 5 seconds.
  const cutoff = ts - 5000;
  while (state.drawWindow.length && state.drawWindow[0]!.ts < cutoff) {
    state.drawWindow.shift();
  }
}

function endVizCost(key: object, cost: VizCost): void {
  state.vizCosts.delete(key);
  state.vizGone.push(takeRow(cost, performance.now(), true));
}

function vizCostOf(key: object, name: string, now: number): VizCost {
  let cost = state.vizCosts.get(key);
  if (cost && cost.name !== name) {
    endVizCost(key, cost);
    cost = undefined;
  }
  if (!cost) {
    let id = state.vizIds.get(key);
    if (id === undefined) state.vizIds.set(key, id = ++state.lastVizId);
    state.vizCosts.set(key, cost = createVizCost(name, now, id));
  }
  return cost;
}

/** Called for every animation callback of a sandboxed visualizer's frame loop.
 *  `key` is an object of the surface's own; `name` is what the log calls it.
 *  `frameAt` is the frame's timestamp, on the clock of performance.now(); a tick
 *  whose value is not a number is only counted. */
export function recordVizTick(key: object, name: string, frameAt: unknown): void {
  if (!state.enabled) return;
  const now = performance.now();
  addTick(vizCostOf(key, name, now), now, typeof frameAt === 'number' && Number.isFinite(frameAt) ? frameAt : null);
}

/** Called for every frame sent to a sandboxed visualizer, with its number and
 *  the canvas pixels asked for (0 without a canvas). */
export function recordVizSent(key: object, name: string, seq: number, width: number, height: number): void {
  if (!state.enabled) return;
  const now = performance.now();
  addSent(vizCostOf(key, name, now), seq, now, width, height);
}

/** Called for every `drawn` answer of a sandboxed visualizer. `msg` is not
 *  trusted. */
export function recordVizCost(key: object, name: string, msg: unknown): void {
  if (!state.enabled) return;
  const now = performance.now();
  addDrawn(vizCostOf(key, name, now), msg, now);
}

/** The surface is gone, or no longer shows `name`. Its last row goes into the
 *  next sample. Does nothing if the surface is already recording under another
 *  name: React may run the cleanup of the old one after a tick of the new. */
export function dropVizCost(key: object, name: string): void {
  const cost = state.vizCosts.get(key);
  if (cost?.name === name) endVizCost(key, cost);
}

/** Called by useRegisterSurface when a surface mounts. Returns an unregister fn. */
function _registerSurface(name: string): () => void {
  const cur = state.surfaces.get(name) ?? 0;
  state.surfaces.set(name, cur + 1);
  notify();
  return () => {
    const c = state.surfaces.get(name) ?? 0;
    if (c <= 1) state.surfaces.delete(name);
    else state.surfaces.set(name, c - 1);
    notify();
  };
}

/** React hook that registers a "surface" (viz, overlay, etc.) for the
 *  duration of the component's mount. Cheap when perfDebug is off. */
export function useRegisterSurface(name: string): void {
  const enabled = useSyncExternalStore(subscribe, isEnabled, () => false);
  useEffect(() => {
    if (enabled) return _registerSurface(name);
  }, [name, enabled]);
}

export function recordGpuSample(value: number | null | undefined): void {
  if (!state.enabled) return;
  if (value == null || !isFinite(value)) return;
  const ts = performance.now();
  state.gpuSamples.push({ ts, value });
  // Keep last 30s.
  const cutoff = ts - 30_000;
  while (state.gpuSamples.length && state.gpuSamples[0]!.ts < cutoff) {
    state.gpuSamples.shift();
  }
  // Update rolling baseline (median of last 10s, excluding the most recent
  // 2 to avoid pulling baseline up DURING a spike).
  const baselineCutoffMin = ts - 12_000;
  const baselineCutoffMax = ts - 2_000;
  const baselinePool = state.gpuSamples
    .filter((s) => s.ts >= baselineCutoffMin && s.ts <= baselineCutoffMax)
    .map((s) => s.value)
    .sort((a, b) => a - b);
  if (baselinePool.length >= 3) {
    state.baseline = baselinePool[Math.floor(baselinePool.length / 2)] ?? value;
  } else {
    state.baseline = value;
  }
  // Spike detection.
  const delta = value - state.baseline;
  if (delta >= state.spikeThreshold && ts - state.lastSpikeAt >= state.spikeCooldownMs) {
    captureSpike(ts, value, state.baseline, delta);
    state.lastSpikeAt = ts;
  }
  notify();
}

export function recordFps(fps: number): void {
  if (!state.enabled) return;
  state.fps = fps;
}

export function recordContext(perfMode: string, vizMode: string): void {
  state.perfMode = perfMode;
  state.vizMode = vizMode;
}

function captureSpike(ts: number, gpu: number, baseline: number, delta: number): void {
  const since = ts - 2000;
  const longTasksPrior = state.longTasks
    .filter((lt) => lt.ts >= since)
    .map((lt) => ({ duration: lt.duration, attributedTo: lt.attributedTo }));
  const resizesPrior = state.resizeWindow.filter(
    (r) => r.ts >= since && r.source === 'window',
  ).length;
  const roFiresPrior = state.resizeWindow.filter(
    (r) => r.ts >= since && r.source === 'resize-observer',
  ).length;
  // Aggregate draws by name in the 2s window for top-drawers attribution.
  const drawCounts = new Map<string, number>();
  for (const d of state.drawWindow) {
    if (d.ts < since) continue;
    drawCounts.set(d.name, (drawCounts.get(d.name) ?? 0) + 1);
  }
  const topDrawers = Array.from(drawCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const spike: SpikeRecord = {
    ts,
    wallTime: formatWallTime(),
    gpu,
    baseline,
    delta,
    fps: state.fps,
    perfMode: state.perfMode,
    vizMode: state.vizMode,
    surfaces: Array.from(state.surfaces.keys()),
    recentLongTasks: longTasksPrior,
    resizesPrior,
    roFiresPrior,
    topDrawers,
  };
  state.spikes.push(spike);
  if (state.spikes.length > 20) state.spikes.shift();
}

function formatWallTime(): string {
  const d = new Date();
  const pad = (n: number, w = 2) => n.toString().padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function clearSpikes(): void {
  state.spikes = [];
  notify();
}

// ─── Snapshot for HUD ─────────────────────────────────────────────────────────

export interface PerfSnapshot {
  enabled: boolean;
  surfaces: string[];
  drawRatesByName: { name: string; perSec: number }[];
  /** The session log's newest sample, so the HUD and the log cannot disagree.
   *  Null before the first one and after Clear. */
  newest: PerfSample | null;
  longTaskCountLast5s: number;
  longTaskMaxLast5s: number;
  resizesLast5s: number;
  roFiresLast5s: number;
  fps: number;
  perfMode: string;
  vizMode: string;
  gpuLatest: number | null;
  gpuBaseline: number;
  gpuSparkline: number[];
  spikes: SpikeRecord[];
}

export function getSnapshot(): PerfSnapshot {
  const now = performance.now();
  const since = now - 5000;
  // Per-name draw rate over last 5s, normalised to per-second.
  const counts = new Map<string, number>();
  for (const d of state.drawWindow) {
    if (d.ts < since) continue;
    counts.set(d.name, (counts.get(d.name) ?? 0) + 1);
  }
  const drawRatesByName = Array.from(counts.entries())
    .map(([name, c]) => ({ name, perSec: c / 5 }))
    .sort((a, b) => b.perSec - a.perSec);

  const longLast5 = state.longTasks.filter((lt) => lt.ts >= since);
  const longTaskMax = longLast5.reduce((m, lt) => Math.max(m, lt.duration), 0);

  const resizes = state.resizeWindow.filter((r) => r.ts >= since);
  const resizesLast5s = resizes.filter((r) => r.source === 'window').length;
  const roFiresLast5s = resizes.filter((r) => r.source === 'resize-observer').length;

  // Sparkline: bucket the last 30s of GPU samples into 30 buckets of ~1s.
  const sparkSince = now - 30_000;
  const buckets = new Array<number>(30).fill(0);
  const bucketCounts = new Array<number>(30).fill(0);
  for (const s of state.gpuSamples) {
    if (s.ts < sparkSince) continue;
    const idx = Math.min(29, Math.floor((s.ts - sparkSince) / 1000));
    buckets[idx] = (buckets[idx] ?? 0) + s.value;
    bucketCounts[idx] = (bucketCounts[idx] ?? 0) + 1;
  }
  const gpuSparkline = buckets.map((sum, i) => {
    const c = bucketCounts[i] ?? 0;
    return c > 0 ? sum / c : 0;
  });
  const gpuLatest = state.gpuSamples.length
    && now - state.gpuSamples[state.gpuSamples.length - 1]!.ts < 15000
    ? state.gpuSamples[state.gpuSamples.length - 1]!.value
    : null;

  return {
    enabled: state.enabled,
    surfaces: Array.from(state.surfaces.keys()),
    drawRatesByName,
    newest: session?.log.last() ?? null,
    longTaskCountLast5s: longLast5.length,
    longTaskMaxLast5s: longTaskMax,
    resizesLast5s,
    roFiresLast5s,
    fps: state.fps,
    perfMode: state.perfMode,
    vizMode: state.vizMode,
    gpuLatest,
    gpuBaseline: state.baseline,
    gpuSparkline,
    spikes: state.spikes.slice(),
  };
}
