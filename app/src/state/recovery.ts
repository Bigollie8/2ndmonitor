// How this run started, and the way in and out of safe mode. The decision is
// made natively (src-tauri/src/recovery.rs) and fetched once, before React
// mounts anything (main.tsx), so a tile that crashes the app never mounts in
// safe mode. Nothing here is saved: safe mode lasts for one run.
import { isPhone } from '../phone/env';
import { isBundleTile } from '../tiles/tileRegistry';
import type { TileType } from './layout';
import { isTauri } from './tauri';
import { flushTweaks } from './useTweaks';

export interface Boot {
  safeMode: boolean;
  /** The app chose safe mode itself, after repeated crashes. */
  automatic: boolean;
  /** The previous run did not close properly. */
  unclean: boolean;
}

/** A page that never appears is worse than one that missed its safe mode. */
const BOOT_WAIT_MS = 3000;

let boot: Boot = { safeMode: false, automatic: false, unclean: false };

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** Never rejects. */
export async function loadBoot(): Promise<void> {
  if (!isTauri) {
    // Browser dev has no native side: `?boot=safe` and `?boot=unclean` show these states.
    const want = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('boot') : null;
    boot = { safeMode: want === 'safe', automatic: want === 'safe', unclean: want !== null };
    return;
  }
  if (isPhone) return;
  try {
    const found = await Promise.race([
      call<Boot>('recovery_status'),
      new Promise<null>((resolve) => { setTimeout(resolve, BOOT_WAIT_MS, null); }),
    ]);
    if (found) boot = found;
  } catch (err) {
    console.warn('recovery status unavailable:', err);
  }
}

export const bootInfo = (): Boot => boot;

/** Tiles fed by a worker that safe mode does not start (lib.rs). Shown as
 *  paused, because they would otherwise claim that nothing is playing. */
const WORKER_TILES: ReadonlySet<TileType> = new Set<TileType>([
  'viz', 'mixer', 'sysmon', 'spotify', 'musicPlayer', 'musicQueue', 'musicLyrics', 'discord',
]);

export function pausedInSafeMode(type: TileType): boolean {
  return WORKER_TILES.has(type) || isBundleTile(type);
}

/** Restart into safe mode, or out of it. */
export async function restartApp(safe: boolean): Promise<void> {
  await flushTweaks();
  await call('recovery_restart', { safe });
}

/** Say that the updater is about to end this process, so the next start does
 *  not take it for a crash. Never blocks an update. */
export async function announceUpdateInstall(active: boolean): Promise<void> {
  await call('recovery_installing_update', { active })
    .catch((err) => console.warn('could not announce the update:', err));
}
