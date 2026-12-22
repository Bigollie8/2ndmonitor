// ─────────────────────────────────────────────────────────────────────────────
// Streamer mode (0.7.1 §2): pure display helpers. The tweak flag lives in
// App's TweakState; this module is the single definition of which tiles hide
// something and what "redacted location text" looks like, so every render
// site masks identically.
// ─────────────────────────────────────────────────────────────────────────────

import type { BuiltinTileType } from './layout';

/** What a tile would give away on a screen share. Location tiles are handed a
 *  masked place by App; the others hide their own text (useStreamerHides). */
export type Sensitivity = 'location' | 'messages' | 'titles' | 'personal';

/** Every built-in tile has to answer, so a new one cannot forget to. null:
 *  nothing is hidden. */
export const TILE_SENSITIVITY: Record<BuiltinTileType, Sensitivity | null> = {
  viz: null,
  spotify: null,
  musicPlayer: null,
  musicQueue: null,
  musicLyrics: null,
  discord: 'messages',
  claude: 'personal',
  mixer: null,
  notes: 'personal',
  sysmon: null,
  clock: 'location',
  streamDeck: null,
  weatherRadar: 'location',
  pomodoro: null,
  sun: 'location',
  aurora: 'location',
  airQuality: 'location',
  stocks: null,
  news: null,
  tides: 'location',
  streamChat: null,
  homeAssistant: null,
  scratchpad: 'personal',
  onThisDay: null,
  iss: 'location',
  pollen: 'location',
  solarFlare: null,
  lightning: 'location',
  aircraft: 'location',
  activeWindow: 'titles',
  docker: null,
  energy: null,
  dateTime: null,
  gold: null,
  lawsOfPower: null,
  pet: null,
};

/** True when this tile must not show the text it holds. */
export function hidesPrivateText(type: BuiltinTileType, streamer: boolean): boolean {
  const kind = TILE_SENSITIVITY[type];
  return streamer && kind !== null && kind !== 'location';
}

/** What every masked location string renders as. */
export const REDACTED_TEXT = '•••';

/** Mask a location-revealing display string while streamer mode is on.
 *  Presentation only — never feed the result back into persisted state. */
export function redactLocation(text: string, on: boolean): string {
  return on ? REDACTED_TEXT : text;
}
