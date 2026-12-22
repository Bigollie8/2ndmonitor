// What the sky looks like for a sun phase and a weather code. Shared by the
// forecast and Sun tiles. The colors stay dark on purpose: white text sits
// straight on them (sky.test.ts holds them to 4.5:1).

import { currentSunPhase, solarTimes, type SunPhase } from './solar';

export type SkyMood = 'clear' | 'cloudy' | 'overcast' | 'fog' | 'rain' | 'snow' | 'storm';
export const SKY_MOODS: SkyMood[] = ['clear', 'cloudy', 'overcast', 'fog', 'rain', 'snow', 'storm'];
export const SUN_PHASES: SunPhase[] = ['night', 'dawn', 'morningGolden', 'day', 'eveningGolden', 'dusk'];

/** Opacity of one cloud layer at its thickest. */
export const CLOUD_ALPHA = 0.04;

/** WMO weather code to mood. */
export function skyMood(code: number): SkyMood {
  if (code <= 1) return 'clear';
  if (code === 2) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  if (code >= 51) return 'rain';
  return 'overcast';
}

const CLEAR: Record<SunPhase, [string, string]> = {
  night:         ['#0b1226', '#080a12'],
  dawn:          ['#1b2140', '#30243a'],
  morningGolden: ['#1f2c46', '#3b2a1b'],
  day:           ['#13304c', '#10243a'],
  eveningGolden: ['#292744', '#3f2718'],
  dusk:          ['#191b3a', '#302036'],
};

type Light = 'dark' | 'low' | 'full';
const LIGHT: Record<SunPhase, Light> = {
  night: 'dark', dawn: 'low', dusk: 'low', morningGolden: 'low', eveningGolden: 'low', day: 'full',
};
const COVERED: Record<Exclude<SkyMood, 'clear' | 'cloudy'>, Record<Light, [string, string]>> = {
  overcast: { dark: ['#10141c', '#0a0c11'], low: ['#272632', '#1a1820'], full: ['#252d37', '#181d25'] },
  fog:      { dark: ['#15181d', '#101216'], low: ['#2a2930', '#201f25'], full: ['#272c32', '#22262b'] },
  rain:     { dark: ['#0d1420', '#090c12'], low: ['#1f2433', '#14161f'], full: ['#1c2a3b', '#111a26'] },
  snow:     { dark: ['#151b27', '#0d1017'], low: ['#272936', '#1c1d27'], full: ['#242e3a', '#1c232d'] },
  storm:    { dark: ['#0f0f1d', '#07080c'], low: ['#201c30', '#100f18'], full: ['#22233a', '#10121b'] },
};

export function skyStops(phase: SunPhase, mood: SkyMood): [string, string] {
  return mood === 'clear' || mood === 'cloudy' ? CLEAR[phase] : COVERED[mood][LIGHT[phase]];
}

export function skyGradient(phase: SunPhase, mood: SkyMood): string {
  const [top, bottom] = skyStops(phase, mood);
  return `linear-gradient(180deg, ${top}, ${bottom})`;
}

/** Seconds for the clouds to cross their own width once. */
export function cloudSeconds(windMph: number): number {
  const wind = Number.isFinite(windMph) ? Math.max(0, Math.min(60, windMph)) : 0;
  return Math.round(260 / (1 + wind / 10));
}

/** Whether a forecast hour ("2026-04-29T20:00", city-local) is dark there. */
export function isNightHour(iso: string | undefined, utcOffsetSeconds: number | undefined, lat: number, lon: number): boolean {
  if (!iso || utcOffsetSeconds === undefined) return false;
  const at = new Date(Date.parse(`${iso}Z`) - utcOffsetSeconds * 1000);
  return !Number.isNaN(at.getTime()) && currentSunPhase(at, solarTimes(lat, lon, at)) === 'night';
}
