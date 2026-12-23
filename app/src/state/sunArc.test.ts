import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunArc, dayLengthMs, sunHeadline } from './sunArc';
import { solarTimes } from './solar';

const LONDON = [51.5, -0.12] as const;
const TROMSO = [69.65, 18.96] as const;
const BOX = { w: 300, top: 20, horizon: 100, bottom: 130, inset: 10 };
const bands = (a: ReturnType<typeof sunArc>) => new Set(a.segments.map((s) => s.band));

test('the marker is on the horizon at sunrise and sunset, and highest at solar noon', () => {
  const day = new Date('2026-09-10T12:00:00Z');
  const times = solarTimes(...LONDON, day);
  const at = (d: Date) => sunArc(...LONDON, d, BOX).marker;
  assert.ok(Math.abs(at(times.sunrise!).y - BOX.horizon) < 1.5);
  assert.ok(Math.abs(at(times.sunset!).y - BOX.horizon) < 1.5);
  const noon = at(times.solarNoon);
  assert.ok(Math.abs(noon.x - BOX.w / 2) < 0.5);
  assert.ok(noon.y < at(new Date(times.solarNoon.getTime() - 3_600_000)).y);
  assert.ok(noon.y >= BOX.top);
  assert.ok(at(times.sunrise!).x < noon.x && noon.x < at(times.sunset!).x);
});

test('the sun is lower in the sky in winter but the arc never flattens out', () => {
  const top = (iso: string) => sunArc(...LONDON, new Date(iso), BOX).marker.y;
  const summer = top('2026-06-21T12:00:00Z');
  const winter = top('2026-12-21T12:00:00Z');
  assert.ok(winter > summer);
  assert.ok(BOX.horizon - winter > 0.4 * (BOX.horizon - BOX.top));
});

test('an ordinary day has every band and the marker knows when the sun is down', () => {
  const night = sunArc(...LONDON, new Date('2026-09-10T23:30:00Z'), BOX);
  assert.deepEqual([...bands(night)].sort(), ['day', 'golden', 'night', 'twilight']);
  assert.equal(night.marker.up, false);
  assert.ok(night.marker.y > BOX.horizon && night.marker.y <= BOX.bottom);
  assert.equal(sunArc(...LONDON, new Date('2026-09-10T12:00:00Z'), BOX).marker.up, true);
});

test('polar day stays above the horizon and polar night below it', () => {
  const day = sunArc(...TROMSO, new Date('2026-06-21T23:00:00Z'), BOX);
  assert.equal(day.marker.up, true);
  assert.ok(!bands(day).has('night') && !bands(day).has('twilight'));
  const night = sunArc(...TROMSO, new Date('2026-12-21T11:00:00Z'), BOX);
  assert.equal(night.marker.up, false);
  assert.ok(!bands(night).has('day') && !bands(night).has('golden'));
});

test('day length covers the polar cases', () => {
  const hours = (at: readonly [number, number], iso: string) => dayLengthMs(solarTimes(...at, new Date(iso))) / 3_600_000;
  assert.ok(Math.abs(hours(LONDON, '2026-06-21T12:00:00Z') - 16.6) < 0.2);
  assert.equal(hours(TROMSO, '2026-06-21T12:00:00Z'), 24);
  assert.equal(hours(TROMSO, '2026-12-21T12:00:00Z'), 0);
});

test('the headline counts down to the next event in words', () => {
  const now = new Date('2026-09-10T12:00:00Z');
  const at = (mins: number) => new Date(now.getTime() + mins * 60_000);
  assert.deepEqual(sunHeadline({ label: 'evening golden', at: at(72) }, now, null), { lead: 'Golden hour in', value: '1h 12m' });
  assert.deepEqual(sunHeadline({ label: 'morning golden', at: at(9) }, now, null), { lead: 'Golden hour ends in', value: '9m' });
  assert.deepEqual(sunHeadline(null, now, 'day'), { lead: 'The sun stays up all day', value: '' });
  assert.deepEqual(sunHeadline(null, now, 'night'), { lead: 'The sun stays down all day', value: '' });
});
