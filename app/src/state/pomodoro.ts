/** Pomodoro timer types + pure helpers. All time math is wall-clock derived so
 *  backgrounded tabs don't drift. The tile only draws the timer; what moves it
 *  to the next phase is useReminders, in App, so it runs without the tile. */
import { localDay } from './clock';

export type PomodoroPhase = 'focus' | 'shortBreak' | 'longBreak';

export const PHASE_COLORS: Record<PomodoroPhase, string> = {
  focus: '#fb7185',
  shortBreak: '#22d3ee',
  longBreak: '#a78bfa',
};

export const PHASE_LABELS: Record<PomodoroPhase, string> = {
  focus: 'Focus',
  shortBreak: 'Short break',
  longBreak: 'Long break',
};

export type PomodoroStatus = 'idle' | 'running' | 'paused';

export interface PomodoroState {
  phase: PomodoroPhase;
  status: PomodoroStatus;
  startedAt: number | null;
  pausedRemainingMs: number;
  cycleIndex: number;
  todayCount: number;
  todayDate: string;
}

export interface PomodoroSettings {
  focusMin: number;
  shortBreakMin: number;
  longBreakMin: number;
  cycleLength: number;
  soundEnabled: boolean;
}

export const DEFAULT_POMODORO_SETTINGS: PomodoroSettings = {
  focusMin: 25,
  shortBreakMin: 5,
  longBreakMin: 15,
  cycleLength: 4,
  soundEnabled: true,
};

export const DEFAULT_POMODORO_STATE: PomodoroState = {
  phase: 'focus',
  status: 'idle',
  startedAt: null,
  pausedRemainingMs: 0,
  cycleIndex: 0,
  todayCount: 0,
  todayDate: '',
};

export function phaseDurationMs(phase: PomodoroPhase, settings: PomodoroSettings): number {
  if (phase === 'focus') return settings.focusMin * 60_000;
  if (phase === 'shortBreak') return settings.shortBreakMin * 60_000;
  return settings.longBreakMin * 60_000;
}

export function tickRemainingMs(state: PomodoroState, settings: PomodoroSettings, now: number): number {
  const total = phaseDurationMs(state.phase, settings);
  if (state.status === 'idle') return total;
  if (state.status === 'paused') return state.pausedRemainingMs;
  if (state.startedAt == null) return total;
  return Math.max(0, total - (now - state.startedAt));
}

export function nextPhase(state: PomodoroState, settings: PomodoroSettings): { phase: PomodoroPhase; cycleIndex: number } {
  if (state.phase === 'focus') {
    const nextCycle = state.cycleIndex + 1;
    if (nextCycle >= settings.cycleLength) {
      return { phase: 'longBreak', cycleIndex: 0 };
    }
    return { phase: 'shortBreak', cycleIndex: nextCycle };
  }
  return { phase: 'focus', cycleIndex: state.cycleIndex };
}

/** The state after every phase that has ended by `now`, or null while the
 *  current one is still going. Phases follow the schedule: the next one began
 *  when the last one ended, not when the app noticed. Only the phase that was
 *  running counts towards today. A whole focus phase that also went by means
 *  nobody was there (PC asleep, app closed), so the timer stops before it. */
export function advancePomodoro(state: PomodoroState, settings: PomodoroSettings, now: number): PomodoroState | null {
  if (state.status !== 'running' || state.startedAt == null) return null;
  const firstEnd = state.startedAt + phaseDurationMs(state.phase, settings);
  if (!(firstEnd <= now)) return null;
  const today = localDay(now);
  const counted = state.phase === 'focus' && localDay(firstEnd) === today ? 1 : 0;
  const base: PomodoroState = {
    ...state, pausedRemainingMs: 0, todayDate: today,
    todayCount: (state.todayDate === today ? state.todayCount : 0) + counted,
  };
  let next = { ...base, ...nextPhase(state, settings), startedAt: firstEnd };
  while (next.startedAt + phaseDurationMs(next.phase, settings) <= now) {
    if (next.phase === 'focus') return { ...next, status: 'idle', startedAt: null };
    next = { ...next, ...nextPhase(next, settings), startedAt: next.startedAt + phaseDurationMs(next.phase, settings) };
  }
  return next;
}

export { localDay as todayDateString };
