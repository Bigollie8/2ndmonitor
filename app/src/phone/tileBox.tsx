// Sizing for tiles on the phone (Hub Remote).
//
// Desktop tiles are laid out for wide monitor rects. On a phone each tile sits
// in a card that is ~370px wide folded. Two mechanisms keep them readable:
//
// 1. `useTileBox()` — the card's live size. Tiles with a dedicated narrow
//    layout (NARROW_NATIVE) read it and switch layouts themselves. On the
//    desktop there is no provider, so it returns null and nothing changes.
// 2. Fit-to-width fallback — every other tile is laid out at MIN_LAYOUT_W and
//    scaled down to the card, so a dense desktop layout shrinks uniformly
//    instead of wrapping and colliding.
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TileType } from '../state/layout';

export interface TileBox { w: number; h: number }

/** Also provided by TileFrame, with the tile's size, while it is open large. */
export const TileBoxContext = createContext<TileBox | null>(null);

/** The phone card's size in CSS px. On the desktop, the size of a tile opened
 *  large, and null for every other tile. */
export function useTileBox(): TileBox | null {
  return useContext(TileBoxContext);
}

/** Below this card width a tile's narrow layout applies. */
export const NARROW_W = 520;
/** From this width a tile may use its large layout. */
export const LARGE_W = 700;
/** Fallback layout width for tiles without a narrow layout. */
export const MIN_LAYOUT_W = 440;

/** Tiles that lay themselves out for a phone card (read useTileBox). Built-in
 *  tiles already fluid at phone widths are listed too, so they are never scaled. */
export const NARROW_NATIVE: ReadonlySet<string> = new Set([
  'sysmon', 'clock', 'viz', 'spotify', 'musicPlayer', 'musicQueue', 'musicLyrics', 'mixer', 'notes',
]);

/** Scale for the fit-to-width fallback (1 = no scaling). Exported for tests. */
export function fitScale(type: TileType, cardW: number): number {
  if (NARROW_NATIVE.has(type) || cardW <= 0 || cardW >= MIN_LAYOUT_W) return 1;
  return cardW / MIN_LAYOUT_W;
}

export function PhoneTileBox({ type, children }: { type: TileType; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<TileBox>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = fitScale(type, box.w);
  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      {box.w > 0 && (
        <TileBoxContext.Provider value={box}>
          {scale === 1 ? (
            <div style={{ position: 'absolute', inset: 0 }}>{children}</div>
          ) : (
            <div style={{
              position: 'absolute', left: 0, top: 0,
              width: MIN_LAYOUT_W, height: box.h / scale,
              transform: `scale(${scale})`, transformOrigin: '0 0',
            }}>{children}</div>
          )}
        </TileBoxContext.Provider>
      )}
    </div>
  );
}
