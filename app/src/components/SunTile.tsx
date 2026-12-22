import React, { useEffect, useMemo, useState } from 'react';
import { HFTile, useElementSize } from './tiles';
import { FadeLayers } from './SkyScene';
import {
  type SolarTimes,
  type SunPhase,
  currentSunPhase,
  nextSolarEvent,
  solarDayKey,
  solarTimes,
} from '../state/solar';
import { type SunBand, dayLengthMs, formatDuration, sunArc, sunHeadline } from '../state/sunArc';
import { skyGradient } from '../state/sky';
import { formatClock } from '../state/dateTime';
import type { Density, WeatherLocation } from '../types';

const PHASE_META: Record<SunPhase, { label: string; color: string }> = {
  night:          { label: 'Night',          color: '#a5b4d4' },
  dawn:           { label: 'Dawn',           color: '#a78bfa' },
  morningGolden:  { label: 'Morning golden', color: '#fbbf24' },
  day:            { label: 'Day',            color: '#fb923c' },
  eveningGolden:  { label: 'Evening golden', color: '#f59e0b' },
  dusk:           { label: 'Dusk',           color: '#a78bfa' },
};

const BAND_STROKE: Record<SunBand, { color: string; width: number }> = {
  night:    { color: 'rgba(148,163,200,0.35)', width: 1.5 },
  twilight: { color: 'rgba(167,139,250,0.7)', width: 2 },
  golden:   { color: '#f59e0b', width: 3 },
  day:      { color: '#fde68a', width: 2.5 },
};

const MONO = '"JetBrains Mono", ui-monospace, monospace';

export interface SunTileProps {
  density: Density;
  accent: string;
  location: WeatherLocation;
  hour12: boolean;
}

function SunTileImpl({ density, accent, location, hour12 }: SunTileProps) {
  // Re-render every minute. Real time math comes from Date.now().
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  const [bodyRef, size] = useElementSize();

  const now = new Date();
  const { times, longerBy } = useMemo(() => {
    const today = solarTimes(location.lat, location.lon, now);
    const yesterday = solarTimes(location.lat, location.lon, new Date(now.getTime() - 86_400_000));
    return { times: today, longerBy: dayLengthMs(today) - dayLengthMs(yesterday) };
    // Recompute when the location changes or the solar day there rolls over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.lat, location.lon, solarDayKey(location.lon, now)]);
  const phase = currentSunPhase(now, times);
  const meta = PHASE_META[phase];
  const headline = sunHeadline(nextSolarEvent(location.lat, location.lon, now), now, times.polar);

  const time = (d: Date | null) => (d ? formatClock(d.getTime(), { hour12 }) : '—');
  const facts = [
    { label: 'Golden AM', value: range(time(times.sunrise), time(times.morningGoldenEnd)) },
    { label: 'Golden PM', value: range(time(times.eveningGoldenStart), time(times.sunset)) },
    { label: 'Solar noon', value: time(times.solarNoon) },
    { label: 'Daylight', value: formatDuration(Math.round(dayLengthMs(times) / 60_000)), note: changeText(longerBy) },
  ];

  const showEnds = size.w >= 220 && size.h >= 110;
  // Two rows of facts in a narrow tile, one in a wide one.
  const factColumns = size.w >= 470 ? 4 : 2;
  const factsH = size.w >= 260 && size.h >= (factColumns === 4 ? 180 : 230) ? (factColumns === 4 ? 46 : 84) : 0;
  const below = showEnds ? 32 : 16;
  const headH = size.h >= 170 ? 50 : 32;

  const headRight = (
    <span style={{
      fontSize: 10, color: meta.color, fontFamily: MONO,
      textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600, whiteSpace: 'nowrap',
    }}>{meta.label}</span>
  );

  return (
    <HFTile title="Sun & golden hour" headRight={headRight} accent={accent} density={density} bodyPadding="none" style={{ height: '100%' }}>
      <div
        ref={bodyRef}
        title={[`Sunrise ${time(times.sunrise)}, sunset ${time(times.sunset)}`, ...facts.map((f) => `${f.label} ${f.value}`)].join('\n')}
        style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}
      >
        <FadeLayers background={skyGradient(phase, 'clear')} ms={3000} />
        {size.h > 0 && (
          <DayArc
            lat={location.lat} lon={location.lon} now={now}
            w={size.w} top={headH + 12} horizon={size.h - factsH - below} bottom={size.h - factsH - 8}
            rise={showEnds ? times.sunrise : null} set={showEnds ? times.sunset : null} time={time}
          />
        )}
        <div style={{
          position: 'absolute', top: 8, left: 'var(--tile-pad)', right: 'var(--tile-pad)',
          display: 'flex', alignItems: 'baseline', columnGap: 7, whiteSpace: 'nowrap',
        }}>
          <span style={{ fontSize: headH > 40 ? 13 : 11.5, color: 'rgba(255,255,255,0.75)' }}>{headline.lead}</span>
          <span style={{
            fontSize: headH > 40 ? 26 : 17, fontWeight: 700, color: '#fff', lineHeight: 1.15, letterSpacing: '-0.02em',
            fontFamily: `var(--font-display, ${MONO})`,
          }}>{headline.value}</span>
        </div>
        {factsH > 0 && (
          <div style={{
            position: 'absolute', left: 0, right: 0, bottom: 0, height: factsH,
            display: 'grid', gridTemplateColumns: `repeat(${factColumns}, auto)`, justifyContent: 'space-between', alignContent: 'center',
            gap: '6px 12px', padding: '0 var(--tile-pad)', background: 'rgba(0,0,0,0.18)',
          }}>
            {facts.map((f) => (
              <div key={f.label} style={{ minWidth: 0, whiteSpace: 'nowrap' }}>
                <div style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{f.label}</div>
                <div style={{ fontSize: 11, color: '#fff', fontFamily: MONO }}>
                  {f.value}{f.note && <span style={{ color: 'var(--text-muted)' }}> {f.note}</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </HFTile>
  );
}

function DayArc({ lat, lon, now, w, top, horizon, bottom, rise, set, time }: {
  lat: number; lon: number; now: Date;
  w: number; top: number; horizon: number; bottom: number;
  /** Labelled where the arc crosses the horizon. */
  rise: Date | null; set: Date | null;
  time: (d: Date) => string;
}) {
  if (horizon - top < 14 || w < 60) return null;
  // Capped so a tall tile gets an arc and not a spike.
  const peak = Math.max(top, horizon - w * 0.42);
  const { segments, marker, xAt } = sunArc(lat, lon, now, { w, top: peak, horizon, bottom, inset: 10 });
  const above = segments.filter((s) => s.band === 'day' || s.band === 'golden').map((s) => s.d.replace('M', 'L')).join('');
  const label = { y: horizon + 14, fontSize: 10, fontFamily: MONO, fill: 'rgba(255,255,255,0.75)' };
  const mid = rise && set ? (xAt(rise) + xAt(set)) / 2 : 0;
  // Under the arc, inside its ends; a short winter day in a narrow tile has
  // no room for both side by side, so there they are pushed out to fit.
  const reach = rise && set ? Math.max((xAt(set) - xAt(rise)) / 2 - 4, 62) : 0;
  return (
    <svg width={w} height={bottom + 8} aria-hidden style={{ position: 'absolute', left: 0, top: 0, display: 'block' }}>
      <defs>
        <radialGradient id="sun-glow">
          <stop offset="0" stopColor="#fde68a" stopOpacity="0.75" />
          <stop offset="1" stopColor="#f59e0b" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="sun-day" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fbbf24" stopOpacity="0.22" />
          <stop offset="1" stopColor="#fbbf24" stopOpacity="0" />
        </linearGradient>
      </defs>
      {above && <path d={`${above.replace('L', 'M')}Z`} fill="url(#sun-day)" />}
      <line x1={0} x2={w} y1={horizon} y2={horizon} stroke="rgba(255,255,255,0.2)" />
      {segments.map((s, i) => (
        <path key={i} d={s.d} fill="none" stroke={BAND_STROKE[s.band].color} strokeWidth={BAND_STROKE[s.band].width} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {rise && set && <>
        <text {...label} x={mid - reach} textAnchor="start">{time(rise)}</text>
        <text {...label} x={mid + reach} textAnchor="end">{time(set)}</text>
      </>}
      <g data-ambient style={{ transform: `translate(${marker.x}px, ${marker.y}px)`, transition: 'transform 1s ease' }}>
        {marker.up ? <>
          <circle r={18} fill="url(#sun-glow)" />
          <circle r={6} fill="#fff3c4" />
        </> : <>
          <circle r={7} fill="rgba(148,163,200,0.25)" />
          <circle r={4.5} fill="#a5b4d4" />
        </>}
      </g>
    </svg>
  );
}

function range(from: string, to: string): string {
  if (from !== '—' && to !== '—') return `${from} – ${to}`;
  // Under a midnight sun the golden hour can start without a sunset to end it.
  return from !== '—' ? `from ${from}` : to !== '—' ? `until ${to}` : '—';
}

/** "+2m 14s" against yesterday; nothing when it is the same to the second. */
function changeText(ms: number): string {
  const secs = Math.round(Math.abs(ms) / 1000);
  if (secs === 0) return '';
  const m = Math.floor(secs / 60);
  return `${ms > 0 ? '+' : '−'}${m > 0 ? `${m}m ` : ''}${secs % 60}s`;
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const SunTile = React.memo(SunTileImpl);
