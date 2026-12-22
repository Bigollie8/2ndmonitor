import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOUD_ALPHA, SKY_MOODS, SUN_PHASES, cloudSeconds, isNightHour, skyMood, skyStops } from './sky';

test('every weather code the forecast can send has a mood', () => {
  assert.equal(skyMood(0), 'clear');
  assert.equal(skyMood(2), 'cloudy');
  assert.equal(skyMood(3), 'overcast');
  assert.equal(skyMood(48), 'fog');
  for (const c of [51, 61, 67, 80, 82]) assert.equal(skyMood(c), 'rain', String(c));
  for (const c of [71, 77, 85, 86]) assert.equal(skyMood(c), 'snow', String(c));
  for (const c of [95, 96, 99]) assert.equal(skyMood(c), 'storm', String(c));
});

const channel = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
const white = (alpha: number, bg: number[]) => bg.map((v) => 255 * alpha + v * (1 - alpha));

test('muted text stays readable on every sky, clouds included', () => {
  for (const phase of SUN_PHASES) {
    for (const mood of SKY_MOODS) {
      for (const hex of skyStops(phase, mood)) {
        const sky = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
        // Both cloud layers over each other is the lightest the scene gets.
        const bg = mood === 'clear' ? sky : white(CLOUD_ALPHA, white(CLOUD_ALPHA, sky));
        const ratio = (luminance(white(0.56, bg)) + 0.05) / (luminance(bg) + 0.05);
        assert.ok(ratio >= 4.5, `${phase} ${mood} ${hex}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

test('wind speeds the clouds up, within limits', () => {
  assert.ok(cloudSeconds(0) > cloudSeconds(10) && cloudSeconds(10) > cloudSeconds(40));
  assert.equal(cloudSeconds(200), cloudSeconds(60));
  assert.ok(Number.isFinite(cloudSeconds(NaN)));
});

test('an hour of the forecast is night by the sun in that city, not on this PC', () => {
  const la = [34.05, -118.24] as const;
  assert.equal(isNightHour('2026-07-01T23:00', -7 * 3600, ...la), true);
  assert.equal(isNightHour('2026-07-01T13:00', -7 * 3600, ...la), false);
  assert.equal(isNightHour(undefined, -7 * 3600, ...la), false);
  assert.equal(isNightHour('2026-07-01T23:00', undefined, ...la), false);
});
