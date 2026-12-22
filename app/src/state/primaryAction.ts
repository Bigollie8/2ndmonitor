// ─────────────────────────────────────────────────────────────────────────────
// The buttons on an item's store page, in order. The first is the main one.
//
// Pure module — no React, no Tauri — so the priority is node-testable. The
// order is the point: an installed item with an update used to say only
// "Installed", because "installed" was checked before "has an update".
// ─────────────────────────────────────────────────────────────────────────────
import type { CatalogItem } from './catalog';
import { isCompatible } from './appCompat';

export type DetailAction =
  | { kind: 'working'; label: string }
  | { kind: 'blocked'; label: string }
  | { kind: 'install' | 'update' | 'setup' | 'use' | 'library'; label: string };

export function detailActionsFor(item: CatalogItem, args: {
  appVersion: string;
  /** This item's own install or update is running. */
  busy: boolean;
  /** Just installed, and the dashboard has not caught up yet. */
  settling: boolean;
  /** From `usePlanFor`; null when there is nothing to use yet. */
  useLabel: string | null;
}): DetailAction[] {
  const { appVersion, busy, settling, useLabel } = args;
  // A layout is never "installed": it becomes a new profile, any number of times.
  const isLayout = item.kind === 'layout';
  if (busy) {
    if (isLayout) return [{ kind: 'working', label: 'Loading' }];
    return [{ kind: 'working', label: item.installed ? 'Updating' : 'Installing' }];
  }
  // Checked before install is offered: letting someone press Install and then
  // failing at runtime is the confusing path `minAppVersion` exists to prevent.
  const compatible = isCompatible(item.minAppVersion, appVersion);
  if (!item.installed) {
    return compatible
      ? [{ kind: 'install', label: isLayout ? 'Add as a new profile' : 'Install' }]
      : [{ kind: 'blocked', label: `Requires ${item.minAppVersion}` }];
  }
  const out: DetailAction[] = [];
  if (item.updateAvailable && compatible) {
    out.push({ kind: 'update', label: `Update to v${item.availableVersion}` });
  }
  // A tile with no credential would only show its own setup prompt once
  // placed, so setting it up leads.
  if (item.needsSetup) out.push({ kind: 'setup', label: 'Set up' });
  if (useLabel !== null) out.push({ kind: 'use', label: useLabel });
  else if (settling) out.push({ kind: 'working', label: 'Almost ready' });
  if (out.length < 2) out.push({ kind: 'library', label: 'Open in Library' });
  return out.slice(0, 2);
}
