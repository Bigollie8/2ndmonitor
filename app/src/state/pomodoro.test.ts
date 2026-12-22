import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  phaseDurationMs,
  tickRemainingMs,
  nextPhase,
  advancePomodoro,
  cleanPomodoro,
  todayDateString,
  DEFAULT_POMODORO_SETTINGS,
  DEFAULT_POMODORO_STATE,
  type PomodoroState,
  type PomodoroSettings,
} from './pomodoro';

const SETTINGS: PomodoroSettings = {
  focusMin: 25,
  shortBreakMin: 5,
  longBreakMin: 15,
  cycleLength: 4,
  soundEnabled: true,
};

test('phaseDurationMs: returns correct ms per phase', () => {
  assert.equal(phaseDurationMs('focus', SETTINGS), 25 * 60_000);
  assert.equal(phaseDurationMs('shortBreak', SETTINGS), 5 * 60_000);
  assert.equal(phaseDurationMs('longBreak', SETTINGS), 15 * 60_000);
});

test('tickRemainingMs: idle returns total phase duration', () => {
  const state: PomodoroState = {
    phase: 'focus', status: 'idle',
    startedAt: null, pausedRemainingMs: 0,
    cycleIndex: 0, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.equal(tickRemainingMs(state, SETTINGS, Date.now()), 25 * 60_000);
});

test('tickRemainingMs: paused returns pausedRemainingMs', () => {
  const state: PomodoroState = {
    phase: 'focus', status: 'paused',
    startedAt: null, pausedRemainingMs: 12345,
    cycleIndex: 0, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.equal(tickRemainingMs(state, SETTINGS, Date.now()), 12345);
});

test('tickRemainingMs: running returns total - elapsed', () => {
  const startedAt = 1_000_000;
  const now = startedAt + 60_000;
  const state: PomodoroState = {
    phase: 'shortBreak', status: 'running',
    startedAt, pausedRemainingMs: 0,
    cycleIndex: 0, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.equal(tickRemainingMs(state, SETTINGS, now), 5 * 60_000 - 60_000);
});

test('tickRemainingMs: running clamps to zero when overrun', () => {
  const startedAt = 1_000_000;
  const now = startedAt + 30 * 60_000;
  const state: PomodoroState = {
    phase: 'focus', status: 'running',
    startedAt, pausedRemainingMs: 0,
    cycleIndex: 0, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.equal(tickRemainingMs(state, SETTINGS, now), 0);
});

test('nextPhase: focus → shortBreak when more cycles remain', () => {
  const state: PomodoroState = {
    phase: 'focus', status: 'running',
    startedAt: 0, pausedRemainingMs: 0,
    cycleIndex: 0, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.deepEqual(nextPhase(state, SETTINGS), { phase: 'shortBreak', cycleIndex: 1 });
});

test('nextPhase: focus → longBreak after final cycle', () => {
  const state: PomodoroState = {
    phase: 'focus', status: 'running',
    startedAt: 0, pausedRemainingMs: 0,
    cycleIndex: 3, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.deepEqual(nextPhase(state, SETTINGS), { phase: 'longBreak', cycleIndex: 0 });
});

test('nextPhase: shortBreak → focus, cycleIndex unchanged', () => {
  const state: PomodoroState = {
    phase: 'shortBreak', status: 'running',
    startedAt: 0, pausedRemainingMs: 0,
    cycleIndex: 2, todayCount: 0, todayDate: '2026-05-07',
  };
  assert.deepEqual(nextPhase(state, SETTINGS), { phase: 'focus', cycleIndex: 2 });
});

test('todayDateString: formats as YYYY-MM-DD with leading zeros', () => {
  const d = new Date(2026, 0, 5).getTime();
  assert.equal(todayDateString(d), '2026-01-05');
});

test('DEFAULT_POMODORO_SETTINGS: standard 25/5/15/4', () => {
  assert.equal(DEFAULT_POMODORO_SETTINGS.focusMin, 25);
  assert.equal(DEFAULT_POMODORO_SETTINGS.shortBreakMin, 5);
  assert.equal(DEFAULT_POMODORO_SETTINGS.longBreakMin, 15);
  assert.equal(DEFAULT_POMODORO_SETTINGS.cycleLength, 4);
  assert.equal(DEFAULT_POMODORO_SETTINGS.soundEnabled, true);
});

// ── advancePomodoro ─────────────────────────────────────────────────────────

const MIN = 60_000;
const NOON = new Date(2026, 7, 18, 12, 0).getTime();
const running = (over: Partial<PomodoroState> = {}): PomodoroState => ({
  phase: 'focus', status: 'running', startedAt: NOON, pausedRemainingMs: 0,
  cycleIndex: 0, todayCount: 2, todayDate: todayDateString(NOON), ...over,
});

test('advancePomodoro: nothing to do before the end, or when not running', () => {
  assert.equal(advancePomodoro(running(), SETTINGS, NOON + 25 * MIN - 1), null);
  assert.equal(advancePomodoro(running({ status: 'paused', startedAt: null }), SETTINGS, NOON + 99 * MIN), null);
});

test('advancePomodoro: the next phase starts at the scheduled end, not when it was noticed', () => {
  const next = advancePomodoro(running(), SETTINGS, NOON + 27 * MIN)!;
  assert.equal(next.phase, 'shortBreak');
  assert.equal(next.status, 'running');
  assert.equal(next.startedAt, NOON + 25 * MIN);
  assert.equal(next.todayCount, 3);
  assert.equal(tickRemainingMs(next, SETTINGS, NOON + 27 * MIN), 3 * MIN);
});

test('advancePomodoro: a break that is already over is not started again', () => {
  const next = advancePomodoro(running(), SETTINGS, NOON + 32 * MIN)!;
  assert.equal(next.phase, 'focus');
  assert.equal(next.startedAt, NOON + 30 * MIN);
  assert.equal(next.todayCount, 3);
});

test('advancePomodoro: hours away count one focus and leave the timer stopped', () => {
  const next = advancePomodoro(running(), SETTINGS, NOON + 6 * 60 * MIN)!;
  assert.equal(next.phase, 'focus');
  assert.equal(next.status, 'idle');
  assert.equal(next.startedAt, null);
  assert.equal(next.todayCount, 3);
  assert.equal(next.cycleIndex, 1);
});

test('advancePomodoro: a focus that ended yesterday is not counted today', () => {
  const next = advancePomodoro(running(), SETTINGS, NOON + 24 * 60 * MIN)!;
  assert.equal(next.todayCount, 0);
  assert.equal(next.todayDate, todayDateString(NOON + 24 * 60 * MIN));
});

test('advancePomodoro: yesterday\'s count does not carry over midnight', () => {
  const start = new Date(2026, 7, 18, 23, 50).getTime();
  const next = advancePomodoro(running({ startedAt: start }), SETTINGS, start + 25 * MIN)!;
  assert.equal(next.todayCount, 1);
});

test('cleanPomodoro: good values pass through, damaged ones become defaults', () => {
  const good = { state: running(), settings: { ...SETTINGS, focusMin: 50, soundEnabled: false } };
  assert.deepEqual(cleanPomodoro(good), good);
  const defaults = { state: DEFAULT_POMODORO_STATE, settings: DEFAULT_POMODORO_SETTINGS };
  for (const bad of [null, 'x', {}, { state: null }, { state: { phase: 'nap', status: 'running' }, settings: { focusMin: 'x', cycleLength: 0 } }]) {
    assert.deepEqual(cleanPomodoro(bad), defaults);
  }
  assert.deepEqual(cleanPomodoro({ settings: { focusMin: 40 } }).settings, { ...DEFAULT_POMODORO_SETTINGS, focusMin: 40 });
});
