import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { CatalogKind } from '../state/catalog';
import { previewCacheKey } from './previewCacheKey';
import { loadPreview, onPreviewRetry, peekPreview, previewRetryAt, releasePreview } from './previewCache';

// ─────────────────────────────────────────────────────────────────────────────
// Renders a bundle's published preview image on a catalog card — the `image`
// branch of previewSource.ts's four-way split (spec C §6). `CatalogCard`
// renders `fallback` on its own for the `glyph`/`placeholder`/`live`
// branches; this component only ever gets mounted for the `image` branch, and
// itself falls back to whatever `fallback` it was given until (and unless)
// the fetch resolves.
//
// The page never fetches the image itself — no `<img src="https://…">`, no
// `fetch()`. Bytes come from the `marketplace_fetch_preview` Tauri command,
// which fetches through the Rust client, caps the response, and sniffs the
// magic number; what reaches the DOM here is only the `data:` URL it returns.
// That is why there is no `img-src` marketplace origin in the CSP — this is
// the only path an image can reach the page by.
//
// The actual cache/in-flight-dedup DECISION lives in previewCache.ts (a pure
// module, node-testable without mounting React) — this component is just the
// effect that computes the key and applies the result.
// ─────────────────────────────────────────────────────────────────────────────

export function PreviewImage({
  id, version, kind, url, fallback, idx = 0,
}: {
  id: string;
  version: string;
  kind: CatalogKind;
  /** Which published asset (Market v2's `bundle_media` rows). Defaults to 0,
   *  which routes to the original `marketplace_fetch_preview` command so
   *  0.7.x-era behavior — and the server's legacy `preview` blob path — is
   *  byte-identical. Only `idx > 0` uses the media route. */
  idx?: number;
  /** Effective marketplace URL — pass `cfgUrl()` (state/marketplaceConfig.ts). */
  url: string;
  /** Shown until the fetch resolves, and for as long as it fails. Never a
   *  blank frame in between: initial render reads any already-cached answer
   *  synchronously, so a re-mounted (e.g. scrolled back into view) card with
   *  a cache hit never flashes the fallback before its image, and a cache
   *  miss shows the fallback immediately rather than nothing while the fetch
   *  is in flight. */
  fallback: ReactNode;
}) {
  const key = previewCacheKey(kind, id, version, idx, url);
  // Held with its key, so a version bump on a mounted card (React's key has no
  // version in it) can never show the old version's picture under the new one.
  const [loaded, setLoaded] = useState<{ key: string; url: string | null } | null>(null);
  const dataUrl = loaded?.key === key ? loaded.url : peekPreview(key) ?? null;
  const missing = dataUrl === null;

  // Fetch only while this frame is near the viewport. The catalog renders
  // every row it has, and before this gate opening it started the ENTIRE
  // catalog's downloads at once (the 2026-08-02 freeze report). It does not
  // latch: a frame that scrolls away before its turn gives it up.
  const [visible, setVisible] = useState(false);
  const frameRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = frameRef.current;
    if (!el || !missing) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const obs = new IntersectionObserver((entries) => {
      setVisible(entries[entries.length - 1].isIntersecting);
    }, { rootMargin: '200px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [missing]);

  // Bumped to ask again: failures were forgotten, or this one is old enough.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => (
    visible && missing ? onPreviewRetry(() => setAttempt((n) => n + 1)) : undefined
  ), [visible, missing]);

  useEffect(() => {
    if (!visible || typeof peekPreview(key) === 'string') return;
    let cancelled = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void loadPreview(key, async () => {
      const { invoke } = await import('@tauri-apps/api/core');
      // idx 0 keeps the original command deliberately: the server aliases
      // /preview to media index 0 AND falls back to the legacy blob there,
      // so routing 0 through the media route would lose every pre-Market-v2
      // bundle's image.
      return idx === 0
        ? invoke<string>('marketplace_fetch_preview', { url, id, version, kind })
        : invoke<string>('marketplace_fetch_media', { url, id, version, idx });
    }).then((result) => {
      settled = true;
      // Silent on failure by design (spec §9): a missing or unreachable
      // preview is not worth interrupting a user over.
      if (cancelled) return;
      setLoaded({ key, url: result });
      const retryAt = previewRetryAt(key);
      if (retryAt !== null) {
        timer = setTimeout(() => setAttempt((n) => n + 1), Math.max(0, retryAt - Date.now()));
      }
    });
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      // Only while still waiting: once answered, the key's next job, if there
      // is one, belongs to some other card.
      if (!settled) releasePreview(key);
    };
  }, [visible, key, kind, id, version, url, idx, attempt]);

  // Fade in only what was waited for: a picture already in memory is simply
  // there, or scrolling back up would flicker.
  const waited = loaded?.key === key;
  const fadeIn = useCallback((img: HTMLImageElement | null) => {
    if (!img || !waited || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    img.animate([{ opacity: 0 }, { opacity: 1 }], 150);
  }, [waited]);

  // The wrapper div exists to give the IntersectionObserver a real box to
  // watch (the fallback is an inline span centered by the PARENT's flex, so
  // it can't be observed directly). It fills the parent frame and re-centers
  // its content the same way every call-site's frame already does, so the
  // rendered result is visually identical to the pre-gate markup.
  return (
    <div
      ref={frameRef}
      style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      {dataUrl == null ? fallback : (
        <img
          ref={fadeIn}
          src={dataUrl}
          alt=""
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      )}
    </div>
  );
}
