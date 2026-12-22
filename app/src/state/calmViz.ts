// "Reduce flashing" for the visualizer: what the one switch does. It lowers the
// chance of flashing and cannot rule it out, so nothing in the app may call it
// a medical safeguard.
import type { VizMode } from '../types';
import type { VizStyleEntry } from './contentRegistry';

const CALM_FPS = 30;
const CALM_GAIN = 0.6;

/** The mode's frame cap (0 = none), at most 30. */
export const calmFps = (cap: number): number => (cap > 0 ? Math.min(cap, CALM_FPS) : CALM_FPS);
export const calmSensitivity = (sensitivity: number): number => sensitivity * CALM_GAIN;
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

/** How much of a jump above the recent average is evened out: 0 none, 1 all. */
const CALM_EVEN = 0.7;
const CALM_AVERAGE_SEC = 1.5;

/** Softens the raw waveform, which sensitivity and smoothing never touch.
 *  Turning it down is not enough: MilkDrop divides by its own long average, so
 *  a quieter signal beats just as hard. Sudden rises are therefore evened out
 *  as well. One per surface; `apply` fills reused buffers and leaves its input
 *  alone. */
export function createCalmWave() {
  let average = 0;
  let gain = CALM_GAIN;
  const buffers: Uint8Array[] = [];
  return {
    /** Once per frame, before `apply`. Returns the gain for this frame. */
    step(mono: Uint8Array, dtSec: number): number {
      let sum = 0;
      for (const v of mono) sum += (v - 128) ** 2;
      const loudness = Math.max(1, Math.sqrt(sum / Math.max(1, mono.length)));
      if (average === 0) average = loudness;
      gain = CALM_GAIN * Math.min(1, (average / loudness) ** CALM_EVEN);
      average += (loudness - average) * (1 - Math.exp(-dtSec / CALM_AVERAGE_SEC));
      return gain;
    },
    /** `slot` names the channel, so each keeps its own buffer. */
    apply(wave: Uint8Array, slot: number): Uint8Array {
      let out = buffers[slot];
      if (out?.length !== wave.length) out = buffers[slot] = new Uint8Array(wave.length);
      for (let i = 0; i < wave.length; i++) out[i] = Math.round(128 + (wave[i]! - 128) * gain);
      return out;
    },
  };
}

// Read by the surfaces every frame, so a module flag like the frame cap.
let calm = false;
export function setVizCalm(on: boolean): void { calm = on; }
export function isVizCalm(): boolean { return calm; }

// The flashing notice is still unanswered, so nothing may start playing.
let held = false;
export function setVizHeld(on: boolean): void { held = on; }
export function isVizHeld(): boolean { return held; }
