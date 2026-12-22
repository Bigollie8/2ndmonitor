// Undo for removals that reach further than the screen in front of you: hiding
// a tile strips it from every profile, and deleting a profile takes its
// layouts with it. Undo re-inserts only what was taken out, never a snapshot
// of everything — a snapshot would also roll back edits made since.
import type { Profile } from '../types';
import type { TileInstance, TileType } from './layout';
import type { PhoneTile } from '../phone/phoneLayout';

type Slot = 'landscape' | 'portrait' | 'phone';
export interface RemovedTile { profileId: string; slot: Slot; index: number; tile: TileInstance | PhoneTile }

const SLOTS: Slot[] = ['landscape', 'portrait', 'phone'];

/** How many profiles have at least one tile of this type, in any layout. */
export function profilesUsing(profiles: Profile[], type: TileType): number {
  return profiles.filter((p) => SLOTS.some((slot) => p[slot]?.tiles.some((t) => t.type === type))).length;
}

/** Remove every tile of `type` from every layout, remembering where each was. */
export function stripTileType(profiles: Profile[], type: TileType): { profiles: Profile[]; removed: RemovedTile[] } {
  const removed: RemovedTile[] = [];
  const next = profiles.map((p) => {
    const out = { ...p };
    for (const slot of SLOTS) {
      const tiles: (TileInstance | PhoneTile)[] | undefined = p[slot]?.tiles;
      if (!tiles?.some((t) => t.type === type)) continue;
      tiles.forEach((tile, index) => { if (tile.type === type) removed.push({ profileId: p.id, slot, index, tile }); });
      Object.assign(out, { [slot]: { ...p[slot], tiles: tiles.filter((t) => t.type !== type) } });
    }
    return out;
  });
  return { profiles: next, removed };
}

/** Put stripped tiles back where they were. Profiles or layouts that are gone
 *  are skipped, and a tile that is already present is left alone. */
export function reinsertTiles(profiles: Profile[], removed: RemovedTile[]): Profile[] {
  return profiles.map((p) => {
    const out = { ...p };
    for (const slot of SLOTS) {
      if (!p[slot]) continue;
      const tiles: (TileInstance | PhoneTile)[] = [...p[slot].tiles];
      for (const r of removed) {
        if (r.profileId !== p.id || r.slot !== slot || tiles.some((t) => t.instanceId === r.tile.instanceId)) continue;
        tiles.splice(Math.min(r.index, tiles.length), 0, r.tile);
      }
      if (tiles.length !== p[slot].tiles.length) Object.assign(out, { [slot]: { ...p[slot], tiles } });
    }
    return out;
  });
}

/** Put a deleted profile back at its old position. */
export function reinsertProfile(profiles: Profile[], profile: Profile, index: number): Profile[] {
  if (profiles.some((p) => p.id === profile.id)) return profiles;
  const next = [...profiles];
  next.splice(Math.min(index, next.length), 0, profile);
  return next;
}
