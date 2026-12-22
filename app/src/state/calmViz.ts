// "Reduce flashing" for the visualizer: what the one switch does. It lowers the
// chance of flashing and cannot rule it out, so nothing in the app may call it
// a medical safeguard.
import type { VizMode } from '../types';
import type { VizStyleEntry } from './contentRegistry';

const CALM_FPS = 30;

/** The mode's frame cap (0 = none), at most 30. */
export const calmFps = (cap: number): number => (cap > 0 ? Math.min(cap, CALM_FPS) : CALM_FPS);
export const calmSensitivity = (sensitivity: number): number => sensitivity * 0.6;
/** Smoothing evens out the jumps between beats, which is most of the flashing. */
export const calmSmoothing = (smoothing: number): number => Math.max(smoothing, 0.6);

/** The style V goes to next. Skips flagged ones when asked, and stays put when
 *  there is nowhere to go. */
export function nextVizStyle(styles: readonly Pick<VizStyleEntry, 'id' | 'flashing'>[], current: VizMode, skipFlashing: boolean): VizMode {
  const at = styles.findIndex((s) => s.id === current);
  for (let step = 1; step <= styles.length; step++) {
    const s = styles[(at + step) % styles.length]!;
    if (!(skipFlashing && s.flashing)) return s.id;
  }
  return current;
}

// Read by the surfaces every frame, so a module flag like the frame cap.
let calm = false;
export function setVizCalm(on: boolean): void { calm = on; }
export function isVizCalm(): boolean { return calm; }
