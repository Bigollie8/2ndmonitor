// The visualizer's colours glide to a new song's instead of snapping. Done
// here, per frame, rather than through App state: that would re-render the
// whole dashboard for the length of the fade.
import { hexToOklab, oklabToHex } from '../state/artPalette';
import type { VizTheme } from './manifest';

export const FADE_MS = 1200;

function mix(from: string, to: string, t: number): string {
  const a = hexToOklab(from);
  const b = hexToOklab(to);
  if (!a || !b) return to;
  return oklabToHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
}

const same = (a: VizTheme, b: VizTheme) => a.accent === b.accent && a.accent2 === b.accent2
  && a.palette?.join() === b.palette?.join();

export function createThemeFade(initial: VizTheme) {
  let from = initial;
  let target = initial;
  let start = -Infinity;
  const active = (now: number) => now - start < FADE_MS;
  const at = (now: number): VizTheme => {
    if (!active(now)) return target;
    const x = Math.max(0, now - start) / FADE_MS;
    if (x === 0) return from;
    const t = 1 - (1 - x) ** 3;
    return {
      accent: mix(from.accent, target.accent, t),
      accent2: mix(from.accent2, target.accent2, t),
      palette: target.palette?.map((c, i) => mix(from.palette?.[i] ?? c, c, t)),
    };
  };
  return {
    at,
    active,
    to(next: VizTheme, now: number): void {
      if (same(next, target)) return;
      from = at(now);
      target = next;
      start = now;
    },
  };
}
