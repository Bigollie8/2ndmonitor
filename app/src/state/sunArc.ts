// Geometry and wording for the Sun tile's day arc. Pure, so it is tested
// without a DOM. The curve is the sun's real altitude over the 24 hours around
// solar noon, which is why polar day and night need no special drawing: the
// curve simply never crosses the horizon.

import { sunAltitude, type SolarEvent, type SolarTimes } from './solar';

export type SunBand = 'night' | 'twilight' | 'golden' | 'day';

export interface ArcBox {
  w: number;
  /** y of the highest the arc may reach, of the horizon, and of the lowest. */
  top: number;
  horizon: number;
  bottom: number;
  /** Space left free at both sides. */
  inset: number;
}

const HALF_DAY_MS = 12 * 3_600_000;
const STEPS = 96; // one point per 15 minutes
/** The altitude solarTimes calls sunrise. */
const RISE_DEG = -0.833;

function bandOf(altitude: number): SunBand {
  if (altitude >= 6) return 'day';
  if (altitude >= RISE_DEG) return 'golden';
  return altitude >= -6 ? 'twilight' : 'night';
}

export function sunArc(lat: number, lon: number, now: Date, box: ArcBox) {
  const { noon, altitudeAt } = sunAltitude(lat, lon, now);
  const start = noon - HALF_DAY_MS;
  const highest = altitudeAt(noon) - RISE_DEG;
  const lowest = altitudeAt(start) - RISE_DEG;
  // A winter sun stays lower, but not so low that the arc is a flat line.
  const rise = (box.horizon - box.top) * (0.5 + 0.5 * Math.min(1, Math.max(0, highest) / 60));
  const xAt = (ms: number) => box.inset + ((ms - start) / (2 * HALF_DAY_MS)) * (box.w - 2 * box.inset);
  const yAt = (altitude: number) => {
    const above = altitude - RISE_DEG;
    return above >= 0
      ? box.horizon - (highest > 0 ? above / highest : 0) * rise
      : box.horizon + (above / lowest) * (box.bottom - box.horizon);
  };

  const segments: { band: SunBand; d: string }[] = [];
  let prev = '';
  for (let i = 0; i <= STEPS; i++) {
    const ms = start + (i / STEPS) * 2 * HALF_DAY_MS;
    const altitude = altitudeAt(ms);
    const point = `${xAt(ms).toFixed(1)} ${yAt(altitude).toFixed(1)}`;
    const band = bandOf(altitude);
    const last = segments[segments.length - 1];
    if (last?.band === band) last.d += `L${point}`;
    else segments.push({ band, d: `M${prev || point}L${point}` });
    prev = point;
  }

  const t = Math.max(start, Math.min(start + 2 * HALF_DAY_MS, now.getTime()));
  const altitude = altitudeAt(t);
  return {
    segments,
    marker: { x: xAt(t), y: yAt(altitude), up: altitude >= RISE_DEG },
    xAt: (d: Date) => xAt(d.getTime()),
  };
}

export function dayLengthMs(times: SolarTimes): number {
  if (times.sunrise && times.sunset) return times.sunset.getTime() - times.sunrise.getTime();
  return times.polar === 'day' ? 24 * 3_600_000 : 0;
}

const LEAD: Record<string, string> = {
  sunrise: 'Sunrise in',
  'morning golden': 'Golden hour ends in',
  'evening golden': 'Golden hour in',
  sunset: 'Sunset in',
};

export function sunHeadline(event: SolarEvent | null, now: Date, polar: SolarTimes['polar']): { lead: string; value: string } {
  if (!event) return { lead: polar === 'day' ? 'The sun stays up all day' : 'The sun stays down all day', value: '' };
  const mins = Math.max(1, Math.round((event.at.getTime() - now.getTime()) / 60_000));
  return { lead: LEAD[event.label] ?? `${event.label} in`, value: formatDuration(mins) };
}

export function formatDuration(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const m = mins % 60;
  return m === 0 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 60)}h ${m}m`;
}
