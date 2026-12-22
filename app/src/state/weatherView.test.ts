import test from 'node:test';
import assert from 'node:assert/strict';
import { weatherView, type DatedWeather } from './weatherView';
import { isPlaceholderLocation, PLACEHOLDER_LOCATION } from './weatherLocation';

const HOUR = 3_600_000;
// Fetched at 21:10 local in a UTC+2 city.
const fetched = Date.UTC(2026, 3, 29, 19, 10);
const weather: DatedWeather<{ iso?: string }, { date: string }> = {
  fetched_at_ms: fetched, utc_offset_seconds: 7200,
  hourly: ['2026-04-29T21:00', '2026-04-29T22:00', '2026-04-29T23:00', '2026-04-30T00:00'].map((iso) => ({ iso })),
  forecast: ['2026-04-29', '2026-04-30', '2026-05-01'].map((date) => ({ date })),
};

test('fresh data passes through, first hour and day are now', () => {
  const v = weatherView(weather, fetched + 5 * 60_000);
  assert.equal(v.hourly.length, 4);
  assert.equal(v.forecast.length, 3);
  assert.deepEqual([v.firstHourIsNow, v.firstDayIsToday, v.staleText], [true, true, null]);
});

test('past hours and days are dropped by the city clock, not this computer', () => {
  const v = weatherView(weather, fetched + 3 * HOUR); // 00:10 on the 30th, still the 29th in UTC
  assert.deepEqual(v.hourly.map((h) => h.iso), ['2026-04-30T00:00']);
  assert.deepEqual(v.forecast.map((d) => d.date), ['2026-04-30', '2026-05-01']);
  assert.equal(v.firstHourIsNow, true);
  assert.equal(v.staleText, 'Updated 3 h ago');
});

test('data that has run out shows nothing rather than old hours', () => {
  const v = weatherView(weather, fetched + 100 * HOUR);
  assert.deepEqual([v.hourly.length, v.forecast.length, v.firstHourIsNow, v.firstDayIsToday], [0, 0, false, false]);
  assert.equal(v.staleText, 'Updated 4 days ago');
});

test('stale only after two missed polls', () => {
  assert.equal(weatherView(weather, fetched + 59 * 60_000).staleText, null);
  assert.equal(weatherView(weather, fetched + 61 * 60_000).staleText, 'Updated 1 h ago');
});

test('a payload without times is shown as it came', () => {
  const old = { hourly: [{}, {}], forecast: weather.forecast };
  const v = weatherView(old, fetched + 100 * HOUR);
  assert.deepEqual([v.hourly.length, v.forecast.length, v.firstHourIsNow, v.staleText], [2, 3, true, null]);
});

test('only the built-in default counts as no city chosen', () => {
  assert.equal(isPlaceholderLocation(PLACEHOLDER_LOCATION), true);
  assert.equal(isPlaceholderLocation({ ...PLACEHOLDER_LOCATION }), true);
  // Someone who picked the real Knoxville gets the geocoder's label.
  assert.equal(isPlaceholderLocation({ label: 'Knoxville, Tennessee, United States', lat: 35.96064, lon: -83.92074 }), false);
  assert.equal(isPlaceholderLocation({ label: 'London', lat: 51.5, lon: -0.12 }), false);
});
