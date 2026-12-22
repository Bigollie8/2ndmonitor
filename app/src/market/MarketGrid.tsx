import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import type { CatalogItem } from '../state/catalog';
import type { SpectrumState } from '../state/tauri';
import { gridWindowFor } from '../state/gridWindow';
import { PREVIEW_STAGE } from '../components/previewSource';
import { MarketCard } from './MarketCard';

const GAP = 12;
const PAD_X = 18;
/** Everything in a card but its preview: padding, borders, the inner gaps, the
 *  name, the clamped two-line summary, badges and footer. A few px generous,
 *  so a second line of badges fits in the gap below instead of overlapping. */
const CARD_TEXT_HEIGHT = 140;

/** The height every row is given, from the column width. Not measured (a
 *  measured height changes as badges wrap, and a drifting row height is what
 *  makes a virtualized list stutter) and not one constant either: the preview
 *  grows with the card, and rows shorter than the arithmetic assumed made the
 *  scroll position mean a different card before and after a resize. */
export const rowHeightFor = (columnWidth: number): number =>
  Math.round((columnWidth - 22) * PREVIEW_STAGE.height / PREVIEW_STAGE.width) + CARD_TEXT_HEIGHT;

/** The windowed card grid.
 *
 *  `padTop` and `padBottom` spacers stand in for the rows outside the window,
 *  so the scrollbar reflects the full list — see gridWindow.ts's invariant
 *  test, which is what keeps the bar from jumping. */
export function MarketGrid({
  items, cardMin, accent, accent2, spectrumRef, appVersion, glyphOf,
  selectedIndex, onColumns, onOpen,
}: {
  items: CatalogItem[];
  cardMin: number;
  accent: string;
  accent2: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
  appVersion: string;
  glyphOf: (item: CatalogItem) => string | null;
  /** Unused: the open item is `selectedIndex` here, so arrow keys and the pane
   *  share one highlight. Accepted because every body gets the same card props. */
  openKey?: string | null;
  /** Keyboard selection, owned by MarketView. `-1` for none. */
  selectedIndex: number;
  /** Reports the column count back up so arrow navigation uses the SAME
   *  value the window computed — two independently-derived column counts is
   *  how a selection and its layout drift apart. */
  onColumns: (n: number) => void;
  onOpen: (item: CatalogItem) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Columns first: the row height depends on them, and `gridWindowFor` takes a
  // row height. Same inputs, so its own answer cannot differ.
  const containerWidth = (size.width || 1000) - PAD_X * 2;
  const columns = Math.max(1, Math.floor((containerWidth + GAP) / (cardMin + GAP)));
  const rowHeight = rowHeightFor((containerWidth - GAP * (columns - 1)) / columns);
  const win = gridWindowFor({
    total: items.length,
    scrollTop,
    viewportHeight: size.height || 600,
    containerWidth,
    cardMin,
    rowHeight,
    gap: GAP,
  });

  useEffect(() => { onColumns(win.columns); }, [win.columns, onColumns]);

  // Keep the selected card on screen, scrolling the minimum needed so arrowing
  // across a row does not yank the viewport. By arithmetic rather than from the
  // element: opening or closing the detail pane changes the column count, which
  // can move the card many rows, outside the window that is rendered.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || selectedIndex < 0 || size.height === 0) return;
    const top = Math.floor(selectedIndex / win.columns) * (rowHeight + GAP);
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + size.height) el.scrollTop = top + rowHeight - size.height + GAP;
  }, [selectedIndex, win.columns, rowHeight, size.height]);

  const slice = win.lastIndex < 0 ? [] : items.slice(win.firstIndex, win.lastIndex + 1);

  return (
    <div
      ref={scrollRef}
      data-market-scroll
      onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: `0 ${PAD_X}px 18px` }}
    >
      <div style={{ height: win.padTop }} />
      <div style={{
        display: 'grid', gap: GAP,
        gridTemplateColumns: `repeat(${win.columns}, minmax(0, 1fr))`,
        gridAutoRows: rowHeight,
      }}>
        {slice.map((item, i) => {
          const index = win.firstIndex + i;
          const isSelected = index === selectedIndex;
          return (
            <div key={item.key}>
              <MarketCard
                item={item}
                accent={accent}
                accent2={accent2}
                spectrumRef={spectrumRef}
                appVersion={appVersion}
                glyph={glyphOf(item)}
                selected={isSelected}
                onOpen={() => onOpen(item)}
              />
            </div>
          );
        })}
      </div>
      <div style={{ height: win.padBottom }} />
    </div>
  );
}
