import type { MutableRefObject } from 'react';
import type { CatalogItem } from '../state/catalog';
import type { SpectrumState } from '../state/tauri';
import type { Shelf } from '../state/catalogShelves';
import { MarketCard } from './MarketCard';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** One horizontally scrolling row of the Discover home.
 *
 *  "see all" dispatches the shelf's OWN declared `{facets, sort}` rather than
 *  a re-derived guess, so a shelf and the grid it opens cannot disagree about
 *  what they contain. */
export function MarketShelf({
  shelf, accent, accent2, spectrumRef, appVersion, glyphOf, openKey, cardMin, action, onSeeAll, onOpen,
}: {
  shelf: Shelf;
  accent: string;
  accent2: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
  appVersion: string;
  glyphOf: (item: CatalogItem) => string | null;
  /** The item open in the detail pane, highlighted here. */
  openKey?: string | null;
  cardMin: number;
  /** A button for the whole shelf, e.g. "Update all". */
  action?: { label: string; disabled: boolean; onClick: () => void };
  onSeeAll: () => void;
  onOpen: (item: CatalogItem) => void;
}) {
  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'rgba(255,255,255,0.85)' }}>
          {shelf.title}
        </span>
        <span style={{ fontSize: 9.5, fontFamily: MONO, color: 'rgba(255,255,255,0.3)' }}>
          {shelf.items.length}
        </span>
        <div style={{ flex: 1 }} />
        {action && (
          <button
            onClick={action.onClick}
            disabled={action.disabled}
            style={{
              padding: '3px 10px', fontSize: 10.5, fontWeight: 600, borderRadius: 5,
              background: `${accent}22`, color: accent, border: `1px solid ${accent}44`,
              cursor: action.disabled ? 'not-allowed' : 'pointer', opacity: action.disabled ? 0.55 : 1,
            }}
          >{action.label}</button>
        )}
        <button
          onClick={onSeeAll}
          style={{
            background: 'transparent', border: 'none', cursor: 'pointer',
            color: accent, fontSize: 11, fontWeight: 600, padding: 0,
          }}
        >see all ›</button>
      </div>
      <div style={{
        display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 6,
        scrollbarWidth: 'thin',
      }}>
        {shelf.items.map((item) => (
          <div key={item.key} style={{ width: cardMin, flexShrink: 0 }}>
            <MarketCard
              item={item}
              accent={accent}
              accent2={accent2}
              spectrumRef={spectrumRef}
              appVersion={appVersion}
              glyph={glyphOf(item)}
              selected={openKey === item.key}
              onOpen={() => onOpen(item)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
