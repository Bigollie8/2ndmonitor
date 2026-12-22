import React, { useState } from 'react';
import { HFTile } from './tiles';
import { openLink } from '../phone/openLink';
import {
  type OnThisDayItem,
  type OnThisDayPayload,
  fetchOnThisDay,
} from '../state/onThisDay';
import { usePoll } from '../state/usePoll';
import { useLocalDay } from '../state/clock';
import { TileBody, TileEmpty } from './tileStates';
import type { Density } from '../types';

type Tab = 'events' | 'births' | 'deaths';
const TAB_LABELS: Record<Tab, string> = { events: 'Events', births: 'Births', deaths: 'Deaths' };
const TABS: Tab[] = ['events', 'births', 'deaths'];

const REFRESH_MS = 6 * 60 * 60 * 1000; // 6h; midnight refetches through the day dep

function OnThisDayTileImpl({ density, accent }: { density: Density; accent: string }) {
  const [tab, setTab] = useState<Tab>('events');
  const day = useLocalDay();
  const poll = usePoll<OnThisDayPayload>(
    async () => {
      const d = await fetchOnThisDay(day);
      if (d == null) throw new Error('fetch failed');
      return d;
    },
    REFRESH_MS,
    [day],
    'On this day',
  );
  const { data } = poll;

  const items: OnThisDayItem[] = data ? data[tab] : [];
  const headRight = (
    <span style={{
      fontSize: 11, color: 'var(--text-muted)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>{new Date(`${day}T12:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}</span>
  );

  return (
    <HFTile title="On this day" headRight={headRight} accent={accent} density={density} bodyPadding="none" style={{ height: '100%' }} source={{ id: poll.healthId, staleAfterMs: 24 * 60 * 60 * 1000 }}>
      <div style={{
        position: 'absolute', inset: 0,
        display: 'flex', flexDirection: 'column',
        overflow: 'hidden',
      }}>
        <div style={{
          display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.06)',
          flexShrink: 0,
        }}>
          {TABS.map((t) => {
            const active = t === tab;
            return (
              <button key={t} onClick={() => setTab(t)} style={{
                flex: 1, padding: '6px 0',
                background: active ? `${accent}10` : 'transparent',
                border: 'none',
                borderBottom: active ? `2px solid ${accent}` : '2px solid transparent',
                color: active ? accent : 'rgba(255,255,255,0.55)',
                fontSize: 11, fontWeight: 600, letterSpacing: '.06em',
                textTransform: 'uppercase',
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                cursor: 'pointer',
              }}>{TAB_LABELS[t]}</button>
            );
          })}
        </div>
        <div style={{
          flex: 1, minHeight: 0, position: 'relative', overflowY: 'auto',
          padding: '6px calc(var(--tile-pad) / var(--tile-zoom))', zoom: 'var(--tile-zoom)',
        }}>
          <TileBody
            poll={poll}
            skeletonRows={5}
            errorLine="Can't reach Wikipedia."
            isEmpty={items.length === 0}
            empty={<TileEmpty icon="calendar-days" line="Nothing listed for today." />}
          >
          {items.map((it, i) => (
            <div
              key={i}
              onClick={() => { if (it.url) openLink(it.url); }}
              style={{
                padding: '5px 6px', fontSize: 11.5, lineHeight: 1.45,
                cursor: it.url ? 'pointer' : 'default',
                borderRadius: 4,
                color: 'rgba(255,255,255,0.85)',
              }}
            >
              <span style={{
                fontWeight: 700, color: accent,
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                marginRight: 8,
              }}>{formatYear(it.year)}</span>
              {it.text}
            </div>
          ))}
          </TileBody>
        </div>
      </div>
    </HFTile>
  );
}

function formatYear(year: number): string {
  if (year < 0) return `${-year} BC`;
  return year.toString();
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const OnThisDayTile = React.memo(OnThisDayTileImpl);
