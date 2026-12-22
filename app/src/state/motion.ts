// The app's motion tokens, and the one place that knows whether to use them.
//
// Three rules for anything that moves:
//   1. Animate `transform`/`translate`/`scale` and `opacity` only. Size and
//      position properties lay the page out (and resize canvases) every frame.
//   2. Exits are faster than entrances.
//   3. Nothing loops while nobody can see it.
//
// CSS reads the same values as `--dur-*` / `--ease-*` (styles.css; a test keeps
// the two in step). Scripts use `animate()`, which applies the surface theme's
// pace and the reduced-motion setting. No animation library: WAAPI is enough.
import { useSyncExternalStore } from 'react';

/** Milliseconds, before the surface theme's pace is applied. `track` is a song
 *  change: cover, colours. */
export const DUR = { press: 90, fast: 140, base: 220, slow: 360, track: 500, ambient: 1200 } as const;

export const EASE = {
  out: 'cubic-bezier(.2,0,0,1)',
  in: 'cubic-bezier(.4,0,1,1)',
  standard: 'cubic-bezier(.4,0,.2,1)',
} as const;

/** What a movement becomes when motion is reduced. */
export const REDUCED_FADE_MS = 100;

/** 'system' follows the OS "show animations" switch. */
export type MotionSetting = 'system' | 'full' | 'reduced';

/** Anything unknown (a hand-edited or newer save) follows the system. */
export function resolveMotionSetting(v: unknown): MotionSetting {
  return v === 'full' || v === 'reduced' ? v : 'system';
}

export function isReduced(setting: MotionSetting, osReduced: boolean): boolean {
  return setting === 'reduced' || (setting === 'system' && osReduced);
}

const OPACITY_ONLY = new Set(['opacity', 'offset', 'easing', 'composite']);

/** The reduced form of an animation: its fade, shortened, or null when it has
 *  none and so should simply not play. */
export function reduceKeyframes(frames: Keyframe[]): Keyframe[] | null {
  if (!frames.some((f) => f.opacity !== undefined)) return null;
  return frames.map((f) => Object.fromEntries(Object.entries(f).filter(([k]) => OPACITY_ONLY.has(k))));
}

let setting: MotionSetting = 'system';
let paceScale = 1;
let query: MediaQueryList | null | undefined;
const listeners = new Set<() => void>();

function mediaQuery(): MediaQueryList | null {
  if (query === undefined) {
    query = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    query?.addEventListener('change', publish);
  }
  return query;
}

export function prefersReducedMotion(): boolean {
  return isReduced(setting, mediaQuery()?.matches === true);
}

function publish() {
  document.documentElement.dataset.motion = prefersReducedMotion() ? 'reduced' : 'full';
  for (const l of listeners) l();
}

/** Stamps the resolved setting on <html data-motion>, which styles.css reads. */
export function applyMotionSetting(next: MotionSetting): void {
  setting = next;
  publish();
}

/** The surface theme's pace: below 1 is brisker. Called by applySurfaceTheme. */
export function setMotionPace(scale: number): void {
  paceScale = scale;
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    prefersReducedMotion,
    () => false,
  );
}

/** How long `animate` really takes for a duration of `ms`. */
export function playedMs(ms: number): number {
  return prefersReducedMotion() ? Math.min(ms, REDUCED_FADE_MS) : ms * paceScale;
}

/** When to unmount something whose exit animation lasts `ms`: just after it. */
export const exitMs = (ms: number): number => playedMs(ms) + 10;

/** `element.animate` with the app's rules applied. Null when nothing plays. */
export function animate(
  el: Element | null | undefined,
  frames: Keyframe[],
  options: Omit<KeyframeAnimationOptions, 'duration'> & { duration: number },
): Animation | null {
  if (!el || typeof el.animate !== 'function') return null;
  const duration = playedMs(options.duration);
  if (!prefersReducedMotion()) return el.animate(frames, { ...options, duration });
  const fade = reduceKeyframes(frames);
  return fade && el.animate(fade, { ...options, delay: 0, duration });
}
