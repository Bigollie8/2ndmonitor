/** The tile being dragged or resized right now, for the edit overlay. Kept out
 *  of App's state on purpose: a pointer move must not re-render the tiles. */
import type { Rect } from './layout';
import type { Guide } from './snapping';

export interface TileGesture {
  kind: 'move' | 'resize';
  rect: Rect;
  guides: Guide[];
  /** Pointer position in canvas px. */
  pointer: { x: number; y: number };
}

let current: TileGesture | null = null;
const listeners = new Set<() => void>();

export function getTileGesture(): TileGesture | null { return current; }

export function setTileGesture(next: TileGesture | null): void {
  if (next === current) return;
  current = next;
  for (const l of [...listeners]) l();
}

export function subscribeTileGesture(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
