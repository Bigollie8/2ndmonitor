/** Interface scale: the webview zoom behind Settings → Appearance. Sizes here
 *  are CSS pixels at 100%, that is, before any zoom of ours. */
export interface Size { w: number; h: number }

export const UI_SCALE_MIN = 0.75;
export const UI_SCALE_MAX = 2;
/** Every screen may use at least this much, as before the limit was raised. */
const ALWAYS_ALLOWED = 1.5;
/** Room the dashboard keeps when zoomed past that. Below it the starter tiles
 *  hit their 200x140 minimum and land on top of each other. */
const MIN_LONG = 1280;
const MIN_SHORT = 720;

export function maxUiScale({ w, h }: Size): number {
  const fit = Math.min(Math.max(w, h) / MIN_LONG, Math.min(w, h) / MIN_SHORT);
  return Math.max(ALWAYS_ALLOWED, Math.min(UI_SCALE_MAX, fit));
}

/** The zoom to apply for a saved setting on this window. */
export function effectiveUiScale(setting: number, window: Size): number {
  return Math.max(UI_SCALE_MIN, Math.min(maxUiScale(window), setting || 1));
}

/** Starting point for a new user: 100% at 1080p, 115% at 1440p, 150% at 4K,
 *  in steps of 5. */
export function suggestedUiScale(window: Size): number {
  const short = Math.min(window.w, window.h);
  const raw = short <= 1440
    ? 1 + 0.15 * Math.max(0, short - 1080) / 360
    : 1.15 + 0.35 * (short - 1440) / 720;
  return Math.min(maxUiScale(window), Math.round(raw * 20) / 20);
}

/** The scales first-run setup offers, and the one selected. They follow the
 *  monitor: a fresh install opens in a 1920x1080 window whatever the screen
 *  is. `chosen` is null until the user has a scale; until then the suggestion
 *  is the selection, so it follows the window to another monitor. */
export function setupUiScale(chosen: number | null, screen: Size): { value: number; suggested: number; options: number[] } {
  const suggested = suggestedUiScale(screen);
  const value = chosen ?? suggested;
  const options = [...new Set([1, 1.15, 1.3, 1.5, 1.75, 2, suggested, value])]
    .filter((s) => s === value || s <= maxUiScale(screen)).sort((a, b) => a - b);
  return { value, suggested, options };
}

/** CSS scale for the Settings panel under a zoom of `factor`. It follows the
 *  zoom, but never below 100%, and while its slider is held (`heldFrom` is the
 *  zoom when the drag began) it keeps its size so the slider stays under the
 *  pointer. */
export function settingsCounterScale(factor: number, heldFrom: number | null): number {
  return Math.max(1, heldFrom ?? factor) / factor;
}

// The zoom in force, so a window size can be read back at 100%.
let applied = 1;
let heldFrom: number | null = null;

export function unzoomedWindow(): Size {
  return { w: window.innerWidth * applied, h: window.innerHeight * applied };
}

/** The monitor the window is on. Unlike the window, page zoom leaves it alone. */
export function monitorSize(): Size {
  return { w: window.screen.width, h: window.screen.height };
}

export function appliedUiScale(): number { return applied; }

function publishCounterScale(): void {
  document.documentElement.style.setProperty('--ui-counter-scale', String(settingsCounterScale(applied, heldFrom)));
}

/** Record a new zoom. The caller applies it to the webview in the same tick. */
export function noteUiScale(factor: number): void {
  applied = factor;
  publishCounterScale();
}

/** The scale slider was grabbed or let go. */
export function holdSettingsScale(held: boolean): void {
  heldFrom = held ? applied : null;
  publishCounterScale();
}
