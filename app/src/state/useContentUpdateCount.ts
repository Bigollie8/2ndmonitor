// ─────────────────────────────────────────────────────────────────────────────
// How many installed items have an update, for the sign on the top bar.
//
// Nothing used to look unless the Store or the Library was open, so an update
// was only ever found by someone already looking for it.
// ─────────────────────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react';
import { mergeCatalog, type IndexBundle, type InstalledPresetFolder } from './catalog';
import type { InstalledTileFolder } from '../tiles/tileRegistry';
import type { InstalledVizFolder } from './contentRegistry';
import { TILE_META } from './tileMeta';
import { BUILTIN_VIZ_STYLES } from '../components/viz-styles';
import { planUpdates } from './permissionDelta';
import { fetchLiveIndex } from './marketIndex';

const FIRST_CHECK_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** How often to look at the clock. A daily interval would never fire on a PC
 *  that sleeps, and a check skipped while hidden should not wait a full day. */
const TICK_MS = 15 * 60_000;

async function countAgainst(index: IndexBundle[], removed: string[]): Promise<number> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { getVersion } = await import('@tauri-apps/api/app');
  const [installedTiles, installedViz, installedPresets, appVersion] = await Promise.all([
    invoke<InstalledTileFolder[]>('tiles_list'),
    invoke<InstalledVizFolder[]>('visualizers_list'),
    invoke<InstalledPresetFolder[]>('presets_market_list'),
    getVersion(),
  ]);
  const items = mergeCatalog({
    tileMeta: TILE_META, vizStyles: BUILTIN_VIZ_STYLES,
    installedTiles, installedViz, installedPresets,
    index, removed, needsSetup: [], ratings: {},
  });
  const plan = planUpdates(items, new Map(index.map((b) => [`${b.kind}:${b.id}`, b])), appVersion);
  return plan.quiet.length + plan.needsOk.length;
}

/** One index fetch about a minute after launch, then once a day while the
 *  window is visible. `recountKey` changing (the Store or Library closing)
 *  recounts what is on disk against the index already in hand, so the sign
 *  goes away once the updates are in, without asking the server again. */
export function useContentUpdateCount(args: {
  enabled: boolean;
  removed: string[];
  recountKey: boolean;
}): number {
  const { enabled, removed, recountKey } = args;
  const [count, setCount] = useState(0);
  const indexRef = useRef<IndexBundle[] | null>(null);
  const removedRef = useRef(removed);
  removedRef.current = removed;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let last = 0;
    const check = async () => {
      if (cancelled || document.hidden || Date.now() - last < DAY_MS) return;
      last = Date.now();
      const live = await fetchLiveIndex();
      // Offline: try again on the next tick rather than tomorrow.
      if (!live.ok) { last = 0; return; }
      const index = live.bundles;
      indexRef.current = index;
      const n = await countAgainst(index, removedRef.current).catch(() => null);
      if (!cancelled && n !== null) setCount(n);
    };
    const first = setTimeout(() => void check(), FIRST_CHECK_MS);
    const timer = setInterval(() => void check(), TICK_MS);
    return () => { cancelled = true; clearTimeout(first); clearInterval(timer); };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !indexRef.current) return;
    let cancelled = false;
    void countAgainst(indexRef.current, removedRef.current)
      .then((n) => { if (!cancelled) setCount(n); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [enabled, recountKey]);

  return count;
}
