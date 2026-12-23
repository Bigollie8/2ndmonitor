import { localDay } from './clock';
import { isTauri } from './tauri';

export interface ForegroundInfo {
  /** Executable name on Windows ("Code.exe"), display name on macOS ("Code"). */
  process_name: string;
  /** macOS only, e.g. "com.microsoft.VSCode"; empty or absent elsewhere. */
  bundle_id?: string;
  window_title: string;
  pid: number;
  /** Seconds since the last keyboard or mouse input; 0 when unknown. */
  idle_secs?: number;
}

export async function fetchForeground(): Promise<ForegroundInfo | null> {
  if (!isTauri) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<ForegroundInfo>('foreground_get');
  } catch (err) {
    console.warn('foreground_get failed', err);
    return null;
  }
}

const STORAGE_KEY = '2mh.foreground.usage';

export interface DailyUsage {
  /** Local YYYY-MM-DD the totals belong to. */
  date: string;
  /** process_name → seconds. */
  perApp: Record<string, number>;
}

export function loadUsage(): DailyUsage {
  const today = localDay(Date.now());
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { date: today, perApp: {} };
    const parsed = JSON.parse(raw) as DailyUsage;
    if (parsed.date !== today) return { date: today, perApp: {} };
    if (!parsed.perApp || typeof parsed.perApp !== 'object') return { date: today, perApp: {} };
    return parsed;
  } catch {
    return { date: today, perApp: {} };
  }
}

export function saveUsage(usage: DailyUsage): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(usage)); } catch { /* ignore */ }
}

/** Longer than this between ticks means the PC slept or the window was hidden,
 *  so nobody knows what was in front. */
const MAX_TICK_SECS = 30;
/** No input for this long counts as away from the PC. */
export const AWAY_SECS = 5 * 60;

/** Credit the time since the last tick to `app`. The date travels with the
 *  totals, so the first tick of a new day starts from zero and yesterday's
 *  numbers can never be saved as today's. */
export function accumulateUsage(
  usage: DailyUsage,
  tick: { nowMs: number; elapsedSecs: number; app: string; idleSecs: number },
): DailyUsage {
  const today = localDay(tick.nowMs);
  const base = usage.date === today ? usage : { date: today, perApp: {} };
  const { app, elapsedSecs } = tick;
  if (!app || elapsedSecs <= 0 || elapsedSecs >= MAX_TICK_SECS || tick.idleSecs >= AWAY_SECS) return base;
  return { ...base, perApp: { ...base.perApp, [app]: (base.perApp[app] ?? 0) + elapsedSecs } };
}

/** Best-guess display name from an executable name. Strips `.exe`, capitalizes.
 *  On macOS `process_name` already is the display name. */
export function appDisplayName(processName: string): string {
  if (!processName) return 'unknown';
  const stripped = processName.replace(/\.exe$/i, '');
  // Heuristic: lowercase known web browsers / IDEs, otherwise pretty-case.
  const lower = stripped.toLowerCase();
  const KNOWN: Record<string, string> = {
    chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox',
    code: 'VS Code', windowsterminal: 'Terminal', wt: 'Terminal',
    devenv: 'Visual Studio', rider64: 'Rider', idea64: 'IntelliJ',
    pycharm64: 'PyCharm', webstorm64: 'WebStorm',
    discord: 'Discord', slack: 'Slack', teams: 'Teams',
    notion: 'Notion', obsidian: 'Obsidian', spotify: 'Spotify',
    explorer: 'Explorer', steam: 'Steam',
  };
  return KNOWN[lower] ?? (stripped.charAt(0).toUpperCase() + stripped.slice(1));
}
