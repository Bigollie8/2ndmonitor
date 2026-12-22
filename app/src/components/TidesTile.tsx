import React, { useEffect, useMemo, useState } from 'react';
import { HFTile } from './tiles';
import {
  type TidePredictions,
  type TideStation,
  type TidesConfig,
  fetchTidePredictions,
  fetchTideStationsNear,
  formatTideHeight,
  parseNoaaTime,
  parseTidesConfig,
  tideErrorLine,
} from '../state/tides';
import { usePoll } from '../state/usePoll';
import { formatClock } from '../state/dateTime';
import type { Density, WeatherLocation } from '../types';
import { redactLocation } from '../state/streamer';
import { TileBody, TileEmpty, TileError, TileNeedsSetup, TileSkeleton } from './tileStates';

const REFRESH_MS = 30 * 60 * 1000; // tides are predicted, not live — half-hour refresh is plenty

export interface TidesTileProps {
  density: Density;
  accent: string;
  editing: boolean;
  /** Saved place, for finding nearby stations. */
  location: WeatherLocation;
  config: Record<string, unknown> | undefined;
  setConfig: (next: Record<string, unknown>) => void;
  /** Streamer mode (0.7.1 §2): masks the NOAA station label/id. */
  streamer?: boolean;
  hour12: boolean;
}

function TidesTileImpl({ density, accent, editing, location, config, setConfig, streamer = false, hour12 }: TidesTileProps) {
  const parsed = useMemo(() => parseTidesConfig(config), [config]);
  const [now, setNow] = useState<number>(() => Date.now());

  const [setupOpen, setSetupOpen] = useState(false);

  const poll = usePoll<TidePredictions | null>(
    async () => {
      if (!parsed.stationId) return null;
      const next = await fetchTidePredictions(parsed.stationId);
      if (next == null) throw new Error('fetch failed');
      // NOAA errors arrive as next.error; promote to a throw so usePoll backs
      // off and keeps the last good predictions visible.
      if (next.error) throw new Error(next.error);
      return next;
    },
    REFRESH_MS,
    [parsed.stationId],
    'Tides',
    !parsed.stationId,
  );
  const { data } = poll;

  // Tick "now" every minute so the next-tide countdown stays current.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(id);
  }, []);

  // Find the next future tide event (relative to `now`).
  const upcoming = useMemo(() => {
    if (!data) return [];
    return data.events
      .map((e) => ({ ...e, ts: parseNoaaTime(e.t) }))
      .filter((e): e is typeof e & { ts: number } => e.ts !== null && e.ts >= now - 30 * 60 * 1000)
      .sort((a, b) => a.ts - b.ts)
      .slice(0, 4);
  }, [data, now]);

  const showSetup = setupOpen || (editing && !parsed.stationId);

  const headRight = (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <span style={{
        fontSize: 10, color: 'rgba(255,255,255,0.55)',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      }}>{redactLocation(parsed.stationLabel || parsed.stationId || 'no station', streamer)}</span>
    </div>
  );

  return (
    <HFTile
      title="Tides" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }}
      source={{ id: poll.healthId, staleAfterMs: 12 * 60 * 60 * 1000 }} // predictions, good for a day or more
      onSettings={parsed.stationId ? () => setSetupOpen((v) => !v) : undefined}
    >
      <div style={{
        position: 'absolute', inset: 0, padding: 10,
        display: 'flex', flexDirection: 'column', gap: 6,
        overflow: 'hidden',
      }}>
        {!showSetup && !parsed.stationId && (
          <TileNeedsSetup
            accent={accent}
            line="High and low tides for US coasts, from NOAA."
            buttonLabel="Choose a station →"
            onSetup={() => setSetupOpen(true)}
          />
        )}
        {showSetup && (
          <SetupPanel
            accent={accent}
            streamer={streamer}
            location={location}
            config={parsed}
            onSave={(next) => { setConfig({ ...(config ?? {}), ...next }); setSetupOpen(false); }}
            onUnit={(unit) => setConfig({ ...(config ?? {}), unit })}
            onCancel={setupOpen ? () => setSetupOpen(false) : undefined}
          />
        )}
        {!showSetup && parsed.stationId && (
          <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
          <TileBody
            poll={poll}
            errorLine={streamer ? 'The tides could not be fetched.' : tideErrorLine(poll.error)}
            isEmpty={upcoming.length === 0}
            empty={<TileEmpty icon="≈" line="No upcoming tides listed for this station." />}
          >
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 }}>
            {upcoming.map((e, i) => {
              const dtMin = Math.round((e.ts - now) / 60000);
              const isHigh = e.kind === 'H';
              const color = isHigh ? '#60a5fa' : '#facc15';
              return (
                <div key={i} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '4px 6px',
                  fontSize: 11.5,
                }}>
                  <span style={{ color, fontWeight: 700, minWidth: 24 }}>{isHigh ? '↑ HI' : '↓ LO'}</span>
                  <span style={{
                    flex: 1, color: 'rgba(255,255,255,0.85)',
                    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                  }}>{formatTime(e.ts, hour12)}</span>
                  <span style={{
                    color: 'rgba(255,255,255,0.7)',
                    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                  }}>{formatTideHeight(e.v, parsed.unit)}</span>
                  <span style={{
                    color: 'rgba(255,255,255,0.4)', minWidth: 50, textAlign: 'right',
                    fontSize: 10, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                  }}>{formatRelative(dtMin)}</span>
                </div>
              );
            })}
          </div>
          </TileBody>
          </div>
        )}
        {parsed.stationId && editing && !showSetup && (
          <button
            onClick={() => setSetupOpen(true)}
            style={{
              padding: '4px 10px', fontSize: 10, fontWeight: 600, borderRadius: 4,
              background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.7)',
              border: '1px solid rgba(255,255,255,0.08)', cursor: 'pointer',
              alignSelf: 'flex-start', flexShrink: 0,
            }}
          >change station</button>
        )}
      </div>
    </HFTile>
  );
}

function SetupPanel({ accent, streamer, location, config, onSave, onUnit, onCancel }: {
  accent: string;
  streamer: boolean;
  location: WeatherLocation;
  config: TidesConfig;
  onSave: (next: Pick<TidesConfig, 'stationId' | 'stationLabel'>) => void;
  onUnit: (unit: TidesConfig['unit']) => void;
  onCancel?: () => void;
}) {
  const [near, setNear] = useState<TideStation[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [id, setId] = useState('');

  useEffect(() => {
    if (streamer) return;
    let cancelled = false;
    setFailed(false);
    fetchTideStationsNear(location.lat, location.lon)
      .then((list) => { if (!cancelled) setNear(list); })
      .catch((err) => { console.warn('tide stations failed', err); if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [streamer, location.lat, location.lon, attempt]);

  // Station names give the viewer's whereabouts away.
  if (streamer) {
    return (
      <>
        <div style={{ flex: 1, position: 'relative' }}>
          <TileEmpty icon="≈" line="Turn off streamer mode to choose a station." />
        </div>
        {onCancel && <button onClick={onCancel} style={{ ...smallBtnStyle, alignSelf: 'flex-start' }}>back</button>}
      </>
    );
  }

  return (
    <>
      <div style={{ flex: 1, minHeight: 60, position: 'relative', overflowY: 'auto' }}>
        {!near && !failed && <TileSkeleton rows={4} />}
        {failed && <TileError line="Can't reach NOAA for the station list." onRetry={() => setAttempt((n) => n + 1)} />}
        {near?.length === 0 && (
          <TileEmpty icon="≈" line="No US tide stations near your saved location. NOAA covers US coasts only." />
        )}
        {near?.map((s) => {
          const on = s.id === config.stationId;
          return (
            <button
              key={s.id}
              onClick={() => onSave({ stationId: s.id, stationLabel: s.name })}
              aria-pressed={on}
              style={{
                display: 'flex', alignItems: 'baseline', gap: 8, width: '100%', textAlign: 'left',
                padding: '5px 6px', fontSize: 11, borderRadius: 4, cursor: 'pointer', border: 'none',
                background: on ? `${accent}18` : 'transparent', color: on ? accent : 'rgba(255,255,255,0.8)',
              }}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
              <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.45)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
                {Math.round(s.distance_km)} km
              </span>
            </button>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
        {onCancel && <button onClick={onCancel} style={smallBtnStyle}>back</button>}
        {(['ft', 'm'] as const).map((u) => (
          <button
            key={u}
            onClick={() => onUnit(u)}
            aria-pressed={config.unit === u}
            style={{ ...smallBtnStyle, color: config.unit === u ? accent : smallBtnStyle.color }}
          >{u}</button>
        ))}
        <input
          value={id}
          onChange={(e) => setId(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && id.trim()) onSave({ stationId: id.trim(), stationLabel: '' }); }}
          placeholder="or a station ID"
          aria-label="NOAA station ID"
          maxLength={16}
          style={{ ...inputStyle, flex: 1, minWidth: 0, padding: '4px 8px', fontSize: 10 }}
        />
        {id.trim() && (
          <button onClick={() => onSave({ stationId: id.trim(), stationLabel: '' })} style={{ ...smallBtnStyle, color: accent }}>use</button>
        )}
      </div>
    </>
  );
}

const smallBtnStyle: React.CSSProperties = {
  padding: '4px 10px', fontSize: 10, fontWeight: 600, borderRadius: 4, flexShrink: 0,
  background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.7)',
  border: '1px solid rgba(255,255,255,0.08)', cursor: 'pointer',
};

const inputStyle: React.CSSProperties = {
  fontSize: 11, padding: '6px 10px', borderRadius: 4,
  background: 'rgba(255,255,255,0.04)', color: '#fff',
  border: '1px solid rgba(255,255,255,0.1)',
  fontFamily: '"JetBrains Mono", ui-monospace, monospace', outline: 'none',
};

function formatTime(ts: number, hour12: boolean): string {
  return formatClock(ts, { hour12 });
}

function formatRelative(min: number): string {
  if (min < 0) {
    const m = -min;
    if (m < 60) return `${m}m ago`;
    return `${Math.round(m / 60)}h ago`;
  }
  if (min < 60) return `in ${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `in ${h}h ${m}m` : `in ${h}h`;
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const TidesTile = React.memo(TidesTileImpl);
