import React, { useEffect, useMemo, useRef, useState } from 'react';
import { HFTile } from './tiles';
import {
  type AuroraVisibility,
  type KpEntry,
  auroraVisibility,
  fetchKpForecast,
  fetchKpRecent,
  moonPhase,
  moonPhaseEmoji,
  peakKp,
  upcomingKp,
} from '../state/aurora';
import { usePoll } from '../state/usePoll';
import { TileBody } from './tileStates';
import type { Density, WeatherLocation } from '../types';

const KP_REFRESH_MS = 10 * 60 * 1000;
const TICK_MS = 60 * 1000;

const KP_COLOR = (kp: number): string => {
  if (kp >= 7) return '#ef4444'; // red — severe
  if (kp >= 5) return '#f97316'; // orange — storm (G1+)
  if (kp >= 4) return '#fbbf24'; // yellow — active
  return '#22d3ee';              // teal — quiet
};

const VIS_LABEL: Record<AuroraVisibility, string> = {
  unlikely: 'Not visible',
  horizon: 'Northern horizon',
  overhead: 'Overhead',
};

const VIS_COLOR: Record<AuroraVisibility, string> = {
  unlikely: 'rgba(255,255,255,0.45)',
  horizon: '#22d3ee',
  overhead: '#a78bfa',
};

export interface AuroraTileProps {
  density: Density;
  accent: string;
  location: WeatherLocation;
  hour12: boolean;
}

function AuroraTileImpl({ density, accent, location, hour12 }: AuroraTileProps) {
  const [, setTick] = useState(0);

  // Only the current reading is worth failing for: when the forecast alone is
  // down the last one is kept, and its past windows drop out by themselves.
  const lastForecastRef = useRef<KpEntry[]>([]);
  const poll = usePoll(
    async () => {
      const [r, f] = await Promise.allSettled([fetchKpRecent(), fetchKpForecast()]);
      if (r.status === 'rejected') throw r.reason;
      if (f.status === 'fulfilled') lastForecastRef.current = f.value;
      return { recent: r.value, forecast: lastForecastRef.current };
    },
    KP_REFRESH_MS,
    [],
    'Aurora',
  );
  const recent = poll.data?.recent ?? [];
  const forecast = poll.data?.forecast ?? [];

  // Re-render every minute (for moon phase + relative time labels)
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(id);
  }, []);

  const currentKp = recent.length > 0 ? recent[recent.length - 1]!.kp : null;
  const visibility = currentKp !== null ? auroraVisibility(currentKp, location.lat) : null;

  const now = new Date();
  const forecastBars = upcomingKp(forecast, now.getTime() / 1000); // next ~24 hours (8 × 3h)
  const peak = peakKp(forecastBars);
  const hourOf = (entry: KpEntry) =>
    new Date(entry.time * 1000).toLocaleTimeString([], { hour: 'numeric', hour12 });
  const moon = useMemo(() => moonPhase(now), [Math.floor(now.getTime() / (60 * 60 * 1000))]);

  const headRight = (
    <span style={{
      fontSize: 10, color: 'rgba(255,255,255,0.55)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>{location.label}</span>
  );

  return (
    <HFTile title="Aurora & moon" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }} source={{ id: poll.healthId }}>
      <div style={{
        display: 'flex', flexDirection: 'column',
        width: '100%', height: '100%', gap: 6, padding: '4px 10px 8px', boxSizing: 'border-box',
      }}>
        <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <TileBody poll={poll} errorLine="Aurora data is unavailable right now.">
            {currentKp !== null && visibility !== null && (
              <>
            {/* Current KP + visibility */}
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{
                fontSize: 'clamp(20px, 14%, 36px)', fontWeight: 700,
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                color: KP_COLOR(currentKp),
                lineHeight: 1,
              }}>
                {`Kp ${currentKp.toFixed(1)}`}
              </span>
            </div>
            <span style={{
              fontSize: 10, fontWeight: 600,
              color: VIS_COLOR[visibility],
              textTransform: 'uppercase', letterSpacing: '0.05em',
            }}>
              {VIS_LABEL[visibility]}
            </span>

            {/* Forecast bars */}
            {forecastBars.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{
                  fontSize: 9, color: 'rgba(255,255,255,0.4)',
                  textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600,
                }}>Next 24h{peak && ` · peak Kp ${peak.kp.toFixed(1)} at ${hourOf(peak)}`}</span>
                <div style={{
                  display: 'flex', alignItems: 'flex-end', gap: 2,
                  height: 22,
                }}>
                  {forecastBars.map((entry) => (
                    <div
                      key={entry.time}
                      title={`Kp ${entry.kp.toFixed(1)} at ${hourOf(entry)}`}
                      style={{
                        flex: 1,
                        height: `${Math.max(8, (entry.kp / 9) * 100)}%`,
                        background: KP_COLOR(entry.kp),
                        borderRadius: 1,
                        opacity: 0.85,
                      }}
                    />
                  ))}
                </div>
                <div style={{
                  display: 'flex', gap: 2, fontSize: 8.5, color: 'rgba(255,255,255,0.4)',
                  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                }}>
                  {forecastBars.map((entry, i) => (
                    <span key={entry.time} style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap' }}>
                      {i % 2 === 0 ? hourOf(entry) : ''}
                    </span>
                  ))}
                </div>
              </div>
            )}
              </>
            )}
          </TileBody>
        </div>

        {/* Moon phase */}
        <div style={{
          marginTop: 'auto', paddingTop: 6,
          display: 'flex', alignItems: 'center', gap: 8,
          borderTop: '1px solid rgba(255,255,255,0.06)',
        }}>
          <span style={{ fontSize: 18, lineHeight: 1 }}>{moonPhaseEmoji(moon.phase)}</span>
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
            <span style={{
              fontSize: 10, fontWeight: 600,
              color: 'rgba(255,255,255,0.75)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>{moon.name}</span>
            <span style={{
              fontSize: 9,
              color: 'rgba(255,255,255,0.45)',
              fontFamily: '"JetBrains Mono", ui-monospace, monospace',
            }}>{Math.round(moon.illumination * 100)}% lit</span>
          </div>
        </div>
      </div>
    </HFTile>
  );
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const AuroraTile = React.memo(AuroraTileImpl);
