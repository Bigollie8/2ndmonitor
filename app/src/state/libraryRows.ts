// ─────────────────────────────────────────────────────────────────────────────
// What the Library offers for one installed item, and what to call it.
//
// Pure module — no React, no Tauri — so it is node-testable.
//
// The labelling half exists because the old catalog lied slightly: every item
// showed "Remove", but `planRemoval` (state/catalog.ts) only actually
// uninstalls when `installedVersion` is set. For a compiled-in first-party
// tile it just writes a tombstone — the tile stays on disk and keeps
// shipping. "Hide" is what that button does.
// ─────────────────────────────────────────────────────────────────────────────
import type { CatalogItem } from './catalog';
import type { TileEntry } from '../tiles/tileRegistry';
import { TILE_CATEGORY_LABELS } from './tileMeta';
import { EMPTY_FACETS, type Facets } from './catalogFilter';
import { isCompatible } from './appCompat';

export type RowAction = 'add' | 'use' | 'setup' | 'update' | 'remove' | 'hide' | 'restore';

export interface RowPlan {
  /** In display order. The most blocking action leads. */
  actions: RowAction[];
  removeLabel: 'Remove' | 'Hide';
  /** Non-null when the running app is below the item's declared floor. */
  incompatibleNote: string | null;
}

export type LibrarySection = 'installed' | 'updates' | 'needs-setup' | 'removed';

export function sectionFacets(section: LibrarySection): Facets {
  switch (section) {
    case 'installed': return { ...EMPTY_FACETS, installed: true };
    case 'updates': return { ...EMPTY_FACETS, updates: true };
    case 'needs-setup': return { ...EMPTY_FACETS, needsSetup: true };
    case 'removed': return { ...EMPTY_FACETS, removed: true };
  }
}

export function rowPlanFor(item: CatalogItem, appVersion: string): RowPlan {
  // A removed item's row is a recovery surface and nothing else — every other
  // action would describe a state the row is not in.
  if (item.removed) {
    return { actions: ['restore'], removeLabel: 'Remove', incompatibleNote: null };
  }

  const compatible = isCompatible(item.minAppVersion, appVersion);
  const incompatibleNote = compatible ? null : `Requires app ${item.minAppVersion}`;

  // A first-party built-in ships compiled in: there is no folder to delete,
  // so removal is only ever a tombstone. See planRemoval's uninstall gate.
  const isBuiltIn = item.source === 'first-party' || item.installedVersion == null;
  const removeLabel: 'Remove' | 'Hide' = isBuiltIn ? 'Hide' : 'Remove';

  const actions: RowAction[] = [];
  if (item.needsSetup) actions.push('setup');
  if (item.updateAvailable && compatible) actions.push('update');
  // Only a tile has a dashboard instance to place. A broken one is excluded:
  // placing it would draw an error frame the user then has to remove again.
  if (item.kind === 'tile' && item.brokenReason === null) actions.push('add');
  // The other two kinds are not placed, they are switched to.
  if ((item.kind === 'visualizer' || item.kind === 'preset') && item.brokenReason === null) actions.push('use');
  actions.push(isBuiltIn ? 'hide' : 'remove');

  // 'setup' and 'update' lead; 'add' or 'use' sits before the destructive action.
  const order: RowAction[] = ['setup', 'update', 'add', 'use', 'remove', 'hide'];
  actions.sort((a, b) => order.indexOf(a) - order.indexOf(b));

  return { actions, removeLabel, incompatibleNote };
}

/** How many of this tile are on the layout in view, and whether another may
 *  join them. A tile the dashboard has not listed yet counts as single. */
export function placementOf(
  type: string, placed: readonly string[], catalog: readonly { type: TileEntry['type']; meta: Pick<TileEntry['meta'], 'multiInstance'> }[],
): { count: number; canAdd: boolean } {
  const count = placed.filter((p) => p === type).length;
  return { count, canAdd: count === 0 || catalog.find((e) => e.type === type)?.meta.multiInstance === true };
}

/** Tiles under their category headings; anything without a known one is last. */
export function groupTiles(items: readonly CatalogItem[]): { title: string; items: CatalogItem[] }[] {
  const known = Object.keys(TILE_CATEGORY_LABELS);
  return [
    ...Object.entries(TILE_CATEGORY_LABELS).map(([id, title]) => ({ title, items: items.filter((i) => i.category === id) })),
    { title: 'Other', items: items.filter((i) => !known.includes(i.category)) },
  ].filter((g) => g.items.length > 0);
}
