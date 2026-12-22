import React, { useCallback, useMemo } from 'react';
import { HFTile } from './tiles';
import { ADSB_CREDIT } from '../state/dataSources';
import { MapView, RecenterButton, type ProjectFn } from './map/MapView';
import { drawHomeDot } from './map/homeDot';
import { useMapView } from './map/useMapView';
import { fetchAircraftInBox, describeAircraftError, AIRCRAFT_REFRESH_MS } from '../state/opensky';
import { distanceKm } from '../state/iss';
import { usePoll } from '../state/usePoll';
import { redactLocation } from '../state/streamer';
import type { Density, WeatherLocation } from '../types';

const RADIUS_KM = 80;
const MAP_MIN_ZOOM = 4;
const MAP_MAX_ZOOM = 12;
const MAP_DEFAULT_ZOOM = 8;
/** Callsign labels render at or above this zoom (spec: zoom ≥ 8). */
const CALLSIGN_MIN_ZOOM = 8;

export interface AircraftTileProps {
  density: Density;
  accent: string;
  location: WeatherLocation;
  config: Record<string, unknown> | undefined;
  setConfig: (next: Record<string, unknown>) => void;
  /** Streamer mode: blanks the map AND hides the nearest-5 list — callsigns
   *  + distances imply the viewer's location (0.7.1 §2). */
  redacted?: boolean;
}

function AircraftTileImpl({ density, accent, location, config, setConfig, redacted = false }: AircraftTileProps) {
  const { data, error, loading, healthId } = usePoll(
    async () => {
      const result = await fetchAircraftInBox(location.lat, location.lon, RADIUS_KM);
      // usePoll drives backoff off thrown errors; OpenSky rate-limit responses
      // arrive as result.error, so promote them to a throw. Last good data is
      // kept, so the radar doesn't blank out during a 429 window.
      if (result.error) throw new Error(result.error);
      return result.aircraft;
    },
    AIRCRAFT_REFRESH_MS,
    [location.lat, location.lon],
    'Aircraft',
    false,
    { quota: true }, // OpenSky's daily allowance, see AIRCRAFT_REFRESH_MS
  );
  const planes = data ?? [];
  const errInfo = describeAircraftError(error);

  // Memoised so drawPlanes' identity is stable between polls (0.7.3 P5).
  const sorted = useMemo(
    () => [...planes]
      .map((p) => ({ ...p, dist: distanceKm(p.lat, p.lon, location.lat, location.lon) }))
      .sort((a, b) => a.dist - b.dist),
    [planes, location.lat, location.lon],
  );

  const { view, overridden, onViewChange, recenter } = useMapView({
    anchor: { lat: location.lat, lon: location.lon },
    defaultZoom: MAP_DEFAULT_ZOOM,
    minZoom: MAP_MIN_ZOOM,
    maxZoom: MAP_MAX_ZOOM,
    config,
    setConfig,
  });

  const drawPlanes = useCallback((ctx: CanvasRenderingContext2D, projectPt: ProjectFn) => {
    // Anchor (weather location) dot.
    drawHomeDot(ctx, projectPt, location.lat, location.lon);
    // Heading-rotated plane glyphs (dart pointing to its heading).
    for (const p of sorted) {
      const pt = projectPt(p.lat, p.lon);
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(p.heading * Math.PI / 180);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(0, -6);
      ctx.lineTo(4.5, 5);
      ctx.lineTo(0, 2.5);
      ctx.lineTo(-4.5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (view.zoom >= CALLSIGN_MIN_ZOOM) {
        ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.fillText((p.callsign || p.icao24).trim().slice(0, 8), pt.x + 7, pt.y + 3);
      }
    }
  }, [sorted, accent, view.zoom, location.lat, location.lon]);

  const headRight = (
    <span style={{
      fontSize: 11,
      color: error ? '#fca5a5' : 'rgba(255,255,255,0.55)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }} title={redacted ? undefined : (error ?? undefined)}>
      {loading ? '…' : errInfo ? errInfo.label : `${planes.length} · ${redactLocation(`${RADIUS_KM} km`, redacted)}`}
    </span>
  );

  return (
    <HFTile credit={ADSB_CREDIT} title="Aircraft overhead" headRight={headRight} accent={accent} density={density} bodyPadding="none" style={{ height: '100%' }} source={{ id: healthId }}>
      <div style={{
        position: 'absolute', inset: 0,
        display: 'flex', flexDirection: 'column',
        overflow: 'hidden',
      }}>
        {/* Real slippy map with heading-rotated glyphs */}
        <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
          <MapView
            view={view}
            onViewChange={onViewChange}
            minZoom={MAP_MIN_ZOOM}
            maxZoom={MAP_MAX_ZOOM}
            overlay={drawPlanes}
            redacted={redacted}
          />
          {overridden && <RecenterButton accent={accent} onClick={recenter} />}
        </div>
        {/* Closest list */}
        {!redacted && (
          <div style={{
            flexShrink: 0, maxHeight: '40%', overflowY: 'auto',
            padding: '4px 8px',
            borderTop: '1px solid rgba(255,255,255,0.06)',
          }}>
            {sorted.slice(0, 5).map((p) => (
              <div key={p.icao24} style={{
                display: 'flex', alignItems: 'baseline', gap: 8,
                fontSize: 11, padding: '2px 0',
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
              }}>
                <span style={{ color: accent, fontWeight: 700, minWidth: 56 }}>
                  {(p.callsign || p.icao24).slice(0, 8)}
                </span>
                <span style={{ flex: 1, color: 'rgba(255,255,255,0.55)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.originCountry}
                </span>
                <span style={{ color: 'rgba(255,255,255,0.7)' }}>
                  {Math.round(p.dist)} km
                </span>
                <span style={{ color: 'var(--text-muted)', minWidth: 50, textAlign: 'right' }}>
                  {Math.round(p.altitude)} m
                </span>
              </div>
            ))}
            {sorted.length === 0 && !loading && !error && (
              <div style={{ color: 'var(--text-muted)', fontSize: 11, padding: 4 }}>
                No aircraft within {RADIUS_KM} km.
              </div>
            )}
            {error && !loading && errInfo && (
              <div style={{ color: '#fca5a5', fontSize: 11, padding: 4, lineHeight: 1.4 }}>
                {errInfo.label}
                <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>
                  {errInfo.hint}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </HFTile>
  );
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const AircraftTile = React.memo(AircraftTileImpl);
