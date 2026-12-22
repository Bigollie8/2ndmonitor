import {
  useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type MutableRefObject,
} from 'react';
import type { CatalogItem, IndexBundle } from '../state/catalog';
import type { SpectrumState } from '../state/tauri';
import { TILE_META } from '../state/tileMeta';
import { withoutRemoval } from '../state/removedContent';
import { applyOptimisticVote } from '../state/catalog';
import { useCatalogData } from '../state/useCatalogData';
import { bodyDepthOf, bodyViewOf, browseReducer, INITIAL_BROWSE } from '../state/browseState';
import { paneArrowStep } from '../state/paneKeys';
import { storeLayoutFor } from '../state/storeLayout';
import { filterItems, EMPTY_FACETS, type Facets } from '../state/catalogFilter';
import { sortItems, type SortMode } from '../state/catalogSort';
import { searchItems } from '../components/catalogSearch';
import { buildShelves } from '../state/catalogShelves';
import { buildRail } from '../components/catalogRail';
import { cfgUrl, isDefaultServer } from '../state/marketplaceConfig';
import { describeFailure } from '../state/marketIndex';
import { UpdateCheckRow } from '../components/UpdateCheckRow';
import { MarketHeader } from './MarketHeader';
import { MarketSidebar, MarketKindStrip } from './MarketSidebar';
import { FilterChips } from './FilterChips';
import { MarketGrid } from './MarketGrid';
import { MarketShelf } from './MarketShelf';
import { MarketSkeleton } from './MarketSkeleton';
import { MarketDetail } from './MarketDetail';
import { CollectionDetail } from './CollectionDetail';
import { AuthorPage } from './AuthorPage';
import { CreatorProfile } from './CreatorProfile';
import { MultiInstallDialog } from './MultiInstallDialog';
import { ConsentDialog, UpdateConsentDialog } from './ConsentDialog';
import { isDialogOpen } from './Dialog';
import { SetupDialog } from '../library/SetupDialog';
import { permissionDelta, planUpdates, type UpdateEntry } from '../state/permissionDelta';
import type { LibrarySection } from '../state/libraryRows';
import { authorIndexOf } from '../state/authorIndex';
import { planMultiInstall, type InstallPlan } from '../state/installPlan';
import { InstallLayoutDialog } from './InstallLayoutDialog';
import { isPublishedLayout, type PublishedLayout } from '../state/layoutPublish';
import { resolveLayout, type LayoutResolution } from '../state/layoutInstall';
import { fetchFeedIds } from '../state/social';
import { feedShelf } from '../state/socialFeed';
import { ModalPanel } from '../components/ModalPanel';

const isEditableTarget = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
};

/** Longer than the watcher ever takes. Past this the content is on disk but the
 *  dashboard will not have it, so stop promising. */
const SETTLE_MS = 5000;

/** The full-bleed store.
 *
 *  Owns a `browseReducer` and renders one of its views over the shared
 *  `useCatalogData`. Every decision it makes — which layout, which items,
 *  which window of a long list — is a pure function tested in isolation
 *  (state/storeLayout.ts, state/catalogFilter.ts, state/gridWindow.ts); what
 *  is here is composition and effects. */
export function MarketView({
  accent, accent2, spectrumRef, catalogRemoved, setCatalogRemoved, onClose, onOpenLibrary, useLabelFor, onUse, profileNames, onAddLayout,
  onOpenProfile, onOpenCommunity, initialCreator, onCreatorConsumed, initialFacets, initialQuery = '',
}: {
  accent: string;
  accent2: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
  catalogRemoved: string[];
  setCatalogRemoved: (next: string[]) => void;
  onClose: () => void;
  onOpenLibrary: (section?: LibrarySection) => void;
  /** What "use this" would do right now, or null while there is nothing to
   *  offer. App answers because it owns the layout and the visualizer mode. */
  useLabelFor: (item: CatalogItem) => string | null;
  /** Does it, closing the store on the way. */
  onUse: (item: CatalogItem) => void;
  profileNames: string[];
  /** Makes a new profile from a shared layout and switches to it. */
  onAddLayout: (name: string, layout: PublishedLayout) => void;
  /** Opens the profile popout. The store closes itself first (App owns
   *  both), so the popout never has to fight this view's capture-phase Esc
   *  handler. */
  onOpenProfile?: () => void;
  /** Opens the community home (this view closes first — App owns both). */
  onOpenCommunity?: () => void;
  /** Deep-link: open straight onto this creator's page. Consumed once, so
   *  navigating away inside the store does not snap back to it. */
  initialCreator?: string | null;
  onCreatorConsumed?: () => void;
  /** Open straight into a filtered grid instead of Discover — e.g. the
   *  MilkDrop picker's "browse presets". Read once at mount, like
   *  `ContentLibrary`'s old `initialRail`: this is the starting point for a
   *  freshly-opened store, not a controlled value that keeps following the
   *  prop while the user navigates. */
  initialFacets?: Facets;
  /** Open already searching for this. Read once at mount, like the facets. */
  initialQuery?: string;
}) {
  const [browse, dispatch] = useReducer(
    browseReducer,
    initialFacets,
    (f) => {
      const start = f ? { ...INITIAL_BROWSE, view: 'grid' as const, facets: f, sort: 'name' as const } : INITIAL_BROWSE;
      return initialQuery.trim() ? browseReducer(start, { type: 'set-query', query: initialQuery }) : start;
    },
  );
  const data = useCatalogData({ catalogRemoved, holdLive: true });
  const failure = describeFailure(data.indexFailure, isDefaultServer());
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const layout = storeLayoutFor(width);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [ratingBusy, setRatingBusy] = useState<string | null>(null);
  const [votedStars, setVotedStars] = useState<Record<string, number>>({});
  const [confirming, setConfirming] = useState<{ item: CatalogItem; bundle: IndexBundle } | null>(null);
  /** Updates waiting on the user because they ask for something new. */
  const [askingFor, setAskingFor] = useState<UpdateEntry[] | null>(null);
  const [setupFor, setSetupFor] = useState<CatalogItem | null>(null);
  /** Just installed. The dashboard hears about new content from a watcher up
   *  to about a second later, so "use" waits for it instead of failing. */
  const [settlingKey, setSettlingKey] = useState<string | null>(null);
  useEffect(() => {
    if (settlingKey === null) return;
    const timer = setTimeout(() => setSettlingKey(null), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settlingKey]);
  const [notice, setNotice] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [columns, setColumns] = useState(1);
  const searchRef = useRef<HTMLInputElement>(null);

  // Same 3s auto-clear, same single-timer discipline as ContentLibrary's
  // flash: a second message clears the first timer rather than stacking two.
  const flashTimer = useRef<ReturnType<typeof setTimeout>>();
  const flash = useCallback((msg: string) => {
    if (flashTimer.current !== undefined) clearTimeout(flashTimer.current);
    setNotice(msg);
    flashTimer.current = setTimeout(() => setNotice(''), 3000);
  }, []);
  useEffect(() => () => {
    if (flashTimer.current !== undefined) clearTimeout(flashTimer.current);
  }, []);

  // ── navigation ────────────────────────────────────────────────────────────

  // Back at the root closes the store: `browseReducer` signals "nothing left to
  // pop" by returning the same reference. Decided here, from refs, rather than
  // in an effect watching for "back changed nothing": that effect also re-ran
  // whenever App re-rendered with a new `onClose`, and closed the store then.
  const browseRef = useRef(browse);
  browseRef.current = browse;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const goBack = useCallback(() => {
    if (browseReducer(browseRef.current, { type: 'back' }) === browseRef.current) onCloseRef.current();
    else dispatch({ type: 'back' });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A dialog on top owns the keyboard, Escape included (see Dialog.tsx).
      if (isDialogOpen()) return;
      if (e.key === 'Escape') {
        // Esc pops ONE level (detail -> grid -> discover) and only closes the
        // store when there is nothing left to pop.
        // Capture phase + stopPropagation so App's own Esc cascade does not
        // also fire and close something underneath.
        e.stopPropagation();
        goBack();
        return;
      }
      // '/' focuses search, unless the user is already typing into something —
      // otherwise it would swallow a literal slash in the search box itself.
      if (e.key === '/' && !isEditableTarget(e.target)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [goBack]);

  // Going somewhere else is when nothing is under the pointer, so that is when
  // a newer index waiting in the wings may take over.
  const { applyPending } = data;
  const bodyView = bodyViewOf(browse);
  useEffect(() => { applyPending(); }, [bodyView, applyPending]);

  // ── keeping your place ────────────────────────────────────────────────────

  // Opening an item leaves the body mounted, so its scroll takes care of
  // itself. Going from one body to another unmounts it, so each level of the
  // history remembers how far down it was, and Back puts that back.
  const bodyRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const bodyDepth = bodyDepthOf(browse);
  const scrollAt = useRef(new Map<number, number>());
  const lastDepth = useRef(bodyDepth);
  useLayoutEffect(() => {
    const wentBack = bodyDepth < lastDepth.current;
    lastDepth.current = bodyDepth;
    const top = scrollAt.current.get(bodyDepth) ?? 0;
    if (!wentBack) { scrollAt.current.delete(bodyDepth); return; }
    const restore = () => {
      const el = bodyRef.current?.querySelector<HTMLElement>('[data-market-scroll]');
      if (el) el.scrollTop = top;
    };
    restore();
    // The grid only knows its full height once it has measured itself.
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [bodyDepth]);

  // ── derived lists ─────────────────────────────────────────────────────────

  // filter -> search -> sort. Search runs on the FILTERED set so a hit in a
  // category you did not select cannot surface, and sort runs last because
  // 'relevance' is identity over search's already-scored order.
  const gridItems = useMemo(() => {
    const filtered = filterItems(data.items, browse.facets, data.appVersion);
    const searched = searchItems(filtered, browse.query);
    return sortItems(searched, browse.sort, data.dates);
  }, [data.items, data.appVersion, data.dates, browse.facets, browse.query, browse.sort]);

  const rail = useMemo(
    () => buildRail(data.items, data.appVersion),
    [data.items, data.appVersion],
  );

  // The personal shelf's ids. Signed out there is no feed; a failed fetch is
  // an empty one — a read, so silent, like every other social read.
  const [feedIds, setFeedIds] = useState<string[]>([]);
  useEffect(() => {
    if (!data.signedIn) { setFeedIds([]); return; }
    let cancelled = false;
    void fetchFeedIds()
      .then((ids) => { if (!cancelled) setFeedIds(ids); })
      .catch(() => { if (!cancelled) setFeedIds([]); });
    return () => { cancelled = true; };
  }, [data.signedIn]);

  // The community sent us to somebody's page. Applied once and then
  // released, so back/forward inside the store behaves normally.
  //
  // The ref is load-bearing, not a nicety. `onCreatorConsumed` is an inline
  // arrow in App, so it is a new function on every render; without a guard
  // that identity change re-runs this effect, which dispatches, which
  // re-renders, which re-runs it — an infinite loop that took the whole app
  // down the moment anyone clicked a creator in the directory.
  const consumedCreator = useRef<string | null>(null);
  useEffect(() => {
    if (!initialCreator || consumedCreator.current === initialCreator) return;
    consumedCreator.current = initialCreator;
    dispatch({ type: 'open-author', author: `@${initialCreator}` });
    onCreatorConsumed?.();
  }, [initialCreator, onCreatorConsumed]);

  const shelves = useMemo(() => {
    const built = buildShelves({
      items: data.items,
      collections: data.collections,
      dates: data.dates,
      nowSec: Math.floor(Date.now() / 1000),
      appVersion: data.appVersion,
    });
    // Prepended rather than folded into buildShelves' dedupe: this shelf is
    // PERSONAL — something you follow appearing here must not vanish just
    // because it is also Featured.
    const feed = feedShelf(feedIds, data.items);
    return feed ? [feed, ...built] : built;
  }, [data.items, data.collections, data.dates, data.appVersion, feedIds]);

  const selected = browse.selectedKey
    ? data.items.find((i) => i.key === browse.selectedKey)
    : undefined;

  const authorIndex = useMemo(() => authorIndexOf(data.items), [data.items]);

  const collection = browse.collectionSlug
    ? data.collections.find((c) => c.slug === browse.collectionSlug)
    : undefined;
  // Declared order, never re-sorted: curation is the whole contribution a
  // collection makes over a facet.
  const collectionItems = useMemo(() => {
    if (!collection) return [];
    const byId = new Map(data.items.map((i) => [i.id, i]));
    return collection.items
      .map((id) => byId.get(id))
      .filter((i): i is CatalogItem => i != null && !i.removed);
  }, [collection, data.items]);

  const glyphOf = useCallback((item: CatalogItem): string | null => (
    item.kind === 'tile' && Object.prototype.hasOwnProperty.call(TILE_META, item.id)
      ? TILE_META[item.id as keyof typeof TILE_META].icon
      : null
  ), []);

  // Reset the keyboard selection whenever the list underneath it changes —
  // an index into a list that no longer exists points at the wrong card.
  useEffect(() => { setSelectedIndex(-1); }, [gridItems]);

  // The open item is the selection while it is open, and stays it afterwards,
  // so closing the pane leaves you on the card you were looking at.
  const openKey = browse.view === 'detail' ? browse.selectedKey : null;
  const openIndex = openKey !== null && bodyView === 'grid'
    ? gridItems.findIndex((i) => i.key === openKey)
    : -1;
  useEffect(() => { if (openIndex >= 0) setSelectedIndex(openIndex); }, [openIndex]);

  // ── mutations ─────────────────────────────────────────────────────────────

  // Lifted from ContentLibrary rather than reimplemented: same command, same
  // arguments, same tombstone clearing, same preset event.
  const runInstall = useCallback(async (item: CatalogItem, bundle: IndexBundle) => {
    setConfirming(null);
    setBusyKey(item.key);
    setSettlingKey(null);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('marketplace_install', {
        url: cfgUrl(), id: bundle.id, version: bundle.version, sha256: bundle.sha256, kind: bundle.kind,
        approved: bundle.permissions,
      });
      // Clear any tombstone from a prior removal — otherwise the next
      // seed_sync skips the thing the user just asked to install.
      setCatalogRemoved(withoutRemoval(catalogRemoved, item.key));
      await data.refreshInstalled();
      if (item.kind === 'preset') window.dispatchEvent(new Event('market-presets:changed'));
      setSettlingKey(item.key);
      flash(`${item.updateAvailable ? 'Updated' : 'Installed'} ${item.name}`);
    } catch (e) {
      flash(String(e));
    } finally {
      setBusyKey(null);
    }
  }, [catalogRemoved, setCatalogRemoved, data, flash]);

  // A layout is fetched and shown before anything is decided: what it needs is
  // only known once it has been read.
  const [layoutPlan, setLayoutPlan] = useState<{
    item: CatalogItem; layout: PublishedLayout; resolution: LayoutResolution;
  } | null>(null);
  const openLayout = useCallback(async (item: CatalogItem, bundle: IndexBundle) => {
    setBusyKey(item.key);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const raw = await invoke<unknown>('marketplace_fetch_layout', {
        url: cfgUrl(), id: bundle.id, version: bundle.version, sha256: bundle.sha256,
      });
      if (!isPublishedLayout(raw)) throw new Error('This layout was made by a version this app cannot read.');
      setLayoutPlan({ item, layout: raw, resolution: resolveLayout(raw, data.items) });
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey(null);
    }
  }, [data.items, flash]);

  const handleInstall = useCallback((item: CatalogItem) => {
    const bundle = data.indexByKey.get(item.key);
    if (!bundle) { flash('Not available from the marketplace right now.'); return; }
    if (item.kind === 'layout') { void openLayout(item, bundle); return; }
    if (item.updateAvailable) {
      const delta = permissionDelta(item.installedPermissions, bundle.permissions);
      if (delta.added.length > 0) setAskingFor([{ item, bundle, delta }]);
      else void runInstall(item, bundle);
      return;
    }
    // A preset's `IndexBundle.permissions` is always `[]` — it's data, not
    // sandboxed code — so every preset takes the direct path, same as any
    // bundle that happens to declare nothing.
    if (bundle.permissions.length > 0) setConfirming({ item, bundle });
    else void runInstall(item, bundle);
  }, [data.indexByKey, runInstall, openLayout, flash]);

  // One at a time, for the reason runMultiInstall gives below. The quiet ones
  // go straight in; the rest are put to the user in one question at the end.
  const runUpdates = useCallback(async (entries: UpdateEntry[]) => {
    for (const e of entries) await runInstall(e.item, e.bundle);
  }, [runInstall]);
  const updateAll = useCallback(async () => {
    const { quiet, needsOk } = planUpdates(data.items, data.indexByKey, data.appVersion);
    await runUpdates(quiet);
    if (needsOk.length > 0) setAskingFor(needsOk);
  }, [data.items, data.indexByKey, data.appVersion, runUpdates]);

  // ── multi-install ─────────────────────────────────────────────────────────

  const [multiPlan, setMultiPlan] = useState<InstallPlan | null>(null);
  const [multiBusy, setMultiBusy] = useState(false);
  const [multiProgress, setMultiProgress] = useState('');

  const installEach = useCallback(async (plan: InstallPlan) => {
    setMultiBusy(true);
    const done: string[] = [];
    const failed: string[] = [];
    try {
      // Sequentially, NOT concurrently: the busy lock exists to serialize
      // tombstone writes (each install computes its next removal list from
      // state captured at call time), and firing five at once defeats it.
      for (let i = 0; i < plan.toInstall.length; i++) {
        const { item, permissions } = plan.toInstall[i];
        setMultiProgress(`${i + 1} of ${plan.toInstall.length}`);
        const bundle = data.indexByKey.get(item.key);
        if (!bundle) { failed.push(item.name); continue; }
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke('marketplace_install', {
            url: cfgUrl(), id: bundle.id, version: bundle.version,
            sha256: bundle.sha256, kind: bundle.kind,
            // What the dialog listed, not what the index says by now: a newer
            // version that wants more is refused rather than waved through.
            approved: permissions,
          });
          setCatalogRemoved(withoutRemoval(catalogRemoved, item.key));
          if (item.kind === 'preset') window.dispatchEvent(new Event('market-presets:changed'));
          done.push(item.name);
        } catch {
          failed.push(item.name);
        }
      }
      await data.refreshInstalled();
    } finally {
      setMultiBusy(false);
      setMultiProgress('');
    }
    return { done, failed };
  }, [data, catalogRemoved, setCatalogRemoved]);

  const runMultiInstall = useCallback(async (plan: InstallPlan) => {
    const { done, failed } = await installEach(plan);
    setMultiPlan(null);
    // Report what actually happened rather than a blanket success: a bulk
    // action that half-worked and said "Installed" is worse than one that
    // says "Installed 3 of 5 — Radar and Pollen failed."
    flash(failed.length === 0
      ? `Installed ${done.length}`
      : `Installed ${done.length} of ${done.length + failed.length} — ${failed.join(', ')} failed`);
  }, [installEach, flash]);

  const runAddLayout = useCallback(async (plan: NonNullable<typeof layoutPlan>) => {
    // Whatever failed keeps its place and shows as missing, with a way to
    // install it, so the arrangement is worth having either way.
    await installEach(planMultiInstall(plan.resolution.installable, data.appVersion));
    setLayoutPlan(null);
    onAddLayout(plan.item.name, plan.layout);
  }, [installEach, data.appVersion, onAddLayout]);

  const handleRate = useCallback(async (item: CatalogItem, stars: number) => {
    const bundleId = item.id;
    const previousStars = votedStars[bundleId] ?? null;
    const previousRating = data.ratings[bundleId] ?? null;
    setRatingBusy(bundleId);
    data.setRatings((prev) => ({
      ...prev, [bundleId]: applyOptimisticVote(previousRating, stars, previousStars),
    }));
    setVotedStars((prev) => ({ ...prev, [bundleId]: stars }));
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('marketplace_rate', { url: cfgUrl(), id: bundleId, stars });
    } catch (e) {
      // Roll the optimistic vote back to exactly what the server last told
      // us, rather than to a recomputed guess.
      data.setRatings((prev) => {
        const next = { ...prev };
        if (previousRating) next[bundleId] = previousRating;
        else delete next[bundleId];
        return next;
      });
      setVotedStars((prev) => {
        const next = { ...prev };
        if (previousStars != null) next[bundleId] = previousStars;
        else delete next[bundleId];
        return next;
      });
      flash(String(e));
    } finally {
      setRatingBusy(null);
    }
  }, [votedStars, data, flash]);

  // ── keyboard grid navigation ──────────────────────────────────────────────

  useEffect(() => {
    if (browse.view !== 'grid') return;
    const onKey = (e: KeyboardEvent) => {
      if (isDialogOpen() || isEditableTarget(e.target)) return; // arrows still move the caret
      const total = gridItems.length;
      if (total === 0) return;
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = Math.min(total - 1, selectedIndex + 1);
      else if (e.key === 'ArrowLeft') next = Math.max(0, selectedIndex - 1);
      else if (e.key === 'ArrowDown') next = Math.min(total - 1, Math.max(0, selectedIndex) + columns);
      else if (e.key === 'ArrowUp') next = Math.max(0, Math.max(0, selectedIndex) - columns);
      else if (e.key === 'Enter' && selectedIndex >= 0) {
        dispatch({ type: 'open-detail', key: gridItems[selectedIndex].key });
        return;
      }
      if (next == null) return;
      e.preventDefault();
      setSelectedIndex(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [browse.view, gridItems, selectedIndex, columns]);

  // With the pane open the arrow keys walk the list beside it.
  useEffect(() => {
    if (openKey === null || !layout.detailAsPane) return;
    const list = bodyView === 'grid' ? gridItems
      : bodyView === 'collection' ? collectionItems
        : bodyView === 'discover' ? [...new Set(shelves.flatMap((s) => s.items))] : [];
    const onKey = (e: KeyboardEvent) => {
      if (isDialogOpen() || isEditableTarget(e.target)) return;
      const by = paneArrowStep(e.key, {
        handled: e.defaultPrevented,
        insidePane: paneRef.current?.contains(e.target as Node) ?? false,
        columns: bodyView === 'grid' ? columns : 0,
      });
      const at = list.findIndex((i) => i.key === openKey);
      if (!by || at < 0) return;
      e.preventDefault();
      const next = list[Math.min(list.length - 1, Math.max(0, at + by))];
      dispatch({ type: 'open-detail', key: next.key });
      bodyRef.current?.querySelector(`[data-card-key="${CSS.escape(next.key)}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openKey, layout.detailAsPane, bodyView, gridItems, collectionItems, shelves, columns]);

  // ── bodies ────────────────────────────────────────────────────────────────

  const cardProps = {
    accent, accent2, spectrumRef, appVersion: data.appVersion, glyphOf, openKey,
  };

  const noMatches = browse.query.trim() !== '' && gridItems.length === 0;
  const hasFacets = Object.keys(EMPTY_FACETS).length >= 0 && (
    browse.facets.kind != null || browse.facets.category != null || browse.facets.tags.length > 0
    || browse.facets.installed === true || browse.facets.updates === true
    || browse.facets.needsSetup === true || browse.facets.hasPreview === true
    || browse.facets.noPermissions === true || browse.facets.removed === true
    || browse.facets.incompatible === true
  );

  const gridBody = (
    <>
      <div style={{ padding: '14px 18px 0' }}>
        <FilterChips
          accent={accent}
          facets={browse.facets}
          onRemove={(patch) => dispatch({ type: 'set-facets', facets: { ...browse.facets, ...patch } })}
          onClear={() => dispatch({ type: 'set-facets', facets: EMPTY_FACETS })}
        />
      </div>
      {noMatches ? (
        <div style={{ padding: '28px 18px', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            No matches for "{browse.query.trim()}"{hasFacets ? ' in the current filters' : ''}.
          </div>
          {hasFacets && (
            <button
              onClick={() => dispatch({ type: 'set-facets', facets: EMPTY_FACETS })}
              style={{
                padding: '4px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
                background: `${accent}22`, color: accent, border: `1px solid ${accent}44`,
                cursor: 'pointer',
              }}
            >Search all content</button>
          )}
        </div>
      ) : (
        <MarketGrid
          items={gridItems}
          cardMin={layout.cardMin}
          selectedIndex={openIndex >= 0 ? openIndex : selectedIndex}
          onColumns={setColumns}
          onOpen={(item) => dispatch({ type: 'open-detail', key: item.key })}
          {...cardProps}
        />
      )}
    </>
  );

  const discoverBody = (
    <div data-market-scroll style={{ flex: 1, overflowY: 'auto', padding: '16px 18px 18px' }}>
      {data.status === 'loading' ? (
        <MarketSkeleton cardMin={layout.cardMin} />
      ) : shelves.length === 0 ? (
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '28px 0' }}>
          {data.status === 'offline'
            ? `${failure.text} Everything you have installed still works. `
            : 'Nothing to show yet — the marketplace has no approved bundles this app can see. '}
          <button
            onClick={() => dispatch({ type: 'open-shelf', facets: { ...EMPTY_FACETS, installed: true }, sort: 'name' })}
            style={{ background: 'transparent', border: 'none', padding: 0, color: accent, cursor: 'pointer', fontSize: 11.5 }}
          >Show what is installed</button>
        </div>
      ) : shelves.map((s) => (
        <MarketShelf
          key={s.id}
          shelf={s}
          cardMin={layout.cardMin}
          action={s.id === 'updates'
            ? { label: busyKey ? 'Updating…' : 'Update all', disabled: busyKey != null, onClick: () => void updateAll() }
            : undefined}
          onSeeAll={() => {
            // A collection shelf opens its curated PAGE, not a facet grid —
            // its membership is a hand-picked list, which no facet can
            // express. Every other shelf declares facets that can.
            if (s.id.startsWith('collection:')) {
              dispatch({ type: 'open-collection', slug: s.id.slice('collection:'.length) });
            } else {
              dispatch({ type: 'open-shelf', facets: s.facets, sort: s.sort });
            }
          }}
          onOpen={(item) => dispatch({ type: 'open-detail', key: item.key })}
          {...cardProps}
        />
      ))}
    </div>
  );

  const detailBody = selected ? (
    <MarketDetail
      // A fresh page per item: a half-typed review must not follow you.
      key={selected.key}
      item={selected}
      history={data.history.get(selected.key)}
      accent={accent}
      accent2={accent2}
      spectrumRef={spectrumRef}
      appVersion={data.appVersion}
      glyph={glyphOf(selected)}
      busy={busyKey === selected.key}
      settling={settlingKey === selected.key}
      disabled={busyKey != null}
      useLabel={useLabelFor(selected)}
      signedIn={data.signedIn}
      ratingBusy={ratingBusy === selected.id}
      onRate={(stars) => void handleRate(selected, stars)}
      onInstall={() => handleInstall(selected)}
      onUse={() => onUse(selected)}
      onSetup={() => setSetupFor(selected)}
      onOpenLibrary={() => onOpenLibrary(selected.updateAvailable ? 'updates' : undefined)}
      onTag={(tag) => dispatch({ type: 'toggle-tag', tag })}
      onAuthor={(author) => dispatch({ type: 'open-author', author })}
      onReviewError={flash}
    />
  ) : (
    <div style={{ padding: 18, fontSize: 11.5, color: 'var(--text-muted)' }}>
      That item is no longer in the catalog.
    </div>
  );

  const body = bodyView === 'discover'
      ? discoverBody
      : bodyView === 'collection'
        ? (
          <CollectionDetail
            collection={collection}
            items={collectionItems}
            cardMin={layout.cardMin}
            onInstallAll={() => setMultiPlan(planMultiInstall(collectionItems, data.appVersion))}
            onOpen={(item) => dispatch({ type: 'open-detail', key: item.key })}
            {...cardProps}
          />
        )
        : bodyView === 'author'
          ? (
            // A handle means a real, server-backed creator page. Falling
            // back to AuthorPage keeps every bundle published before 0.9.0
            // (and any author who has not claimed a handle) reachable
            // instead of dead-ending on a 404.
            browse.author?.startsWith('@') ? (
              <CreatorProfile
                handle={browse.author.slice(1)}
                items={data.items}
                cardMin={layout.cardMin}
                signedIn={data.signedIn}
                onOpen={(item) => dispatch({ type: 'open-detail', key: item.key })}
                {...cardProps}
              />
            ) : (
              <AuthorPage
                summary={browse.author ? authorIndex.get(browse.author) : undefined}
                cardMin={layout.cardMin}
                onOpen={(item) => dispatch({ type: 'open-detail', key: item.key })}
                {...cardProps}
              />
            )
          )
          : <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>{gridBody}</div>;

  return (
    <ModalPanel page label="Marketplace" style={{
      position: 'fixed', inset: 0, zIndex: 60,
      display: 'flex', flexDirection: 'column',
      background: 'rgba(9,10,13,0.97)',
      backdropFilter: 'blur(18px)',
    }}>
      <MarketHeader
        ref={searchRef}
        accent={accent}
        browse={browse}
        canGoBack={browse.stack.length > 0}
        totalCount={bodyView === 'discover' ? data.items.length : gridItems.length}
        onBack={goBack}
        onClose={onClose}
        onQuery={(q) => dispatch({ type: 'set-query', query: q })}
        onSort={(s: SortMode) => dispatch({ type: 'set-sort', sort: s })}
        onProfile={onOpenProfile}
        onCommunity={onOpenCommunity}
      />

      {(data.indexUnreachable || data.usingCache) && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '8px 18px', flexShrink: 0,
          background: 'rgba(255,255,255,0.035)', borderBottom: '1px solid rgba(255,255,255,0.06)',
        }}>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)', flex: 1 }}>
            {data.indexUnreachable
              ? failure.text
              : `${failure.text} This is the last copy saved on this computer.`}
          </span>
          {failure.action === 'update' && <UpdateCheckRow accent={accent} />}
          {failure.action === 'retry' && <button
            onClick={() => void data.retryIndex()}
            disabled={data.retrying}
            style={{
              padding: '3px 10px', fontSize: 10.5, fontWeight: 600, borderRadius: 5,
              background: 'transparent', color: 'rgba(255,255,255,0.7)',
              border: '1px solid rgba(255,255,255,0.15)',
              cursor: data.retrying ? 'not-allowed' : 'pointer',
              opacity: data.retrying ? 0.55 : 1,
            }}
          >{data.retrying ? 'Retrying…' : 'Retry'}</button>}
        </div>
      )}

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {layout.showSidebar && (
          <MarketSidebar
            accent={accent}
            rows={rail}
            activeFacets={browse.facets}
            width={layout.sidebarWidth}
            onPick={(f) => dispatch({ type: 'set-facets', facets: f })}
          />
        )}
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
          {!layout.showSidebar && (
            <MarketKindStrip
              accent={accent}
              rows={rail}
              activeFacets={browse.facets}
              onPick={(f) => dispatch({ type: 'set-facets', facets: f })}
            />
          )}
          {/* The body keeps its place in the tree whether or not an item is
              open, so its scroll and images survive. With no room for a pane
              the item covers it; `visibility` rather than `display`, because
              the grid measures itself. */}
          <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
            <div
              ref={bodyRef}
              onScrollCapture={(e) => {
                const el = e.target as HTMLElement;
                if (el.dataset.marketScroll !== undefined) scrollAt.current.set(bodyDepth, el.scrollTop);
              }}
              style={{
                display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0,
                visibility: browse.view === 'detail' && !layout.detailAsPane ? 'hidden' : undefined,
              }}
            >{body}</div>
            {browse.view === 'detail' && (
              <div ref={paneRef} style={layout.detailAsPane ? {
                width: layout.detailWidth, flexShrink: 0, display: 'flex', flexDirection: 'column',
                borderLeft: '1px solid rgba(255,255,255,0.06)', minHeight: 0,
              } : {
                position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
              }}>{detailBody}</div>
            )}
          </div>
        </div>
      </div>

      {data.hasNews && (
        <button
          onClick={applyPending}
          style={{
            position: 'absolute', top: 62, left: '50%', transform: 'translateX(-50%)', zIndex: 1,
            padding: '5px 14px', borderRadius: 999, fontSize: 11, fontWeight: 600, cursor: 'pointer',
            background: 'rgba(20,22,28,0.96)', color: accent, border: `1px solid ${accent}55`,
          }}
        >The market has new items. Show them</button>
      )}

      {notice && (
        <div style={{
          position: 'absolute', bottom: 18, left: '50%', transform: 'translateX(-50%)',
          padding: '7px 14px', borderRadius: 8, fontSize: 11.5,
          background: 'rgba(20,22,28,0.96)', color: 'rgba(255,255,255,0.85)',
          border: '1px solid rgba(255,255,255,0.12)',
        }}>{notice}</div>
      )}

      {layoutPlan && (
        <InstallLayoutDialog
          layoutName={layoutPlan.item.name}
          layout={layoutPlan.layout}
          resolution={layoutPlan.resolution}
          appVersion={data.appVersion}
          accent={accent}
          busy={multiBusy}
          progress={multiProgress}
          existingNames={profileNames}
          onCancel={() => setLayoutPlan(null)}
          onConfirm={() => void runAddLayout(layoutPlan)}
        />
      )}

      {multiPlan && (
        <MultiInstallDialog
          plan={multiPlan}
          accent={accent}
          busy={multiBusy}
          progress={multiProgress}
          onCancel={() => setMultiPlan(null)}
          onConfirm={() => void runMultiInstall(multiPlan)}
        />
      )}

      {askingFor && (
        <UpdateConsentDialog
          entries={askingFor}
          accent={accent}
          onCancel={() => setAskingFor(null)}
          onConfirm={() => { setAskingFor(null); void runUpdates(askingFor); }}
        />
      )}
      {setupFor && (
        <SetupDialog
          item={setupFor}
          accent={accent}
          onClose={() => setSetupFor(null)}
          onSaved={() => { setSetupFor(null); void data.refreshInstalled(); }}
        />
      )}

      {/* Zero declared permissions installs directly, any permission prompts. */}
      {confirming && (
        <ConsentDialog
          title={`Install ${confirming.item.name}?`}
          summary={confirming.item.summary}
          heading="It will be able to"
          groups={[{
            key: confirming.item.key, name: confirming.item.name,
            permissions: confirming.bundle.permissions,
          }]}
          confirmLabel="Install"
          accent={accent}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void runInstall(confirming.item, confirming.bundle)}
        />
      )}
    </ModalPanel>
  );
}
