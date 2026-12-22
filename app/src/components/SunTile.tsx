import React, { useEffect, useMemo, useState } from 'react';
import { HFTile } from './tiles';
import {
  type SolarTimes,
  type SunPhase,
  currentSunPhase,
  nextSolarEvent,
  solarDayKey,
  solarTimes,
} from '../state/solar';
import { formatClock } from '../state/dateTime';
import type { Density, WeatherLocation } from '../types';
import { Icon } from './Icon';
import type { IconName } from './iconPaths';

const PHASE_META: Record<SunPhase, { label: string; icon: IconName; color: string }> = {
  night:          { label: 'Night',          icon: 'moon',    color: '#6b7280' },
  dawn:           { label: 'Dawn',           icon: 'sunrise', color: '#a78bfa' },
  morningGolden:  { label: 'Morning golden', icon: 'sunrise', color: '#fbbf24' },
  day:            { label: 'Day',            icon: 'sun',     color: '#fb923c' },
  eveningGolden:  { label: 'Evening golden', icon: 'sunset',  color: '#f59e0b' },
  dusk:           { label: 'Dusk',           icon: 'sunset',  color: '#a78bfa' },
};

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

  const now = new Date();
  const times = useMemo<SolarTimes>(
    () => solarTimes(location.lat, location.lon, now),
    // Recompute when the location changes or the solar day there rolls over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [location.lat, location.lon, solarDayKey(location.lon, now)],
  );
  const phase = currentSunPhase(now, times);
  const meta = PHASE_META[phase];

  const headRight = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <Icon name={meta.icon} size={14} style={{ color: meta.color }} />
      <span style={{
        fontSize: 10, color: meta.color,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600,
      }}>{meta.label}</span>
    </div>
  );

  return (
    <HFTile title="Sun & golden hour" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }}>
      <div style={{
        display: 'flex', flexDirection: 'column',
        gap: 4, padding: '4px 2px',
        width: '100%', height: '100%',
      }}>
        <Row icon="sunrise" label="Sunrise" time={fmtTime(times.sunrise, hour12)} accent={accent} />
        <Row icon="sunset" label="Sunset"  time={fmtTime(times.sunset, hour12)}  accent={accent} />
        <Divider />
        <Row icon="sunrise" label="Golden AM" time={fmtRange(times.sunrise, times.morningGoldenEnd, hour12)} subtle />
        <Row icon="sunset" label="Golden PM" time={fmtRange(times.eveningGoldenStart, times.sunset, hour12)} subtle />
        <Divider />
        <Row icon="sun" label="Solar noon" time={fmtTime(times.solarNoon, hour12)} subtle />
        <NextEventLine now={now} location={location} />
      </div>
    </HFTile>
  );
}

function Row({
  icon, label, time, accent, subtle,
}: {
  icon: IconName;
  label: string;
  time: string;
  accent?: string;
  subtle?: boolean;
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'baseline', gap: 6,
      fontSize: subtle ? 10 : 11, lineHeight: 1.4,
    }}>
      <span style={{
        width: 14, textAlign: 'center', flexShrink: 0,
        color: subtle ? 'var(--text-muted)' : (accent ?? 'rgba(255,255,255,0.6)'),
      }}><Icon name={icon} size={13} /></span>
      <span style={{
        flex: 1,
        color: subtle ? 'var(--text-muted)' : 'rgba(255,255,255,0.7)',
      }}>{label}</span>
      <span style={{
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        color: subtle ? 'rgba(255,255,255,0.55)' : '#fff',
      }}>{time}</span>
    </div>
  );
}

function Divider() {
  return <div style={{ height: 1, background: 'rgba(255,255,255,0.06)', margin: '2px 0' }} />;
}

function NextEventLine({ now, location }: { now: Date; location: WeatherLocation }) {
  const event = nextSolarEvent(location.lat, location.lon, now);
  if (!event) return null;
  const minsUntil = Math.max(1, Math.round((event.at.getTime() - now.getTime()) / 60_000));
  return (
    <div style={{
      marginTop: 'auto', paddingTop: 4,
      fontSize: 10, color: 'rgba(255,255,255,0.55)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      textAlign: 'center',
    }}>
      Next: {event.label} in {fmtMinutes(minsUntil)}
    </div>
  );
}

function fmtTime(d: Date | null, hour12: boolean): string {
  if (!d) return '—';
  return formatClock(d.getTime(), { hour12 });
}

function fmtRange(a: Date | null, b: Date | null, hour12: boolean): string {
  if (!a || !b) return '—';
  return `${formatClock(a.getTime(), { hour12 })} → ${formatClock(b.getTime(), { hour12 })}`;
}

function fmtMinutes(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const SunTile = React.memo(SunTileImpl);
