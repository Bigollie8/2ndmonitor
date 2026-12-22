import React from 'react';
import { HFTile } from './tiles';
import { YAHOO_CREDIT } from '../state/dataSources';
import { fetchStockQuotes, mergeQuotes } from '../state/stocks';
import { goldPricing, GOLD_SYMBOL } from '../state/gold';
import { usePoll } from '../state/usePoll';
import { TileBody, TileEmpty } from './tileStates';
import type { Density } from '../types';

const REFRESH_MS = 60 * 1000; // same cadence as the Stocks tile

const MONO = '"JetBrains Mono", ui-monospace, monospace';

export interface GoldTileProps {
  density: Density;
  accent: string;
}

/** Gold in both units the reporter asked for — USD per troy ounce straight
 *  from the quote, USD per gram derived (see state/gold.ts). The quote is the
 *  front-month future, which trades close to spot but is not spot. Rides the existing Yahoo proxy. */
function GoldTileImpl({ density, accent }: GoldTileProps) {
  const poll = usePoll(
    // One symbol, so a passing failure always throws and keeps the last price.
    async () => mergeQuotes([], await fetchStockQuotes([GOLD_SYMBOL])),
    REFRESH_MS,
    [],
    'Gold',
  );
  const quote = poll.data?.find((q) => q.symbol === GOLD_SYMBOL) ?? poll.data?.[0];
  const gold = goldPricing(quote);

  const changeColor = gold?.changePct == null ? 'var(--text-muted)'
    : gold.changePct > 0 ? '#22c55e' : (gold.changePct < 0 ? '#ef4444' : 'rgba(255,255,255,0.7)');

  const headRight = (
    <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: MONO }}>
      Gold futures · USD
    </span>
  );

  return (
    <HFTile credit={YAHOO_CREDIT} title="Gold" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }} source={{ id: poll.healthId }}>
      <div style={{
        position: 'absolute', inset: 0, padding: 12,
        display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 8,
      }}>
        <TileBody
          poll={poll}
          skeletonRows={2}
          errorLine="Can't reach the quote service."
          isEmpty={!gold}
          empty={<TileEmpty icon="◉" line="No gold price available right now." />}
        >
          {gold && (
          <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <span style={{
                fontSize: 30, fontWeight: 700, color: '#fff', lineHeight: 1,
                fontFamily: 'var(--font-display, "JetBrains Mono", ui-monospace, monospace)',
                letterSpacing: '-0.02em',
              }}>${gold.perOz.toFixed(2)}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: MONO }}>/ oz t</span>
              <span style={{ marginLeft: 'auto', fontSize: 11.5, fontWeight: 600, color: changeColor, fontFamily: MONO }}>
                {gold.changePct == null ? '' : `${gold.changePct >= 0 ? '+' : ''}${gold.changePct.toFixed(2)}%`}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <span style={{
                fontSize: 20, fontWeight: 600, color: 'rgba(255,255,255,0.85)', lineHeight: 1,
                fontFamily: MONO, letterSpacing: '-0.01em',
              }}>${gold.perGram.toFixed(2)}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: MONO }}>/ gram</span>
            </div>
          </>
          )}
        </TileBody>
      </div>
    </HFTile>
  );
}

export const GoldTile = React.memo(GoldTileImpl);
