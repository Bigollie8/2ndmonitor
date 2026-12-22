// ─────────────────────────────────────────────────────────────────────────────
// The merged catalog, once, for every surface that needs it.
//
// Deferred finding #120 left ContentLibrary.tsx unsplit until previews gave a
// second real reason for a data layer to exist. Market v2's Store and Library
// are two views over the same merged catalog, so that condition is now met:
// this hook owns the loading, and both views consume it.
//
// Effectful by nature — Tauri IPC and React state — which is exactly why
// every DECISION was extracted into the pure modules beside this file first
// (catalogSort, catalogFilter, catalogShelves, catalogVersions, appCompat,
// browseState). What is left here is glue.
// ─────────────────────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  mergeCatalog, catalogKey, secretSetupCandidates,
  type CatalogItem, type IndexBundle, type RatingAgg,
  type InstalledPresetFolder,
} from './catalog';
import { TILE_META } from './tileMeta';
import { BUILTIN_VIZ_STYLES } from '../components/viz-styles';
import type { InstalledTileFolder } from '../tiles/tileRegistry';
import type { InstalledVizFolder } from './contentRegistry';
import { useMarketplaceAuth } from './marketplaceAuth';
import { cfgUrl } from './marketplaceConfig';
import { getSecret, bundleSecretKey } from './secrets';
import { retryFailedPreviews } from '../components/previewCache';
import { fetchLiveIndex, readVerifiedCache, indexHasNews, type IndexFailure } from './marketIndex';
import { buildVersionHistory, dateMapOf, type BundleHistory } from './catalogVersions';
import type { DateMap } from './catalogSort';
import { parseCollections, type Collection } from './catalogShelves';

export interface CatalogData {
  items: CatalogItem[];
  index: IndexBundle[];
  indexByKey: Map<string, IndexBundle>;
  history: Map<string, BundleHistory>;
  dates: DateMap;
  collections: Collection[];
  /** Where the index on screen came from. `loading` only while there is
   *  nothing at all to show yet: no cached copy, and no answer. */
  status: 'loading' | 'cached' | 'live' | 'offline';
  /** A newer index is waiting because `holdLive` is set and one was already on
   *  screen. True only when it has something new to show, not for moved
   *  install counts. */
  hasNews: boolean;
  /** Puts the waiting index on screen. Does nothing when none is waiting. */
  applyPending: () => void;
  /** The index could not be loaded at all — not even from cache. */
  indexUnreachable: boolean;
  /** The index came from the local cache because the live fetch failed. NOT
   *  an error state: `mergeCatalog` renders a complete catalog from tables
   *  plus installed folders regardless, and the 2026-07-30 cold-boot incident
   *  was exactly a timed-out fetch showing a red banner over content that was
   *  fine. */
  usingCache: boolean;
  /** Why, when either of the two above is set. See `describeFailure`. */
  indexFailure: IndexFailure;
  retrying: boolean;
  /** The running app version, for `isCompatible`. `'0.0.0'` until Tauri
   *  answers — `isCompatible` fails open, so an unknown version never blocks
   *  an install. */
  appVersion: string;
  signedIn: boolean;
  ratings: Record<string, RatingAgg>;
  setRatings: React.Dispatch<React.SetStateAction<Record<string, RatingAgg>>>;
  refreshInstalled: () => Promise<void>;
  retryIndex: () => Promise<void>;
}

export function useCatalogData(args: {
  catalogRemoved: string[];
  /** Do not swap a cached index for the live one under the user's pointer;
   *  keep it until `applyPending`. For the store, whose shelves reorder. */
  holdLive?: boolean;
}): CatalogData {
  const { catalogRemoved, holdLive = false } = args;

  const [installedTiles, setInstalledTiles] = useState<InstalledTileFolder[]>([]);
  const [installedViz, setInstalledViz] = useState<InstalledVizFolder[]>([]);
  const [installedPresets, setInstalledPresets] = useState<InstalledPresetFolder[]>([]);
  const [index, setIndex] = useState<IndexBundle[]>([]);
  const [status, setStatus] = useState<CatalogData['status']>('loading');
  const [pending, setPending] = useState<{ bundles: IndexBundle[]; news: boolean } | null>(null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const showLive = useCallback((bundles: IndexBundle[]) => {
    setIndex(bundles);
    setStatus('live');
    setPending(null);
    setIndexUnreachable(false);
    setUsingCache(false);
  }, []);
  const applyPending = useCallback(() => {
    if (pendingRef.current) showLive(pendingRef.current.bundles);
  }, [showLive]);
  const [collections, setCollections] = useState<Collection[]>([]);
  // Bundle id -> aggregate rating, from GET /ratings. Starts empty and STAYS
  // empty on a failed fetch — see fetchRatings below and MergeCatalogArgs.
  // ratings' doc comment: this is deliberately the same silent-failure
  // contract as a missing preview image, not a retryable error state like
  // `indexUnreachable`.
  const [ratings, setRatings] = useState<Record<string, RatingAgg>>({});
  // Sign-in status — StarRating's click-to-rate is gated on it. Settings owns
  // the sign-in FORM; this only ever reads status (its signIn/signOut are
  // unused here) — the hook has no shared state to desync, each mount just
  // re-asks `marketplace_session_status` on its own.
  const { state: authState } = useMarketplaceAuth();
  const signedIn = authState.status === 'signed-in';
  // Set when the index could not be loaded at all. Never a red error —
  // mergeCatalog already renders a complete catalog from tables plus
  // installed folders when `index` is `[]` (see state/catalog.ts), so this is
  // informational, not a failure of the catalog itself. Fixes the real
  // 2026-07-30 cold-boot incident: a timed-out index fetch showed a red error
  // banner over an empty grid even though every local item was fine.
  const [indexUnreachable, setIndexUnreachable] = useState(false);
  const [usingCache, setUsingCache] = useState(false);
  const [indexFailure, setIndexFailure] = useState<IndexFailure>('unreachable');
  const [retrying, setRetrying] = useState(false);
  const [appVersion, setAppVersion] = useState('0.0.0');

  // Re-runnable independently of the index fetch: install/uninstall mutate
  // folders on disk, and this is the only way the catalog learns about that
  // (unlike useTileCatalog/useVizStyles it doesn't listen for the
  // `tiles:changed`/`visualizers:changed` events — the catalog is a modal,
  // not a hook shared with the dashboard).
  const refreshInstalled = useCallback(async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    const [tiles, viz, presets] = await Promise.allSettled([
      invoke<InstalledTileFolder[]>('tiles_list'),
      invoke<InstalledVizFolder[]>('visualizers_list'),
      invoke<InstalledPresetFolder[]>('presets_market_list'),
    ]);
    if (tiles.status === 'fulfilled') setInstalledTiles(tiles.value);
    if (viz.status === 'fulfilled') setInstalledViz(viz.value);
    if (presets.status === 'fulfilled') setInstalledPresets(presets.value);
  }, []);

  // Same silent-on-failure contract as PreviewImage's fetch: `null` on any
  // failure — offline, the marketplace unreachable, a malformed response — and
  // the caller simply leaves `ratings` at whatever it already was. Unlike the
  // index, there is no `ratingsUnreachable` notice and no Retry button: a
  // missing rating is not worth interrupting a user over.
  const fetchRatings = useCallback(async (): Promise<Record<string, RatingAgg> | null> => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<Record<string, RatingAgg>>('marketplace_fetch_ratings', { url: cfgUrl() });
    } catch {
      return null;
    }
  }, []);

  // Collections are unsigned browse data (see server/src/collections.rs) and
  // independently fallible, exactly like ratings: a failure leaves the list
  // empty and the Discover home simply has no collection shelves.
  const fetchCollections = useCallback(async (): Promise<Collection[]> => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      // The command returns the server's raw JSON, and the live server sends
      // an ENVELOPE ({"collections":[...]}), not the bare array this promised.
      // Trusting the wire shape here is what black-screened the store — see
      // parseCollections. Never hand un-parsed wire data to state.
      const raw = await invoke<unknown>('marketplace_fetch_collections', { url: cfgUrl() });
      return parseCollections(raw);
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const v = await getVersion();
        if (!cancelled) setAppVersion(v);
      } catch {
        // Outside Tauri, or the API is unavailable. isCompatible fails open,
        // so '0.0.0' never blocks an install.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Everything starts at once and is applied as it arrives. The verified cached
  // index goes up first, usually before the live request has even connected;
  // awaiting any one of these before another is how a slow ratings call used to
  // hold back the whole store.
  //
  // A per-invocation `cancelled` local, NOT a shared mountedRef: under React 18
  // StrictMode a shared ref is flipped false by the dev-only extra
  // mount/cleanup/mount pass and the real mount's fetch would never apply. Each
  // effect invocation gets its own fresh closure instead.
  useEffect(() => {
    let cancelled = false;
    let shown: IndexBundle[] | null = null;
    let liveSettled = false;

    // A local folder scan, so waiting for it costs nothing visible, and showing
    // the index without it would paint installed items as not installed.
    const disk = refreshInstalled().catch(() => {});
    void fetchRatings().then((r) => { if (!cancelled && r) setRatings(r); });
    void fetchCollections().then((c) => { if (!cancelled) setCollections(c); });

    const cached = readVerifiedCache().then(async (bundles) => {
      await disk;
      if (cancelled || !bundles || (liveSettled && shown)) return;
      shown = bundles;
      setIndex(bundles);
      setStatus('cached');
    });
    void fetchLiveIndex().then(async (live) => {
      await disk;
      if (live.ok) {
        if (cancelled) return;
        liveSettled = true;
        const { bundles } = live;
        if (holdLive && shown) setPending({ bundles, news: indexHasNews(shown, bundles) });
        else { shown = bundles; showLive(bundles); }
        return;
      }
      // The live fetch can fail before the cache has been verified.
      await cached;
      if (cancelled) return;
      setIndexFailure(live.failure);
      if (shown) setUsingCache(true);
      else { setStatus('offline'); setIndexUnreachable(true); }
    });
    return () => { cancelled = true; };
  }, [refreshInstalled, fetchRatings, fetchCollections, showLive, holdLive]);

  // The offline notice's button. Fetches the index only: a marketplace timeout
  // is a network problem, not a "re-scan disk" problem. No mount guard, unlike
  // the effect above: closing mid-fetch just discards the result.
  const retryIndex = useCallback(async () => {
    setRetrying(true);
    const live = await fetchLiveIndex();
    if (live.ok) {
      showLive(live.bundles);
      retryFailedPreviews();
    } else {
      setIndexFailure(live.failure);
    }
    setRetrying(false);
  }, [showLive]);

  // Windows reports the connection coming back; pictures that failed while it
  // was down should not wait out their timers.
  useEffect(() => {
    window.addEventListener('online', retryFailedPreviews);
    return () => window.removeEventListener('online', retryFailedPreviews);
  }, []);

  const indexByKey = useMemo(() => {
    const m = new Map<string, IndexBundle>();
    for (const b of index) {
      m.set(catalogKey(b.kind, b.id), b);
    }
    return m;
  }, [index]);

  // Real "needs setup" answer, scoped to declared SECRETS only. Config is
  // per-placed-instance (TileCredentialPanel.tsx), so there is no single
  // catalog-level answer for it without making the consumer instance-aware
  // (see the doc comment on MergeCatalogArgs.needsSetup in state/catalog.ts).
  // Secrets, unlike config, are namespaced per BUNDLE (bundleSecretKey(
  // bundleId, key) — no instanceId), so they DO have a clean catalog-level
  // answer: an installed bundle "needs setup" when the index says it declares
  // a `secret:` permission and that secret has never been stored.
  //
  // Deliberately keyed on installedTiles/installedViz/indexByKey — NOT on
  // `items` — even though `items` carries `permissions` too: `items` is
  // itself built from this effect's result (see the `items` memo below), so
  // depending on `items` here would make every run of this effect produce a
  // new `items` array next render, re-triggering the effect forever.
  const [needsSetupKeys, setNeedsSetupKeys] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const candidates = secretSetupCandidates(installedTiles, installedViz, indexByKey);
      const results = await Promise.all(candidates.map(async (c) => {
        const values = await Promise.all(c.secretKeys.map((k) => getSecret(bundleSecretKey(c.bundleId, k))));
        return values.some((v) => v == null) ? c.key : null;
      }));
      if (!cancelled) setNeedsSetupKeys(results.filter((k): k is string => k != null));
    })();
    return () => { cancelled = true; };
  }, [installedTiles, installedViz, indexByKey]);

  const items = useMemo<CatalogItem[]>(() => mergeCatalog({
    tileMeta: TILE_META,
    vizStyles: BUILTIN_VIZ_STYLES,
    installedTiles,
    installedViz,
    installedPresets,
    index,
    removed: catalogRemoved,
    needsSetup: needsSetupKeys,
    ratings,
  }), [installedTiles, installedViz, installedPresets, index, catalogRemoved, needsSetupKeys, ratings]);

  const history = useMemo(() => buildVersionHistory(index), [index]);
  const dates = useMemo(() => dateMapOf(history), [history]);

  return {
    items, index, indexByKey, history, dates, collections,
    status, hasNews: pending?.news === true, applyPending,
    indexUnreachable, usingCache, indexFailure, retrying, appVersion, signedIn,
    ratings, setRatings, refreshInstalled, retryIndex,
  };
}
