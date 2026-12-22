// What the system monitor tile shows for its size and the current load. Pure,
// so it runs under node:test.

import { TEMP_HOT_COLOR, TEMP_WARN_COLOR } from './temps';

export type SysmonLayout = 'focus' | 'row' | 'grid' | 'panels';
export type SysmonMetric = 'cpu' | 'ram' | 'gpu' | 'net';

/** `w` and `h` are the tile body's, in CSS px. */
export function sysmonLayout(w: number, h: number): SysmonLayout {
  if (w <= 0 || h <= 0) return 'row';
  if (h < 150) return w < 330 ? 'focus' : 'row';
  if (w < 500) return 'grid';
  return h < 230 ? 'row' : 'panels';
}

/** Which metric a tile with room for one shows. CPU or GPU, whichever works
 *  harder; memory only when it is nearly full, since half-full is normal. */
export function busiestMetric(
  load: { cpu: number; ram: number; gpu: number }, shown: SysmonMetric,
): SysmonMetric {
  if (load.ram >= (shown === 'ram' ? 0.85 : 0.9)) return 'ram';
  const lead = 0.15; // how much busier the other must be to take over
  if (shown === 'gpu') return load.cpu > load.gpu + lead ? 'cpu' : 'gpu';
  return load.gpu > load.cpu + lead ? 'gpu' : 'cpu';
}

/** Warning color for a load of 0..1, or null while it is ordinary. Same
 *  colors as the temperatures. */
export function loadColor(fraction: number): string | null {
  if (fraction >= 0.95) return TEMP_HOT_COLOR;
  return fraction >= 0.85 ? TEMP_WARN_COLOR : null;
}

const STEPS = 5;
/** Smaller changes just swap: an idle PC moves a few points every second, and
 *  counting through those would keep the tile animating for good. */
const MIN_JUMP = 8;

/** The texts to show on the way from one reading to the next, ending on `to`.
 *  Empty when it should change at once. */
export function numberSteps(from: string, to: string): string[] {
  const parse = (s: string) => /^(\d+)%$/.exec(s)?.[1];
  const a = parse(from);
  const b = parse(to);
  if (a === undefined || b === undefined || Math.abs(+b - +a) < MIN_JUMP) return [];
  return Array.from({ length: STEPS }, (_, i) => {
    const t = 1 - (1 - (i + 1) / STEPS) ** 2;
    return `${Math.round(+a + (+b - +a) * t)}%`;
  });
}

/** Counts `el` from one reading to the next, or swaps it at once when the
 *  change is small or `animate` is off. Returns how to stop, which leaves the
 *  text alone: React has already written a newer reading by the time it runs. */
export function countTo(
  el: { textContent: string | null }, from: string, to: string, animate: boolean,
): (() => void) | undefined {
  const steps = animate ? numberSteps(from, to) : [];
  // Also when nothing is counted: a stopped count may have left its own text.
  el.textContent = steps[0] ?? to;
  if (steps.length < 2) return undefined;
  let i = 1;
  const id = setInterval(() => {
    el.textContent = steps[i]!;
    if (++i >= steps.length) clearInterval(id);
  }, 60);
  return () => clearInterval(id);
}
