// ─────────────────────────────────────────────────────────────────────────────
// What "use this" means for one catalog item, and what the button says.
//
// Pure module — no React, no Tauri — so it is node-testable. App owns doing it
// (it holds the layout and the visualizer mode); the Store and the Library own
// asking for it.
// ─────────────────────────────────────────────────────────────────────────────
import type { VizMode } from '../types';
import type { TileType } from './layout';
import type { TileEntry } from '../tiles/tileRegistry';
import { tileInstanceType, type CatalogItem } from './catalog';
import { bundleModeId } from './contentRegistry';

/** What the running dashboard has right now. */
export interface UseContext {
  vizMode: string;
  vizStyles: readonly { id: VizMode }[];
  tileCatalog: readonly TileEntry[];
  /** Tile types on the layout currently in view. */
  placed: readonly string[];
}

export type UsePlan =
  | { kind: 'viz'; label: string; mode: VizMode }
  | { kind: 'tile'; label: string; type: TileType; add: boolean }
  | { kind: 'preset'; label: string };

/** Null when there is nothing to offer: not installed, broken, or installed so
 *  recently that the dashboard has not picked it up yet. That last case is
 *  real. The dashboard learns of new content from a watcher event up to about
 *  a second after the install finishes, and using it before then would select
 *  a style, or place a tile, that does not exist yet. */
export function usePlanFor(item: CatalogItem, ctx: UseContext): UsePlan | null {
  if (!item.installed || item.removed || item.brokenReason !== null) return null;
  switch (item.kind) {
    case 'visualizer': {
      // A bundle runs under `bundle:<id>`; the two compiled-in engines keep
      // their bare id.
      const bundled = bundleModeId(item.id);
      const mode = ctx.vizStyles.find((s) => s.id === bundled || s.id === item.id)?.id;
      if (mode === undefined) return null;
      const showing = ctx.vizMode === mode && ctx.placed.includes('viz');
      return { kind: 'viz', label: showing ? 'Show on dashboard' : 'Use now', mode };
    }
    case 'tile': {
      const type = tileInstanceType(item);
      const entry = ctx.tileCatalog.find((e) => e.type === type);
      if (type === null || !entry) return null;
      const add = entry.meta.multiInstance || !ctx.placed.includes(type);
      return { kind: 'tile', label: add ? 'Add to dashboard' : 'Show on dashboard', type, add };
    }
    case 'preset':
      // MilkDrop itself can be hidden, and nothing else can play a preset.
      if (!ctx.vizStyles.some((s) => s.id === 'milkdrop')) return null;
      return { kind: 'preset', label: 'Use now' };
    default:
      return null;
  }
}
