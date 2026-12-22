import { useEffect, useRef, useState } from 'react';
import { Webview } from '@tauri-apps/api/webview';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isTauri } from './tauri';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';
import { setNativeView, setNativeViewVisible, type ViewRect } from './nativeView';

interface UseBrowserWebviewArgs {
  /** True iff a webview should currently exist (videoEnabled && currentUrl !== null). */
  enabled: boolean;
  /** URL to load. URL changes destroy + recreate the webview (no JS eval available
   *  in Tauri 2.1 — see plan Task 3 amendment). */
  url: string | null;
  /** Viewport-pixel rect from the placeholder div. The hook reads it at create time
   *  via a ref so changes in rect VALUE don't thrash the create effect. The Task 4
   *  reposition effect handles value changes. */
  bounds: ViewRect | null;
  /** Overlay open: make the native surface invisible via Webview.hide()
   *  (0.8.6). This replaces BOTH earlier suppression mechanisms and their
   *  failure modes. Destroying the webview (pre-0.8.3, and again for
   *  full-bleed panels in the 0.8.4 hotfix) threw away the logged-in session
   *  and stopped audio — "opening Settings kills my music". Parking it
   *  offscreen (0.8.3) depended on a reposition IPC that could silently fail,
   *  and a native surface that failed to move paints above all HTML — the
   *  Market black screen. A hidden webview is simply not composited: it
   *  cannot cover anything, the page keeps its session, and audio keeps
   *  playing behind the panel. */
  hidden: boolean;
  /** Reads the placeholder's rect right now. Used when an overlay closes: a tile
   *  moved in edit mode keeps its size, so nothing else reports the new place. */
  measure?: () => ViewRect | null;
}

export interface UseBrowserWebviewResult {
  /** Last create error, if any. UI uses this to show "Browser unavailable". */
  error: string | null;
}

const WEBVIEW_LABEL = 'browser-tile';
// Serialize across effect cleanup, URL changes and component remounts.
let lifecycle: Promise<unknown> = Promise.resolve();
function enqueue(operation: () => Promise<void>): Promise<void> {
  const next = lifecycle.then(operation);
  lifecycle = next.catch(() => {});
  return next;
}

// ── Interface scale for the child webview (0.9.6) ───────────────────────────
// `setZoom` on the MAIN webview does not reach children — the browser-player
// surface stayed at 100% while everything else scaled ("ui scaling for the
// media hub doesnt apply"). The module keeps the current factor so a webview
// created AFTER a scale change starts at the right zoom, and App pushes live
// changes here alongside the main-webview call.
let currentZoom = 1;
let liveWebview: Webview | null = null;
/** Whether liveWebview is showing, as last confirmed by hide() and show(). */
let shown = true;
function reportShown(wv: Webview, visible: boolean): void {
  if (liveWebview !== wv) return;
  shown = visible;
  setNativeViewVisible(visible);
}
/** Hooks subscribe so a LIVE zoom change re-runs their reposition (0.9.7):
 *  the placeholder rect is measured in zoomed-CSS pixels but the native
 *  child webview is placed in window-logical pixels, so every position/size
 *  must be multiplied by the zoom factor — and re-derived when it changes. */
const zoomListeners = new Set<() => void>();

export function setBrowserPlayerZoom(factor: number): void {
  currentZoom = factor;
  const wv = liveWebview;
  if (wv) {
    wv.setZoom(factor).catch((e) => console.warn('browser-player zoom failed', e));
  }
  for (const l of zoomListeners) l();
}

/** Zoomed-CSS px → window-logical px. At interface scale z, one CSS pixel
 *  renders as z logical pixels — getBoundingClientRect() values must be
 *  scaled or the child webview only lines up at 100% (the "media player
 *  does not stay centered unless in 100%" report). */
function toLogical(cssPx: number): number {
  return Math.round(cssPx * currentZoom);
}

let lastPlace = 0;
function placeWebview(wv: Webview, rect: ViewRect): Promise<unknown> {
  const place = ++lastPlace;
  return Promise.all([
    wv.setPosition(new LogicalPosition(toLogical(rect.left), toLogical(rect.top))),
    wv.setSize(new LogicalSize(toLogical(rect.width), toLogical(rect.height))),
  ]).then(() => {
    // Only what really happened is reported: a move that failed or was
    // overtaken must not make a covered alert count as visible.
    if (place === lastPlace && liveWebview === wv) setNativeView(rect, shown);
  }).catch((e: unknown) => {
    // A failed reposition is recoverable on the next bounds change, and
    // "not found" only means the webview closed meanwhile. Unlike close(),
    // where a failure can leave a zombie webview.
    const msg = String(e);
    if (!msg.includes('not found')) console.warn('[browserWebview] reposition failed:', msg);
  });
}

/** Logs `close()` failures unless they're the benign "already closed" path. */
function logCloseError(e: unknown) {
  const msg = String(e);
  // Tauri 2 surfaces "not found" / "label not found" when the webview is
  // already gone — that's the idempotent-close case we expect.
  if (msg.includes('not found')) return;
  console.warn('[browserWebview] close failed:', msg);
}

/** Manages the lifecycle of a single Tauri child webview pinned to the viz tile.
 *
 *  Lifecycle:
 *  - When `enabled && url && bounds !== null` and no existing webview → create.
 *  - When `enabled` flips off, `url` changes, or bounds becomes null → destroy
 *    any existing webview. The next render will recreate if conditions are met.
 *  - Bounds VALUE changes do NOT trigger this effect — only null↔non-null
 *    transitions do (via `boundsAvailable`). Reposition is handled in Task 4.
 *
 *  The destroy + recreate strategy substitutes for the eval-based navigate that
 *  Tauri 2.1's JS Webview does not support. */
export function useBrowserWebview(args: UseBrowserWebviewArgs): UseBrowserWebviewResult {
  const { enabled, url, bounds, hidden, measure } = args;
  const measureRef = useRef(measure);
  measureRef.current = measure;
  const webviewRef = useRef<Webview | null>(null);
  const boundsRef = useRef<ViewRect | null>(bounds);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep boundsRef pointing at the latest measurement. The create effect reads
  // it but doesn't take `bounds` as a dep (which would thrash on every
  // ResizeObserver callback — DOMRect compares by reference).
  useEffect(() => { boundsRef.current = bounds; }, [bounds]);

  // Boolean derived from bounds — flips on null↔non-null transitions only,
  // not on rect-value changes. The create effect uses this so it re-fires
  // when bounds becomes available (initial mount) but not on subsequent
  // measurements with the same null-ness.
  const boundsAvailable = bounds !== null;

  useEffect(() => {
    // Browser-dev mode (vite without Tauri host) — getCurrentWebviewWindow()
    // throws. Bail before that to keep dev iteration clean.
    if (!isTauri) return;

    let cancelled = false;

    let owned: Webview | null = null;
    if (!enabled || !url || !boundsAvailable) return;

    void enqueue(async () => {
      try {
        if (cancelled) return;
        const initial = boundsRef.current;
        if (!initial) return;  // race: bounds went null between dep eval and async tick

        const win = getCurrentWebviewWindow();
        const wv = new Webview(win, WEBVIEW_LABEL, {
          url,
          x: toLogical(initial.left),
          y: toLogical(initial.top),
          width: toLogical(initial.width),
          height: toLogical(initial.height),
        });

        owned = wv;

        // wv.once() returns Promise<UnlistenFn> that resolves on REGISTRATION,
        // not on event fire. Wrap in an explicit Promise so the outer await
        // actually waits for the native handle to be ready before declaring
        // setReady — Task 4's reposition effect needs this guarantee.
        const unlisten: (() => void)[] = [];
        try {
          await new Promise<void>((resolve, reject) => {
            void wv.once('tauri://created', () => resolve()).then(fn => unlisten.push(fn), reject);
            void wv.once('tauri://error', event => reject(event.payload)).then(fn => unlisten.push(fn), reject);
          });
        } finally { unlisten.forEach(fn => fn()); }

        // Cleanup is queued behind this operation, and closes even a late create.
        if (cancelled) return;
        webviewRef.current = wv;
        liveWebview = wv;
        shown = true;
        setNativeView(initial);
        if (currentZoom !== 1) {
          wv.setZoom(currentZoom).catch((e) => console.warn('browser-player zoom failed', e));
        }
        setReady(true);
        setError(null);
      } catch (e: unknown) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    });

    return () => {
      cancelled = true;
      const wv = webviewRef.current;
      webviewRef.current = null;
      if (wv && liveWebview === wv) { liveWebview = null; setNativeView(null); }
      setReady(false);
      void enqueue(async () => {
        if (owned) await owned.close().catch(logCloseError);
        owned = null;
      });
    };
  }, [enabled, url, boundsAvailable]);

  // Mirror `hidden` onto the native surface. Runs on `ready` too, so a webview
  // created while an overlay is already open starts hidden rather than
  // flashing over the panel for a frame. Failures are LOGGED, never swallowed:
  // hide/show each need their own capability grant
  // (core:webview:allow-webview-hide / -show in capabilities/default.json) and
  // a missing grant rejects — the 0.7.1 F11 bug was exactly a silent catch
  // hiding a missing window grant, and a webview that silently fails to hide
  // reproduces the Market black screen this exists to fix.
  useEffect(() => {
    if (!ready) return;
    const wv = webviewRef.current;
    if (!wv) return;
    let cancelled = false;
    // Move first, then show, so the page never flashes at the tile's old spot.
    const reveal = async () => {
      const rect = measureRef.current?.();
      if (rect) await placeWebview(wv, rect);
      if (cancelled) return;
      reportShown(wv, true);
      await wv.show();
    };
    const conceal = async () => {
      await wv.hide();
      if (!cancelled) reportShown(wv, false);
    };
    (hidden ? conceal() : reveal()).catch((e: unknown) => {
      const msg = String(e);
      if (!msg.includes('not found')) {
        console.error(`[browserWebview] ${hidden ? 'hide' : 'show'} failed (missing capability?):`, msg);
      }
    });
    return () => { cancelled = true; };
  }, [hidden, ready]);

  // A live interface-scale change must re-run the reposition below even when
  // the measured CSS bounds happen to be unchanged — the LOGICAL rect they
  // map to has moved (0.9.7).
  const [zoomVersion, setZoomVersion] = useState(0);
  useEffect(() => {
    const bump = () => setZoomVersion((v) => v + 1);
    zoomListeners.add(bump);
    return () => { zoomListeners.delete(bump); };
  }, []);

  // Reposition / resize whenever bounds change. rAF-debounced so dragging the
  // tile in edit mode or a rapid window resize doesn't queue dozens of IPC
  // calls. We only fire when both a webview exists (`ready` is set after the
  // native handle is real — see Task 3) and bounds is non-null.
  useEffect(() => {
    if (!ready || !bounds) return;
    const wv = webviewRef.current;
    if (!wv) return;
    const raf = requestAnimationFrame(() => {
      // wv was captured at effect-run time and may have been closed before
      // this rAF fires (e.g., enabled flipped to false); placeWebview expects it.
      void placeWebview(wv, bounds);
    });
    return () => cancelAnimationFrame(raf);
  }, [bounds, ready, zoomVersion]);

  return { error };
}
