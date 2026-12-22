// Pure assembly of the per-frame payload. Extracted from the React frame pump
// in viz-scripted.tsx so the contract is testable without a DOM or an iframe.
import type {
  FrameMessage, VizPlayback, VizSize, VizTheme, VizTrackInfo,
} from './manifest';
import { MSG_FRAME } from './manifest';
import type { Playback } from '../state/tauri';
import type { VizPerfHint } from '../state/vizBudget';

export interface FrameInput {
  spectrum: Float32Array;
  waveform: Uint8Array;
  /** Per-channel time domain (0.8.4). Equal for a mono source. Absent unless
   *  the bundle's manifest declared "stereo": true AND live stereo frames have
   *  arrived — bundles fall back to `f.waveformL || f.waveform`. */
  waveformL?: Uint8Array;
  waveformR?: Uint8Array;
  bands: { bass: number; mid: number; treble: number };
  onset: { kick: number; snare: number; hat: number };
  level: number;
  /** See FrameMessage.gain. */
  gain?: number;
  /** Milliseconds since the previous frame. */
  dtMs: number;
  size: VizSize;
  /** See FrameMessage.dpr. */
  dpr?: number;
  theme: VizTheme;
  track: VizTrackInfo | null;
  playback: VizPlayback | null;
  /** See FrameMessage.reducedMotion. */
  reducedMotion?: boolean;
  /** See FrameMessage.perf. Left out of the message while both are zero. */
  perf?: VizPerfHint;
}

/** The pixel limit never takes a canvas below a quarter of the tile's own size:
 *  past that there is no picture left to save. It can only matter when the
 *  limit is under a sixteenth of the tile's pixels. */
export const MIN_LIMITED_RATIO = 0.25;

/** The largest ratio up to `ratio` whose canvas has at most `maxPixels`. Both
 *  sides are rounded to whole pixels, each by up to a half, so this solves
 *  (w*r + 0.5) * (h*r + 0.5) = maxPixels instead of taking the plain square
 *  root, which could land a row over. */
function limitRatio(css: VizSize, ratio: number, maxPixels: number): number {
  const { width: w, height: h } = css;
  if (!(maxPixels > 0) || Math.round(w * ratio) * Math.round(h * ratio) <= maxPixels) return ratio;
  const b = (w + h) / 2;
  const fits = (Math.sqrt(b * b + 4 * w * h * Math.max(0, maxPixels - 0.25)) - b) / (2 * w * h);
  return Math.min(ratio, Math.max(MIN_LIMITED_RATIO, fits));
}

/** Turn the surface's CSS size and the performance mode's pixel ratio into what
 *  the frame is told.
 *
 *  A surface that opted in (`hidpi`) keeps `size` in CSS pixels and gets the
 *  ratio beside it. Everyone else has always read `size` as canvas pixels and
 *  draws fixed line widths and glows in them, so sending more pixels would thin
 *  their picture out: they stay at 1x at most. Below 1x the smaller canvas is
 *  simply stretched, which every canvas visualizer survives, so the setting can
 *  still make any of them cheaper. DOM surfaces have no canvas to scale.
 *
 *  `maxPixels` (0 = none) is the most pixels the canvas may have. The ratio is
 *  relative to Windows scaling, so on its own it lets a 4K screen at 100% have
 *  a 4K canvas; this limit does not care how the size came about. */
export function frameResolution(css: VizSize, ratio: number, opts: { hidpi: boolean; dom: boolean; maxPixels?: number }): { size: VizSize; dpr: number } {
  if (opts.dom || !(ratio > 0)) return { size: css, dpr: 1 };
  const maxPixels = opts.maxPixels ?? 0;
  if (opts.hidpi) return { size: css, dpr: limitRatio(css, ratio, maxPixels) };
  const r = limitRatio(css, Math.min(1, ratio), maxPixels);
  if (r >= 1) return { size: css, dpr: 1 };
  return { size: { width: Math.round(css.width * r), height: Math.round(css.height * r) }, dpr: 1 };
}

/** Seconds since the previous frame, capped at 250ms. A tab that was hidden or
 *  a GC pause would otherwise hand a physics-driven style a huge dt and blow
 *  its integration apart on the first frame back. */
export function clampDt(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(0.25, ms / 1000);
}

/** Project the host's sync-stamped playback into a plain {playing, position,
 *  duration} at `nowMs`. Type-only import, so this module stays node-testable. */
export function toVizPlayback(pb: Playback | null | undefined, nowMs: number): VizPlayback | null {
  if (!pb) return null;
  if (!pb.playing) {
    return { playing: false, position: pb.positionAtSync, duration: pb.duration };
  }
  const projected = pb.positionAtSync + (nowMs - pb.syncedAt) / 1000;
  return {
    playing: true,
    position: pb.duration > 0 ? Math.min(pb.duration, projected) : projected,
    duration: pb.duration,
  };
}

export function buildFrameMessage(input: FrameInput): FrameMessage {
  const msg: FrameMessage = {
    type: MSG_FRAME,
    spectrum: input.spectrum,
    waveform: input.waveform,
    waveformL: input.waveformL,
    waveformR: input.waveformR,
    bands: input.bands,
    onset: input.onset,
    level: input.level,
    gain: input.gain ?? 1,
    dt: clampDt(input.dtMs),
    size: input.size,
    dpr: input.dpr ?? 1,
    theme: input.theme,
    track: input.track,
    playback: input.playback ?? null,
    reducedMotion: input.reducedMotion === true,
  };
  const perf = input.perf;
  if (perf && (perf.budgetMs > 0 || perf.minLevel > 0)) msg.perf = perf;
  return msg;
}
