// Pure assembly of the per-frame payload. Extracted from the React frame pump
// in viz-scripted.tsx so the contract is testable without a DOM or an iframe.
import type {
  FrameMessage, VizPlayback, VizSize, VizTheme, VizTrackInfo,
} from './manifest';
import { MSG_FRAME } from './manifest';
import type { Playback } from '../state/tauri';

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
}

/** Turn the surface's CSS size and the performance mode's pixel ratio into what
 *  the frame is told.
 *
 *  A surface that opted in (`hidpi`) keeps `size` in CSS pixels and gets the
 *  ratio beside it. Everyone else has always read `size` as canvas pixels and
 *  draws fixed line widths and glows in them, so sending more pixels would thin
 *  their picture out: they stay at 1x at most. Below 1x the smaller canvas is
 *  simply stretched, which every canvas visualizer survives, so the setting can
 *  still make any of them cheaper. DOM surfaces have no canvas to scale. */
export function frameResolution(css: VizSize, ratio: number, opts: { hidpi: boolean; dom: boolean }): { size: VizSize; dpr: number } {
  if (opts.dom || !(ratio > 0)) return { size: css, dpr: 1 };
  if (opts.hidpi) return { size: css, dpr: ratio };
  if (ratio >= 1) return { size: css, dpr: 1 };
  return { size: { width: Math.round(css.width * ratio), height: Math.round(css.height * ratio) }, dpr: 1 };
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
  return {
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
}
