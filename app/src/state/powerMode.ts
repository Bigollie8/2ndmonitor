// ─────────────────────────────────────────────────────────────────────────────
// What the dashboard does about a fullscreen game or running on battery.
//
// Rust reports facts (src-tauri/src/power.rs); this decides, from the person's
// settings, how far to step back. Stepping back only ever lowers the caps of the
// chosen performance mode, and never changes the saved mode. Pure module.
// ─────────────────────────────────────────────────────────────────────────────

import { VIZ_BUDGETS, type VizBudget } from './vizBudget';

/** Mirrors `PowerFacts` in src-tauri/src/power.rs. */
export interface PowerFacts {
  /** The app filling a monitor, by lowercased name without `.exe`. */
  game: { app: string; covers_hub: boolean } | null;
  battery: boolean;
  /** Locked, or the displays are off. */
  away: boolean;
}
export const NO_POWER_FACTS: PowerFacts = { game: null, battery: false, away: false };

/** While a game is fullscreen: carry on, lower the caps, or hold still. */
export type GameMode = 'off' | 'ease' | 'pause';

export interface PowerSettings {
  gameMode: GameMode;
  /** Comma-separated app names that are not games. */
  gameModeIgnore: string;
  savePower: boolean;
}

export type PowerLevel = 'full' | 'ease' | 'pause';
export interface PowerView {
  level: PowerLevel;
  /** What the status bar says. `resumed`: the person turned it off for this game. */
  chip: { kind: 'game' | 'resumed'; app: string } | { kind: 'battery' } | null;
}

/** The caps while easing off: the Battery preset's own values. */
export const EASE = { fps: 30, dpr: 1, audioHz: 15, ...VIZ_BUDGETS.battery };

/** Lower a cap to the easing one. 0 means no cap at all, on either side: an
 *  easing value of 0 leaves the cap as it is rather than lifting it. */
const easeCap = (cap: number, eased: number) => !(eased > 0) ? cap : cap > 0 ? Math.min(cap, eased) : eased;

export function easeFps(fps: number): number {
  return easeCap(fps, EASE.fps);
}

/** A higher `minLevel` is the stricter one: it is a quality step, 0 the best. */
export function easeVizBudget(budget: VizBudget): VizBudget {
  return {
    maxPixels: easeCap(budget.maxPixels, EASE.maxPixels),
    budgetMs: easeCap(budget.budgetMs, EASE.budgetMs),
    minLevel: Math.max(budget.minLevel, EASE.minLevel),
  };
}

/** Fullscreen in these is a video or a slideshow. */
const NOT_GAMES = new Set([
  'chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'zen', 'librewolf', 'chromium',
  'vlc', 'mpv', 'mpc-hc', 'mpc-hc64', 'mpc-be64', 'potplayermini64', 'wmplayer', 'video.ui',
  'microsoft.media.player', 'netflix', 'plex', 'plexamp', 'jellyfinmediaplayer', 'kodi', 'stremio',
  'powerpnt', 'obs64', 'mstsc', 'vmconnect',
]);

const appName = (name: string) => name.trim().toLowerCase().replace(/\.exe$/, '');

export function parseIgnoredApps(raw: unknown): string[] {
  return typeof raw === 'string' ? raw.split(/[,;\n]/).map(appName).filter(Boolean) : [];
}

/** "Off for this game" lasts until no app is fullscreen any more, so the next
 *  time the same game starts it counts again. */
export function keepResumed(resumedApp: string | null, facts: PowerFacts): string | null {
  return facts.game ? resumedApp : null;
}

export function resolvePower(facts: PowerFacts, settings: PowerSettings, resumedApp: string | null): PowerView {
  const battery: PowerView = facts.battery && settings.savePower !== false
    ? { level: 'ease', chip: { kind: 'battery' } }
    : { level: 'full', chip: null };
  const game = facts.game;
  if (!game || settings.gameMode === 'off' || parseIgnoredApps(settings.gameModeIgnore).includes(game.app)) return battery;
  // Nobody sees a dashboard that is covered, whatever covers it.
  if (NOT_GAMES.has(game.app) && !game.covers_hub) return battery;
  if (game.app === resumedApp) return { level: battery.level, chip: { kind: 'resumed', app: game.app } };
  return {
    level: game.covers_hub || settings.gameMode === 'pause' ? 'pause' : 'ease',
    chip: { kind: 'game', app: game.app },
  };
}
