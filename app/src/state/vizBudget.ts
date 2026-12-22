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

import type { PerfMode } from '../components/settings';

export interface VizPerfHint {
  /** GPU milliseconds one frame of the visualizer should stay under.
   *  0 means the visualizer's own budget applies. */
  budgetMs: number;
  /** The best quality step the visualizer's governor may use: 0 is full
   *  quality, 4 is the lowest. */
  minLevel: number;
}

export const NO_VIZ_PERF_HINT: VizPerfHint = Object.freeze({ budgetMs: 0, minLevel: 0 });

/** Both limits together. 0 pixels means no limit. */
export interface VizBudget extends VizPerfHint { maxPixels: number }

/** What each performance mode allows. PROVISIONAL: these are starting values,
 *  chosen before anything was measured. Tune them here and nowhere else; easing
 *  off for a game or the battery takes the `battery` row (EASE in powerMode.ts).
 *
 *  `custom` has no limit because the person set their own numbers.
 *
 *  No mode sends a GPU-time budget yet, on purpose (`budgetMs` is 0 everywhere).
 *  A budget makes a bundle's governor move between quality levels on its own,
 *  and that governor can keep going down and up when one level saves more than
 *  half the cost (scripts/viz-perf/governor-open-problem.test.mjs). Until that
 *  is measured on real hardware the modes use only limits that cannot move by
 *  themselves: pixels, and the best level allowed. The candidates were 6 ms for
 *  Balanced and 3 ms for Battery and easing: see
 *  docs/performance/2026-12-22-companion-baseline.md.
 *
 *  Two things this table does NOT do today:
 *  - `minLevel` reaches no bundle yet. Bundles only read the hint once the kit
 *    governor block that understands it is installed in them
 *    (scripts/viz-perf/govern-host-hint.mjs, built but not applied). Until then
 *    Battery and easing act through the pixel limit, the pixel ratio and the
 *    frame cap alone.
 *  - Sending no budget does not hold a bundle's governor still. Each one still
 *    moves on its own budget (5 to 9 ms), as it always has. */
export const VIZ_BUDGETS: Readonly<Record<PerfMode, Readonly<VizBudget>>> = {
  battery:  { maxPixels: 1920 * 1080, budgetMs: 0, minLevel: 2 },
  balanced: { maxPixels: 2560 * 1440, budgetMs: 0, minLevel: 0 },
  high:     { maxPixels: 3840 * 2160, budgetMs: 0, minLevel: 0 },
  uncapped: { maxPixels: 0,           budgetMs: 0, minLevel: 0 },
  custom:   { maxPixels: 0,           budgetMs: 0, minLevel: 0 },
};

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

export function getVizBudget(): VizBudget {
  return { maxPixels, ...hint };
}

export function setVizBudget(next: VizBudget) {
  setVizMaxPixels(next.maxPixels);
  setVizPerfHint(next);
}

/** Whether a tile opened large hides this visualizer, so drawing it is waste.
 *  The visualizer that is itself open large is the one being watched. So is one
 *  showing a style picked out in the command palette (`trying`): that has to
 *  move to be judged. */
export function hiddenByEnlarged(vizId: string, enlargedId: string | undefined, trying = false): boolean {
  return enlargedId !== undefined && enlargedId !== vizId && !trying;
}

/** Called when either limit changes. Returns the unsubscribe function. */
export function onVizBudgetChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
