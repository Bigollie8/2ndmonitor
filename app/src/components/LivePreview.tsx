import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react';
import type { SpectrumState } from '../state/tauri';
import { SandboxVizSurface, type ScriptError } from './viz-sandbox-surface';
import { isVizHeld } from '../state/calmViz';
import { subscribeVisualRest, visualsResting } from '../state/visualRest';
import { previewBudget } from './previewBudget';

/** How long a card must stay in the viewport before it claims a preview slot.
 *  Long enough that a fast scroll mounts nothing, short enough that stopping
 *  on a card feels immediate (0.8.4). */
const PREVIEW_SETTLE_MS = 220;


// ─────────────────────────────────────────────────────────────────────────────
// A catalog card's `live` preview treatment (spec C §6, task 7): the real
// sandbox surface (`viz-sandbox-surface.tsx`), mounted at card size, reacting
// to whatever is actually playing. This is the most visible feature in the
// previews plan and also the one that can melt a laptop, so every mount is
// gated by three independent things, any one of which renders `fallback`
// instead:
//
//   1. Viewport intersection (`IntersectionObserver`) — a long catalog grid
//      can list dozens of visualizers; only the ones actually on screen mount
//      a sandbox.
//   2. The shared `previewBudget` (`previewBudget.ts`) — a hard cap of
//      `PREVIEW_CONCURRENCY` sandboxes across the WHOLE catalog grid, not per
//      card, so scrolling through the list never leaves more than that many
//      iframes alive at once.
//   3. `erroredRef` — a bundle that throws every frame must not spin. One
//      error and this card never tries again, even if it scrolls out and
//      back in.
//
// Pausing on tray-hide needs no listener here at all: `SandboxVizSurface`
// already runs its frame pump through `useAnimateGate` (`components/viz.tsx`),
// whose `shouldDraw()` checks the single app-wide `isWindowHidden()` flag
// (`state/framePace.ts`, mirrored from Tauri's `hub://window-visibility` by
// the ONE listener in `App.tsx`) before every frame — hero surface and every
// mounted preview alike. An earlier version of this component carried its own
// second `hub://window-visibility` listener per card (up to
// `PREVIEW_CONCURRENCY` extra IPC subscriptions) to flip a local `paused`
// prop; that was redundant with the gate above and has been removed.
// ─────────────────────────────────────────────────────────────────────────────

/** Frame-rate ceiling for a card preview — well below the main surface's cap,
 *  since up to `PREVIEW_CONCURRENCY` of these can be animating at once. Passed
 *  as `SandboxVizSurface`'s new `maxFps` prop, which paces on top of (not
 *  instead of) the existing global cap, so this never speeds anything up. */
const PREVIEW_MAX_FPS = 30;

export function LivePreview({
  bundleId, accent, accent2, spectrumRef, fallback,
}: {
  bundleId: string;
  accent: string;
  accent2: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
  /** What renders instead of the sandbox: off-screen, budget exhausted,
   *  errored, or paused for a game. Passed in by `CatalogCard`, which already computes this glyph/
   *  letter block for the other three preview treatments. */
  fallback: ReactNode;
}) {
  // Stable per-mount identity for the budget map's key. `useId` (not a random
  // UUID) because it's guaranteed stable across a component instance's whole
  // lifetime, including React 18 StrictMode's double-invoked effects — so an
  // effect that re-runs without an intervening unmount re-acquires the SAME
  // key, which `previewBudget.acquire` treats as a no-op success rather than
  // a second slot (see its test 3).
  const key = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [intersecting, setIntersecting] = useState(false);
  const [hasSlot, setHasSlot] = useState(false);
  const [errored, setErrored] = useState(false);
  const erroredRef = useRef(false);
  const heldRef = useRef(false);

  // Viewport gating. Unobserve (not just disconnect) on unmount, per the
  // brief — a per-card observer that outlives its element is exactly the
  // kind of leak this task's constraints call out by name.
  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => setIntersecting(entries[entries.length - 1]?.isIntersecting ?? false),
      { threshold: 0.01 },
    );
    io.observe(el);
    return () => {
      io.unobserve(el);
      io.disconnect();
    };
  }, []);

  // Budget: acquire after the card has SETTLED in the viewport, release the
  // moment it leaves. Errored cards never ask again — `erroredRef`
  // short-circuits before `acquire`.
  //
  // The settle delay is the fix for scroll freezes (0.8.4). Claiming a slot
  // mounts a real iframe sandbox: a fresh document, a fresh JS realm and a
  // ~30fps postMessage pump. Acquiring the instant a card intersected meant a
  // fast scroll through a long grid mounted and tore down dozens of them in
  // succession, all on the main thread — which is what stalled the UI. Cards
  // that merely flick past the viewport now never mount anything; you have to
  // actually come to rest on one.
  //
  // Release stays immediate and un-debounced on purpose: freeing the budget
  // must never lag, or a stationary card below could be starved of a slot that
  // a long-gone card still nominally holds.
  useEffect(() => {
    if (erroredRef.current) return;
    if (!intersecting) {
      if (heldRef.current) {
        previewBudget.release(key);
        heldRef.current = false;
        setHasSlot(false);
      }
      return;
    }
    const timer = setTimeout(() => {
      if (erroredRef.current) return;
      const got = previewBudget.acquire(key);
      heldRef.current = got;
      setHasSlot(got);
    }, PREVIEW_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [intersecting, key]);

  // Release on every teardown path this effect doesn't already cover —
  // unmount while still intersecting (e.g. the whole grid unmounts, so the
  // "scrolled out" branch above never runs).
  useEffect(() => () => {
    if (heldRef.current) {
      previewBudget.release(key);
      heldRef.current = false;
    }
  }, [key]);

  const onError = useCallback((error: ScriptError) => {
    // SandboxVizSurface also calls this with `null` on every mount/reload to
    // clear a stale banner — only a real error trips the never-retry gate.
    if (!error || erroredRef.current) return;
    erroredRef.current = true;
    setErrored(true);
    if (heldRef.current) {
      previewBudget.release(key);
      heldRef.current = false;
      setHasSlot(false);
    }
  }, [key]);

  // "Pause visuals" for a game covers previews as well, as in the gallery. The
  // slot is kept, so the preview comes straight back when the game ends.
  const resting = useSyncExternalStore(subscribeVisualRest, visualsResting);

  const showLive = intersecting && hasSlot && !errored && !resting && !isVizHeld();

  return (
    <div ref={hostRef} style={{ position: 'relative', width: '100%', height: '100%' }}>
      {showLive ? (
        <SandboxVizSurface
          bundleId={bundleId}
          accent={accent}
          accent2={accent2}
          spectrumRef={spectrumRef}
          maxFps={PREVIEW_MAX_FPS}
          suppressErrorBanner
          onError={onError}
        />
      ) : fallback}
    </div>
  );
}
