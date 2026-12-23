import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  moonPhase,
  auroraVisibility,
  parseKpResponse,
  upcomingKp,
  peakKp,
  fetchKpRecent,
} from './aurora';

test('moonPhase: known new moon (2026-04-17 ~21:52 UTC)', () => {
  // April 17 2026 is a new moon. Conway algorithm gives phase ≈ 0 (or near 1).
  const d = new Date(Date.UTC(2026, 3, 17, 22, 0, 0));
  const r = moonPhase(d);
  // Phase 0 or close to 1 (cyclic). Either way illumination should be very low.
  assert.ok(r.illumination < 0.05, `expected new moon illumination near 0, got ${r.illumination}`);
});

test('moonPhase: known full moon (2026-05-01 ~09:25 UTC)', () => {
  // May 1 2026 is approximately a full moon.
  const d = new Date(Date.UTC(2026, 4, 1, 10, 0, 0));
  const r = moonPhase(d);
  assert.ok(r.illumination > 0.95, `expected full moon illumination near 1, got ${r.illumination}`);
});

test('moonPhase: returns name for canonical phases', () => {
  // Just verify the function returns a non-empty string for some date.
  const r = moonPhase(new Date(Date.UTC(2026, 5, 15, 12, 0, 0)));
  assert.ok(typeof r.name === 'string' && r.name.length > 0);
  assert.ok(r.phase >= 0 && r.phase < 1);
  assert.ok(r.illumination >= 0 && r.illumination <= 1);
});

test('auroraVisibility: low KP at low latitude → not visible', () => {
  assert.equal(auroraVisibility(2, 30), 'unlikely');
});

test('auroraVisibility: high KP at high latitude → visible', () => {
  assert.equal(auroraVisibility(7, 60), 'overhead');
});

test('auroraVisibility: KP 5 at 50N → northern horizon', () => {
  // KP 5 = G1 storm; aurora visible to ~50N latitude on northern horizon.
  const result = auroraVisibility(5, 50);
  assert.ok(result === 'horizon' || result === 'overhead',
    `expected horizon or overhead, got ${result}`);
});

// Rows captured from the live feeds on 2026-12-22.
test('parseKpResponse: reads the object rows of the recent feed', () => {
  const out = parseKpResponse([
    { time_tag: '2026-12-15T00:00:00', Kp: 2.0, a_running: 7, station_count: 8 },
    { time_tag: '2026-12-15T03:00:00', Kp: 3.33, a_running: 18, station_count: 8 },
  ]);
  assert.deepEqual(out, [
    { time: Date.UTC(2026, 11, 15, 0) / 1000, kp: 2 },
    { time: Date.UTC(2026, 11, 15, 3) / 1000, kp: 3.33 },
  ]);
});

test('parseKpResponse: reads the lower-case kp of the forecast feed', () => {
  const out = parseKpResponse([
    { time_tag: '2026-12-24T21:00:00', kp: 3.33, observed: 'predicted', noaa_scale: null },
  ]);
  assert.deepEqual(out, [{ time: Date.UTC(2026, 11, 24, 21) / 1000, kp: 3.33 }]);
});

test('parseKpResponse: still reads the older array rows and skips their header', () => {
  const out = parseKpResponse([
    ['time_tag', 'Kp', 'a_running', 'station_count'],
    ['2026-05-07 00:00:00', '3.00', '15', '8'],
    ['2026-05-07 03:00:00', '4.33', '20', '8'],
  ]);
  assert.deepEqual(out.map((e) => e.kp), [3, 4.33]);
});

test('upcomingKp drops the past week and keeps the window in progress', () => {
  const h = 3600;
  const rows = Array.from({ length: 20 }, (_, i) => ({ time: i * 3 * h, kp: i % 9 }));
  const next = upcomingKp(rows, 10 * 3 * h + h);
  assert.equal(next.length, 8);
  assert.equal(next[0]!.time, 10 * 3 * h);
  assert.deepEqual(upcomingKp(rows, 1e9), []);
});

test('peakKp finds the highest window', () => {
  assert.equal(peakKp([{ time: 1, kp: 2 }, { time: 2, kp: 5 }, { time: 3, kp: 5 }])?.time, 2);
  assert.equal(peakKp([]), null);
});

test('fetchKpRecent throws when NOAA fails or changes its format', async (t) => {
  const answer = (body: unknown, status = 200) =>
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(body), { status }));
  answer({}, 503);
  await assert.rejects(fetchKpRecent(), /503/);
  answer([{ when: 'later', index: 4 }]);
  await assert.rejects(fetchKpRecent(), /format/);
});
