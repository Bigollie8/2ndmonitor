// ─────────────────────────────────────────────────────────────────────────────
// Getting the signed marketplace index: live, or the verified copy on disk.
//
// Outside useCatalogData because the background update check needs the same
// two reads without mounting a catalog.
// ─────────────────────────────────────────────────────────────────────────────
import type { IndexBundle } from './catalog';
import { cfgUrl, cfgPubkeys } from './marketplaceConfig';
import { readCachedIndex, readCachedEtag, writeCachedIndex, clearCachedIndex } from './indexCache';

/** Why there is no live index. The names are `IndexErrorKind` in
 *  marketplace.rs. */
export type IndexFailure = 'unreachable' | 'http' | 'signature' | 'malformed';

/** Reads what the native side threw. Anything unrecognised counts as
 *  unreachable: that is the one with a Retry button. */
export function indexFailureOf(error: unknown): IndexFailure {
  const kind = (error as { kind?: unknown } | null)?.kind;
  return kind === 'http' || kind === 'signature' || kind === 'malformed' ? kind : 'unreachable';
}

/** What to tell the user, and whether trying again could help. A key the app
 *  does not know stays unknown however often it is asked. */
export function describeFailure(failure: IndexFailure, officialServer: boolean): {
  text: string;
  action: 'retry' | 'update' | null;
} {
  switch (failure) {
    case 'signature':
      return officialServer
        ? { text: 'This version of the app does not recognise the marketplace key. Update the app.', action: 'update' }
        : { text: 'The signing key saved in Settings > Marketplace does not match this server.', action: null };
    case 'http':
      return { text: 'The marketplace is having trouble right now.', action: 'retry' };
    case 'malformed':
      return { text: 'The marketplace sent something this app cannot read.', action: 'retry' };
    default:
      return { text: 'The marketplace could not be reached.', action: 'retry' };
  }
}

export type LiveIndex =
  | { ok: true; bundles: IndexBundle[] }
  | { ok: false; failure: IndexFailure };

type IndexAnswer =
  | { notModified: true }
  | { notModified?: undefined; body: string; value: { bundles: IndexBundle[] }; etag: string | null };

/** A good answer is cached on the way through. When the server says the cached
 *  copy is still current, that copy is the answer. */
export async function fetchLiveIndex(): Promise<LiveIndex> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const url = cfgUrl();
    const ask = (etag: string | null) => invoke<IndexAnswer>(
      'marketplace_fetch_index_body', { url, pubkeys: cfgPubkeys(), etag },
    );
    let res = await ask(readCachedEtag(url));
    if (res.notModified) {
      const bundles = await readVerifiedCache();
      if (bundles) return { ok: true, bundles };
      // The copy did not verify and is gone, so fetch a whole one.
      res = await ask(null);
      if (res.notModified) return { ok: false, failure: 'malformed' };
    }
    writeCachedIndex(res.body, url, res.etag);
    return { ok: true, bundles: res.value.bundles ?? [] };
  } catch (e) {
    return { ok: false, failure: indexFailureOf(e) };
  }
}

/** The last good index, signature re-checked by Rust before it is trusted. */
export async function readVerifiedCache(): Promise<IndexBundle[] | null> {
  const cached = readCachedIndex(cfgUrl());
  if (!cached) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const value = await invoke<{ bundles: IndexBundle[] }>(
      'marketplace_verify_index_body', { body: cached, pubkeys: cfgPubkeys() },
    );
    return value.bundles ?? [];
  } catch {
    // A cached body that no longer verifies is worse than none: the key
    // rotated, or something tampered with localStorage. Drop it, unless a live
    // fetch running alongside has already replaced it with a good one.
    if (readCachedIndex(cfgUrl()) === cached) clearCachedIndex(cfgUrl());
    return null;
  }
}

/** Does `live` hold anything `shown` does not: a new item, a new version, or
 *  something withdrawn? Install counts alone do not count. They change on
 *  nearly every fetch, and announcing them would make the notice noise. */
export function indexHasNews(shown: IndexBundle[], live: IndexBundle[]): boolean {
  const id = (b: IndexBundle) => `${b.kind}:${b.id}@${b.version}`;
  const a = new Set(shown.map(id));
  const b = new Set(live.map(id));
  return a.size !== b.size || [...b].some((k) => !a.has(k));
}
