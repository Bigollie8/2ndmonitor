/** Where the window lives: which display it fills, and the windowed rect to go
 *  back to. The decisions only; windowPlacement.ts moves the window.
 *
 *  Kept per machine in localStorage rather than with the settings: it names
 *  this PC's monitors, so it must not travel in an export or a backup. */

import type { Rect } from './f11';

/** Mirrors `Display` in src-tauri/src/displays.rs. Every rect here and in
 *  windowPlacement.ts is in physical pixels on Windows and points on macOS. */
export interface Display extends Rect {
  id: string;
  scale: number;
  primary: boolean;
}

/** OUTER position and CLIENT size: the pair setPosition and setSize take back
 *  (see the notes in f11.ts). Mixing them grows the window by its invisible
 *  frame on every round trip. */
export interface Windowed extends Rect { max: boolean }

export interface Placement {
  /** Fill `display`. Stays true while that display is unplugged. */
  fill: boolean;
  display: string | null;
  windowed: Windowed | null;
}

export const DEFAULT_PLACEMENT: Placement = { fill: false, display: null, windowed: null };

export function parsePlacement(raw: unknown): Placement {
  const v = raw as Partial<Placement> | null;
  const w = v?.windowed as Partial<Windowed> | null | undefined;
  const sound = w && [w.x, w.y, w.w, w.h].every((n) => Number.isFinite(n)) && w.w! > 0 && w.h! > 0;
  const display = typeof v?.display === 'string' && v.display ? v.display : null;
  return {
    fill: v?.fill === true && display !== null,
    display,
    windowed: sound ? { x: w.x!, y: w.y!, w: w.w!, h: w.h!, max: w.max === true } : null,
  };
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** The display showing most of `rect`, or null when none shows any of it. */
export function displayUnder(rect: Rect, displays: Display[]): Display | null {
  let best: Display | null = null;
  let most = 0;
  for (const d of displays) {
    const area = overlap(rect.x, rect.x + rect.w, d.x, d.x + d.w) * overlap(rect.y, rect.y + rect.h, d.y, d.y + d.h);
    if (area > most) { most = area; best = d; }
  }
  return best;
}

/** Enough of the top edge to grab hold of. */
const GRAB_W = 120;
const GRAB_H = 24;

/** Whether a window at `rect` could be dragged back by its top bar. */
export function reachable(rect: Rect, displays: Display[]): boolean {
  return displays.some((d) =>
    overlap(rect.x, rect.x + rect.w, d.x, d.x + d.w) >= Math.min(GRAB_W, rect.w)
    && overlap(rect.y, rect.y + GRAB_H, d.y, d.y + d.h) >= GRAB_H / 2);
}

/** Centred on `d`, no larger than most of it. */
export function centredOn(d: Display, size: { w: number; h: number } | null): Rect {
  const w = Math.min(size?.w ?? Infinity, Math.round(d.w * 0.9));
  const h = Math.min(size?.h ?? Infinity, Math.round(d.h * 0.9));
  return { x: d.x + Math.round((d.w - w) / 2), y: d.y + Math.round((d.h - h) / 2), w, h };
}

/** Where to put the window when it stops filling a display: where it was, if
 *  that is still somewhere, otherwise centred on `current` or the main display. */
export function windowedRect(windowed: Windowed | null, displays: Display[], current: string | null): Windowed | null {
  if (windowed && reachable(windowed, displays)) return windowed;
  const d = displays.find((x) => x.id === current) ?? displays.find((x) => x.primary) ?? displays[0];
  return d ? { ...centredOn(d, windowed), max: windowed?.max ?? false } : windowed;
}

export type DisplayChange =
  | { do: 'nothing' }
  /** The home display is there and the window does not cover it. */
  | { do: 'fill'; on: Display }
  /** The home display is gone: stop covering whatever is there instead. */
  | { do: 'step-aside' };

/** What to do once the set of monitors has settled. `filling` is whether the
 *  window is currently in its fullscreen form, `client` where it really is. */
export function onDisplaysChanged(p: Placement, filling: boolean, client: Rect, displays: Display[]): DisplayChange {
  if (!p.fill || displays.length === 0) return { do: 'nothing' };
  const home = displays.find((d) => d.id === p.display);
  if (!home) return filling ? { do: 'step-aside' } : { do: 'nothing' };
  const covers = client.x === home.x && client.y === home.y && client.w === home.w && client.h === home.h;
  return filling && covers ? { do: 'nothing' } : { do: 'fill', on: home };
}
