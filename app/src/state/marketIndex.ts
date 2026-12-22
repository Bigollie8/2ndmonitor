// ─────────────────────────────────────────────────────────────────────────────
// Getting the signed marketplace index: live, or the verified copy on disk.
//
// Outside useCatalogData because the background update check needs the same
// two reads without mounting a catalog.
// ─────────────────────────────────────────────────────────────────────────────
import type { IndexBundle } from './catalog';
import { cfgUrl, cfgPubkey } from './marketplaceConfig';
import { readCachedIndex, writeCachedIndex, clearCachedIndex } from './indexCache';

/** Null on any failure. A good answer is cached on the way through. */
export async function fetchLiveIndex(): Promise<IndexBundle[] | null> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<{ body: string; value: { bundles: IndexBundle[] } }>(
      'marketplace_fetch_index_body', { url: cfgUrl(), pubkey: cfgPubkey() },
    );
    writeCachedIndex(res.body, cfgUrl());
    return res.value.bundles ?? [];
  } catch {
    return null;
  }
}

/** The last good index, signature re-checked by Rust before it is trusted. */
export async function readVerifiedCache(): Promise<IndexBundle[] | null> {
  const cached = readCachedIndex(cfgUrl());
  if (!cached) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const value = await invoke<{ bundles: IndexBundle[] }>(
      'marketplace_verify_index_body', { body: cached, pubkey: cfgPubkey() },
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
