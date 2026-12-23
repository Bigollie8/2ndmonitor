import type { Playback } from './tauri';

/** Where the song is at `now`, projected from the last media-session sync. */
export function playbackPosition(playback: Playback | null | undefined, now: number): number {
  if (!playback) return 0;
  if (!playback.playing) return playback.positionAtSync;
  const projected = playback.positionAtSync + (now - playback.syncedAt) / 1000;
  return playback.duration > 0 ? Math.min(playback.duration, projected) : projected;
}

/** 0..1 along the bar, or 0 when the source reports no duration. */
export function playbackFraction(playback: Playback | null | undefined, now: number): number {
  if (!playback || !(playback.duration > 0)) return 0;
  return Math.max(0, Math.min(1, playbackPosition(playback, now) / playback.duration));
}

/** How often to move the bar. A few pixels a second at most needs no animation
 *  between steps; short clips move faster, so they step more often. */
export function progressStepMs(duration: number): number {
  return duration > 0 && duration < 90 ? 250 : 500;
}

/** A jump worth easing: a seek or a new song, not the ordinary step or a small
 *  clock correction. Fractions are of `duration` seconds. */
export function isSeek(from: number, to: number, duration: number): boolean {
  return Math.abs(to - from) * duration > 2;
}

/** Where a seek to `seconds` may land. */
export function seekPosition(seconds: number, duration: number): number {
  return Math.max(0, Math.min(duration - 1, seconds));
}
