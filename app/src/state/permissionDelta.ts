// ─────────────────────────────────────────────────────────────────────────────
// What an update asks for that the user has not already agreed to.
//
// Pure module — no React, no Tauri — so it is node-testable.
//
// Permissions are compared as RAW STRINGS on purpose: `net:a.com` becoming
// `net:b.com` is a new permission, not a changed one, because a tile's saved
// credential follows it to the new host.
// ─────────────────────────────────────────────────────────────────────────────
import type { CatalogItem, IndexBundle } from './catalog';
import { isCompatible } from './appCompat';

export interface PermissionDelta {
  /** Permissions in the new version that were never approved. */
  added: string[];
  /** Plain warning when a tile that holds a credential gains a host. */
  warning: string | null;
}

/** `installed` is null/undefined when what is on disk could not be read. That
 *  is treated as "nothing was approved", so the user is asked about all of it. */
export function permissionDelta(
  installed: string[] | null | undefined,
  next: string[],
): PermissionDelta {
  const had = new Set(installed ?? []);
  const added = [...new Set(next)].filter((p) => !had.has(p));
  const newHosts = added.filter((p) => p.startsWith('net:')).map((p) => p.slice(4));
  // Only a credential the user may ALREADY have saved is worth the warning; a
  // secret arriving in the same update is listed in `added` in its own right.
  const holdsSecret = next.some((p) => p.startsWith('secret:') && had.has(p));
  const warning = newHosts.length > 0 && holdsSecret
    ? `It already holds a credential you saved, and could send it to ${newHosts.join(', ')}.`
    : null;
  return { added, warning };
}

/** What a bundle may do at runtime: declared in its manifest AND approved at
 *  install. `approved` is null for a hand-authored draft or an install made
 *  before approvals were recorded; the manifest stands alone for those. */
export function effectivePermissions(
  declared: string[],
  approved: string[] | null | undefined,
): string[] {
  if (approved == null) return declared;
  return declared.filter((p) => approved.includes(p));
}

export interface UpdateEntry {
  item: CatalogItem;
  bundle: IndexBundle;
  delta: PermissionDelta;
}

/** Splits pending updates into those that change nothing the user agreed to
 *  and those that need asking. Items this app version cannot run, and items
 *  the index no longer carries, are in neither list. */
export function planUpdates(
  items: CatalogItem[],
  indexByKey: Map<string, IndexBundle>,
  appVersion: string,
): { quiet: UpdateEntry[]; needsOk: UpdateEntry[] } {
  const quiet: UpdateEntry[] = [];
  const needsOk: UpdateEntry[] = [];
  for (const item of items) {
    if (item.removed || !item.updateAvailable) continue;
    if (!isCompatible(item.minAppVersion, appVersion)) continue;
    const bundle = indexByKey.get(item.key);
    if (!bundle) continue;
    const delta = permissionDelta(item.installedPermissions, bundle.permissions);
    (delta.added.length === 0 ? quiet : needsOk).push({ item, bundle, delta });
  }
  return { quiet, needsOk };
}
