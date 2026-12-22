import React, { useMemo } from 'react';
import { HFTile } from './tiles';
import {
  type Headline, type NewsCategory, type NewsRegion,
  NEWS_CATEGORIES, NEWS_REGIONS, fetchNewsHeadlines, parseNewsConfig, headlineAge, sourceBadge,
} from '../state/news';
import { usePoll } from '../state/usePoll';
import { useNow } from '../state/clock';
import { TileBody, TileEmpty } from './tileStates';
import { openLink } from '../phone/openLink';
import type { Density } from '../types';

/** RSS is cached hard by both publishers; 10 minutes is polite and plenty. */
const REFRESH_MS = 10 * 60 * 1000;

const MONO = '"JetBrains Mono", ui-monospace, monospace';

export interface NewsTileProps {
  instanceId: string;
  density: Density;
  accent: string;
  editing: boolean;
  config: Record<string, unknown> | undefined;
  setConfig: (next: Record<string, unknown>) => void;
}

function NewsTileImpl({ density, accent, editing, config, setConfig }: NewsTileProps) {
  const parsed = useMemo(() => parseNewsConfig(config), [config]);
  const poll = usePoll(
    () => fetchNewsHeadlines(parsed.category, parsed.region),
    REFRESH_MS,
    [parsed.category, parsed.region],
    'News',
  );
  const headlines: Headline[] = poll.data?.headlines ?? [];
  const now = useNow(60_000);

  const setCategory = (category: NewsCategory) => {
    // Spread the existing blob — instance.config is shared storage, and
    // clobbering unknown keys is the bug class parseRadarConfig documents.
    setConfig({ ...(config ?? {}), category });
  };

  const label = NEWS_CATEGORIES.find((c) => c.id === parsed.category)?.label ?? 'News';
  const regionDef = NEWS_REGIONS.find((r) => r.id === parsed.region) ?? NEWS_REGIONS[0];
  const setRegion = (region: NewsRegion) => setConfig({ ...(config ?? {}), region });

  // Region picker (0.9.14) replaces the hardcoded "BBC · Guardian" label;
  // the publisher list is derived from the selected region.
  const headRight = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: MONO }}>
        {regionDef.publishers.join(' · ')}
      </span>
      <div style={{ display: 'flex', gap: 2 }}>
        {NEWS_REGIONS.map((r) => {
          const on = r.id === parsed.region;
          return (
            <button
              key={r.id}
              onClick={() => setRegion(r.id)}
              data-no-drag
              title={`${r.label} publishers: ${r.publishers.join(', ')}`}
              style={{
                padding: '1px 6px', fontSize: 11, fontFamily: MONO, fontWeight: on ? 700 : 400,
                borderRadius: 'var(--control-radius, 4px)', cursor: 'pointer',
                background: on ? `${accent}22` : 'transparent',
                color: on ? accent : 'var(--text-muted)',
                border: `1px solid ${on ? `${accent}55` : 'rgba(255,255,255,0.1)'}`,
              }}
            >{r.label}</button>
          );
        })}
      </div>
    </div>
  );

  return (
    <HFTile title={`News · ${label}`} headRight={headRight} accent={accent} density={density} bodyPadding="none" style={{ height: '100%' }} source={{ id: poll.healthId }}>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {/* Category strip — always visible, not gated on edit mode: switching
            what you read is daily use, not layout configuration. */}
        <div style={{
          display: 'flex', gap: 4, padding: '6px var(--tile-pad)', flexWrap: 'wrap', flexShrink: 0,
          borderBottom: '1px solid rgba(255,255,255,0.05)',
        }}>
          {NEWS_CATEGORIES.map((c) => {
            const on = c.id === parsed.category;
            return (
              <button
                key={c.id}
                onClick={() => setCategory(c.id)}
                data-no-drag
                style={{
                  padding: '2px 8px', fontSize: 11, fontFamily: MONO, fontWeight: on ? 700 : 400,
                  borderRadius: 999, cursor: 'pointer',
                  background: on ? `${accent}22` : 'transparent',
                  color: on ? accent : 'var(--text-muted)',
                  border: `1px solid ${on ? `${accent}55` : 'rgba(255,255,255,0.1)'}`,
                }}
              >{c.label}</button>
            );
          })}
        </div>

        <div style={{ flex: 1, minHeight: 0, position: 'relative', overflowY: 'auto', padding: '4px 0', zoom: 'var(--tile-zoom)' }}>
          <TileBody
            poll={poll}
            skeletonRows={5}
            errorLine="Can't reach the news feeds."
            isEmpty={headlines.length === 0}
            empty={<TileEmpty icon="newspaper" line="No headlines right now." />}
          >
          {headlines.map((h, i) => {
            const age = headlineAge(h.published, now);
            return (
              <button
                key={`${h.link}-${i}`}
                onClick={() => { if (!editing) openLink(h.link); }}
                data-no-drag
                title={h.title}
                style={{
                  display: 'flex', alignItems: 'baseline', gap: 8, width: '100%',
                  padding: '5px calc(var(--tile-pad) / var(--tile-zoom))', background: 'transparent', border: 'none',
                  cursor: editing ? 'default' : 'pointer', textAlign: 'left',
                }}
              >
                <span style={{
                  fontSize: 11, fontFamily: MONO, fontWeight: 700, flexShrink: 0,
                  color: regionDef.publishers.indexOf(h.source as never) === 0 ? '#fca5a5' : accent, minWidth: 26,
                }}>{sourceBadge(h.source)}</span>
                <span style={{
                  fontSize: 11.5, color: 'rgba(255,255,255,0.85)', lineHeight: 1.4,
                  flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                  display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                }}>{h.title}</span>
                {age && (
                  <span style={{ fontSize: 11, fontFamily: MONO, color: 'var(--text-muted)', flexShrink: 0 }}>
                    {age}
                  </span>
                )}
              </button>
            );
          })}
          </TileBody>
        </div>
      </div>
    </HFTile>
  );
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const NewsTile = React.memo(NewsTileImpl);
