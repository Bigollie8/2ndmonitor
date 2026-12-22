// Phone layout model (Hub Remote). The desktop places tiles as free-form
// fractional rects on a monitor; a phone instead keeps an ordered list of
// tiles, each Small (half width), Medium (full width) or Large (full width,
// tall), that flows down a scrolling page. One list serves every screen
// shape: a narrow phone / folded iPhone Duo shows one column; a wide screen
// (unfolded Duo, landscape) shows two halves split at the fold so no tile
// sits on the crease. Pure module — unit-tested in phoneLayout.test.ts.
import type { TileInstance, TileType } from '../state/layout';

export type PhoneTileSize = 's' | 'm' | 'l';

export interface PhoneTile {
  instanceId: string;
  type: TileType;
  size: PhoneTileSize;
  config?: Record<string, unknown>;
  name?: string;
}

export interface PhoneLayout {
  tiles: PhoneTile[];
}

export const SIZE_LABELS: Record<PhoneTileSize, string> = { s: 'S', m: 'M', l: 'L' };

/** Row unit in CSS px. S = 1 col × 1 row, M = 2 cols × 1 row, L = 2 cols × 2 rows. */
export const ROW_PX = 176;

/** Width at which the page splits into two halves (unfolded Duo, landscape, tablets). */
export const SPLIT_MIN_WIDTH = 600;

/** What each tile looks best at on a phone when first added. Desktop tiles
 *  were designed for at least 200px of width, and a Small tile on a folded
 *  phone is ~180px, so nothing starts Small; it stays a choice per tile.
 *  Large is for tiles whose controls sit below a tall body. */
const LARGE: ReadonlySet<string> = new Set([
  'viz', 'spotify', 'musicPlayer', 'musicQueue', 'musicLyrics', 'mixer', 'notes', 'claude', 'sysmon', 'clock',
  'weatherRadar', 'news', 'streamChat', 'homeAssistant', 'lightning', 'aircraft',
]);

export function defaultSize(type: TileType): PhoneTileSize {
  return LARGE.has(type) ? 'l' : 'm';
}

/** Relative height of a tile within one half (two S tiles share a row). */
export function weight(size: PhoneTileSize): number {
  return size === 's' ? 0.5 : size === 'm' ? 1 : 2;
}

/** A phone list from a profile that has none yet: the portrait layout's
 *  tiles in reading order (top-to-bottom, left-to-right), at default sizes. */
export function fromInstances(instances: TileInstance[]): PhoneTile[] {
  return [...instances]
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
    .map((t) => ({
      instanceId: t.instanceId,
      type: t.type,
      size: defaultSize(t.type),
      ...(t.config ? { config: t.config } : {}),
      ...(t.name ? { name: t.name } : {}),
    }));
}

/** Split the list into the two halves of a wide screen, keeping the reading
 *  order: each tile goes to whichever half is shorter so far (ties go left). */
export function splitHalves(tiles: PhoneTile[]): [PhoneTile[], PhoneTile[]] {
  const left: PhoneTile[] = [];
  const right: PhoneTile[] = [];
  let lh = 0, rh = 0;
  for (const t of tiles) {
    if (lh <= rh) { left.push(t); lh += weight(t.size); }
    else { right.push(t); rh += weight(t.size); }
  }
  return [left, right];
}

export function moveTile(tiles: PhoneTile[], from: number, to: number): PhoneTile[] {
  if (from === to || from < 0 || from >= tiles.length) return tiles;
  const next = [...tiles];
  const [t] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, t!);
  return next;
}

export function setTileSize(tiles: PhoneTile[], instanceId: string, size: PhoneTileSize): PhoneTile[] {
  return tiles.map((t) => (t.instanceId === instanceId ? { ...t, size } : t));
}

export function setTileConfig(tiles: PhoneTile[], instanceId: string, config: Record<string, unknown>): PhoneTile[] {
  return tiles.map((t) => (t.instanceId === instanceId ? { ...t, config } : t));
}

/** Tiles whose settings only appear while the tile is being edited, so the
 *  phone's edit mode offers to open them. The others need no setup or keep
 *  their controls on the tile. */
const CONFIGURABLE: ReadonlySet<string> = new Set([
  'streamDeck', 'stocks', 'tides', 'streamChat', 'energy', 'homeAssistant', 'pomodoro', 'lawsOfPower',
]);

export function isConfigurable(type: TileType): boolean {
  return CONFIGURABLE.has(type) || type.startsWith('bundle:');
}

export function removeTile(tiles: PhoneTile[], instanceId: string): PhoneTile[] {
  return tiles.filter((t) => t.instanceId !== instanceId);
}

export function addTile(tiles: PhoneTile[], tile: Omit<PhoneTile, 'size'> & { size?: PhoneTileSize }): PhoneTile[] {
  return [...tiles, { ...tile, size: tile.size ?? defaultSize(tile.type) }];
}

/** The phone has a hinge gap only on dual-screen devices (Viewport Segments API). */
export function hingeGapPx(segments: { left: number; right: number; top: number; bottom: number }[] | null | undefined): number {
  if (!segments || segments.length !== 2) return 0;
  const [a, b] = segments as [typeof segments[0], typeof segments[0]];
  if (Math.abs(a.top - b.top) > 1) return 0; // stacked, not side by side
  return Math.max(0, Math.round(b.left - a.right));
}
