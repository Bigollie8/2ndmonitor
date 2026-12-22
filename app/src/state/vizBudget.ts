/** What one visualizer frame may cost. The performance mode sets these, and
 *  easing off for a game or the battery lowers them. The sandbox surface reads
 *  them when it sizes a canvas and builds a frame.
 *
 *  Kept apart from components/viz.tsx so node tests can import it without React.
 *
 *  Two limits, because they bound different things:
 *  - `maxPixels` is enforced by the host: no visualizer canvas is given more
 *    pixels than this, whatever the monitor and the display scaling are.
 *  - the hint is advice to the visualizer itself. A bundle built on the viz kit
 *    reads it as `viz.perf` and lets it tighten its own quality governor. A
 *    bundle that ignores it still works. */

export interface VizPerfHint {
  /** GPU milliseconds one frame of the visualizer should stay under.
   *  0 means the visualizer's own budget applies. */
  budgetMs: number;
  /** The best quality step the visualizer's governor may use: 0 is full
   *  quality, 4 is the lowest. */
  minLevel: number;
}

export const NO_VIZ_PERF_HINT: VizPerfHint = Object.freeze({ budgetMs: 0, minLevel: 0 });

let maxPixels = 0;
let hint: VizPerfHint = NO_VIZ_PERF_HINT;
const listeners = new Set<() => void>();

function changed() {
  for (const cb of [...listeners]) cb();
}

/** Canvas pixels one visualizer may have. 0 means no limit. */
export function getVizMaxPixels(): number {
  return maxPixels;
}

export function setVizMaxPixels(pixels: number) {
  const next = Number.isFinite(pixels) && pixels > 0 ? Math.round(pixels) : 0;
  if (next === maxPixels) return;
  maxPixels = next;
  changed();
}

export function getVizPerfHint(): VizPerfHint {
  return hint;
}

export function setVizPerfHint(next: VizPerfHint | null) {
  const budgetMs = next && Number.isFinite(next.budgetMs) && next.budgetMs > 0 ? next.budgetMs : 0;
  const minLevel = next && Number.isFinite(next.minLevel) ? Math.max(0, Math.min(4, Math.round(next.minLevel))) : 0;
  if (budgetMs === hint.budgetMs && minLevel === hint.minLevel) return;
  hint = budgetMs === 0 && minLevel === 0 ? NO_VIZ_PERF_HINT : Object.freeze({ budgetMs, minLevel });
  changed();
}

/** Called when either limit changes. Returns the unsubscribe function. */
export function onVizBudgetChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
