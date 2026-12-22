import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AWAY_SECS, accumulateUsage, type DailyUsage } from './foreground';

const at = (d: number, h: number, m: number, s: number) => new Date(2026, 6, d, h, m, s).getTime();
const tick = (nowMs: number, over = {}) => ({ nowMs, elapsedSecs: 3, app: 'code.exe', idleSecs: 0, ...over });
const evening: DailyUsage = { date: '2026-07-01', perApp: { 'code.exe': 7200, 'chrome.exe': 60 } };

test('time adds up within a local day, late evening included', () => {
  // 23:59 in the Americas is already tomorrow in UTC.
  const next = accumulateUsage(evening, tick(at(1, 23, 59, 58)));
  assert.equal(next.date, '2026-07-01');
  assert.equal(next.perApp['code.exe'], 7203);
});

test('the first tick after midnight starts a new day', () => {
  const next = accumulateUsage(evening, tick(at(2, 0, 0, 1)));
  assert.deepEqual(next, { date: '2026-07-02', perApp: { 'code.exe': 3 } });
  assert.equal(evening.perApp['code.exe'], 7200, 'the old day is not modified');
});

test('the day turns over even when nothing is credited', () => {
  assert.deepEqual(accumulateUsage(evening, tick(at(2, 7, 0, 0), { app: '' })), { date: '2026-07-02', perApp: {} });
});

test('sleep gaps and being away are not credited', () => {
  assert.equal(accumulateUsage(evening, tick(at(1, 20, 0, 0), { elapsedSecs: 4000 })), evening);
  assert.equal(accumulateUsage(evening, tick(at(1, 20, 0, 0), { idleSecs: AWAY_SECS })), evening);
});
