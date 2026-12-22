// What people put INTO a tile: scratchpad text and the settings of installed
// (bundle) tiles. It used to live only in the webview's localStorage, so an
// export, a backup and a duplicated profile all silently lost it.
//
// It is saved in tweaks.json under `tileData`, keyed by the tile's instance
// id, but kept out of App's state: typing a note must not re-render the
// dashboard. useTweaks takes it out of every settings object that comes in and
// puts it back into every save (see its `sidecar` option).
import { useCallback, useSyncExternalStore } from 'react';
import { bundleIdOf, isBundleTile } from '../tiles/tileRegistry';

type Raw = Record<string, unknown>;
interface Placed { instanceId: string; type: string }
interface Entry {
  type: string;
  value: unknown;
  /** When its tile was first found missing from every profile (ms). */
  goneAt?: number;
}

/** A removed tile's data is kept this long, for an undo or a restored backup. */
export const KEEP_GONE_MS = 30 * 24 * 60 * 60_000;

const isObject = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEntry = (v: unknown): v is Entry => isObject(v) && typeof v.type === 'string' && v.value !== undefined && v.value !== null;

/** Every tile of every profile, saved checkpoints and phone lists included. */
function placedIn(profiles: unknown): Placed[] {
  if (!Array.isArray(profiles)) return [];
  return profiles.filter(isObject).flatMap((p) => {
    const checkpoints = isObject(p.layoutCheckpoints) ? p.layoutCheckpoints : {};
    return [p.landscape, p.portrait, p.phone, checkpoints.landscape, checkpoints.portrait]
      .flatMap((slot) => (isObject(slot) && Array.isArray(slot.tiles) ? slot.tiles : []))
      .filter((t): t is Raw & Placed => isObject(t) && typeof t.instanceId === 'string' && typeof t.type === 'string');
  });
}

/** What versions up to 0.9.23 kept in localStorage. Read once, never deleted,
 *  so going back to one of them loses nothing. */
function readLegacy({ type, instanceId }: Placed): unknown {
  try {
    if (type === 'scratchpad') return localStorage.getItem(`2mh.scratch.${instanceId}`) || null;
    if (!isBundleTile(type)) return null;
    const config: unknown = JSON.parse(localStorage.getItem(`tile.config.${bundleIdOf(type)}.${instanceId}`) ?? 'null');
    return isObject(config) ? config : null;
  } catch {
    return null;
  }
}

export function createTileData(legacy: (tile: Placed) => unknown = readLegacy) {
  const entries = new Map<string, Entry>();
  const views = new Set<() => void>();
  let requestSave: (() => void) | null = null;

  const adopt = (tiles: Placed[]) => {
    for (const tile of tiles) {
      if (entries.has(tile.instanceId)) continue;
      const value = legacy(tile);
      if (value !== null && value !== undefined) entries.set(tile.instanceId, { type: tile.type, value });
    }
  };
  const list = (keep: (id: string, entry: Entry) => boolean): { tileData?: Record<string, Entry> } => {
    const kept = [...entries].filter(([id, entry]) => keep(id, entry));
    return kept.length ? { tileData: Object.fromEntries(kept) } : {};
  };

  const store = {
    /** Take the data out of a settings object that is about to become App's
     *  state. Entries it brings win; anything it does not mention stays. */
    take(raw: Raw): Raw {
      const { tileData, ...rest } = raw;
      if (isObject(tileData)) {
        for (const [id, entry] of Object.entries(tileData)) if (isEntry(entry)) entries.set(id, { ...entry });
      }
      adopt(placedIn(rest.profiles));
      for (const fn of views) fn();
      return rest;
    },
    /** Bring back what one profile's tiles held in a backup. `data` is the
     *  backup's whole `tileData`; tiles of its other profiles are left alone. */
    takeProfile(profile: unknown, data: unknown): void {
      const placed = new Set(placedIn([profile]).map((t) => t.instanceId));
      const own = Object.entries(isObject(data) ? data : {}).filter(([id]) => placed.has(id));
      store.take({ profiles: [profile], tileData: Object.fromEntries(own) });
    },
    /** The part to add to a save. Starts and ends the grace period of data
     *  whose tile is gone. */
    saved(values: Raw, now = Date.now()): { tileData?: Record<string, Entry> } {
      const placed = new Set(placedIn(values.profiles).map((t) => t.instanceId));
      for (const [id, entry] of entries) {
        if (placed.has(id)) {
          if (entry.goneAt !== undefined) entries.set(id, { type: entry.type, value: entry.value });
        } else if (entry.goneAt === undefined) entries.set(id, { ...entry, goneAt: now });
        else if (now - entry.goneAt > KEEP_GONE_MS) entries.delete(id);
      }
      return list(() => true);
    },
    /** The part to add to an exported file. Without the settings of installed
     *  tiles: an add-on may ask for a key there, and exports promise none. */
    exported(values: Raw): { tileData?: Record<string, Entry> } {
      const placed = new Set(placedIn(values.profiles).map((t) => t.instanceId));
      return list((id, entry) => placed.has(id) && !isBundleTile(entry.type));
    },
    get: (id: string): unknown => entries.get(id)?.value,
    set(id: string, type: string, value: unknown): void {
      entries.set(id, { type, value });
      for (const fn of views) fn();
      requestSave?.();
    },
    /** Give a duplicated tile its own copy. */
    copy(fromId: string, toId: string): void {
      const entry = entries.get(fromId);
      if (entry) entries.set(toId, { type: entry.type, value: structuredClone(entry.value) });
    },
    subscribe(fn: () => void): () => void {
      views.add(fn);
      return () => { views.delete(fn); };
    },
    /** Who writes the settings file. */
    onSaveNeeded(fn: () => void): () => void {
      requestSave = fn;
      return () => { if (requestSave === fn) requestSave = null; };
    },
  };
  return store;
}

export type TileDataStore = ReturnType<typeof createTileData>;

export const tileData: TileDataStore = createTileData();

/** One tile's saved data, and how to change it. */
export function useTileData(instanceId: string, type: string): [unknown, (value: unknown) => void] {
  const value = useSyncExternalStore(tileData.subscribe, () => tileData.get(instanceId));
  const set = useCallback((next: unknown) => tileData.set(instanceId, type, next), [instanceId, type]);
  return [value, set];
}
