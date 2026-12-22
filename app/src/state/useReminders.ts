import { useEffect, useRef } from 'react';
import type { Todo } from '../types';
import { raiseAlert, retainAlerts } from './alerts';
import { playChime } from './chime';
import { subscribeVisibility } from './framePace';
import {
  advancePomodoro, nextPhase, phaseDurationMs, PHASE_COLORS, PHASE_LABELS,
  type PomodoroPhase, type PomodoroSettings, type PomodoroState,
} from './pomodoro';
import { fmtWhen, markReminded, pendingReminders, setDue, SNOOZE_MS } from './todos';

/** Longest wait between checks. Timers stop while the PC sleeps, so one long
 *  timeout would come back late by however long that was. */
const MAX_WAIT_MS = 30_000;

export interface RemindersOptions {
  /** False until the saved settings have loaded. */
  enabled: boolean;
  todos: Todo[];
  setTodos: (next: Todo[]) => void;
  pomodoro: { state: PomodoroState; settings: PomodoroSettings };
  setPomodoroState: (next: PomodoroState) => void;
  todoAlerts: boolean;
  pomodoroAlerts: boolean;
}

const todoKey = (t: Todo) => `todo:${t.id}:${t.dueAt}`;
/** Changes whenever the timer is paused, reset, skipped or restarted, which is
 *  what takes a phase alert down once the user has dealt with it in the tile. */
const pomodoroKey = (s: PomodoroState) => `pomodoro:${s.phase}:${s.startedAt}`;

/** The app's only todo reminder and Pomodoro scheduler. Runs in App, so both
 *  work whichever tiles are on screen. Causes no re-render of its own. */
export function useReminders(options: RemindersOptions): void {
  const live = useRef(options);
  live.current = options;
  const { enabled, todos, pomodoro, todoAlerts, pomodoroAlerts } = options;

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Two writes can come before the next render ("Dismiss all"), so each has
    // to see the one before it.
    const putTodos = (next: Todo[]) => {
      live.current = { ...live.current, todos: next };
      live.current.setTodos(next);
    };
    const putPomodoro = (next: PomodoroState) => {
      live.current = { ...live.current, pomodoro: { ...live.current.pomodoro, state: next } };
      live.current.setPomodoroState(next);
    };
    /** Start `phase` afresh from the moment the button is pressed. */
    const startNow = (phase: Pick<PomodoroState, 'phase' | 'cycleIndex'>) => putPomodoro({
      ...live.current.pomodoro.state, ...phase, status: 'running', startedAt: Date.now(), pausedRemainingMs: 0,
    });

    const raisePhaseAlert = (finished: PomodoroPhase, state: PomodoroState) => {
      const { settings } = live.current.pomodoro;
      const minutes = phaseDurationMs(state.phase, settings) / 60_000;
      const start = { label: `Start ${state.phase === 'focus' ? 'focus' : 'break'} now`, run: () => startNow({ phase: state.phase, cycleIndex: state.cycleIndex }) };
      raiseAlert({
        key: pomodoroKey(state), source: 'pomodoro', label: 'Pomodoro', color: PHASE_COLORS[state.phase],
        ...(state.status === 'idle' ? {
          title: 'Ready for the next focus?',
          body: 'The timer stopped while you were away.',
          actions: [start],
        } : finished === 'focus' ? {
          title: 'Focus done, take a break',
          body: `${PHASE_LABELS[state.phase]}, ${minutes} min`,
          actions: [start, { label: 'Skip break', run: () => startNow(nextPhase(state, settings)) }],
        } : {
          title: 'Break over, back to focus',
          body: `Focus, ${minutes} min`,
          actions: [start, {
            label: 'Not yet',
            run: () => putPomodoro({ ...live.current.pomodoro.state, status: 'idle', startedAt: null, pausedRemainingMs: 0 }),
          }],
        }),
      });
    };

    const raiseTodoAlert = (todo: Todo, now: number) => raiseAlert({
      key: todoKey(todo), source: 'todo', label: 'Todo due', title: todo.text, privateTitle: 'A todo is due',
      body: `Due ${fmtWhen(todo.dueAt!, now)}`,
      actions: [
        { label: 'Done', run: () => putTodos(markReminded(live.current.todos, new Set([todo.id]), Date.now()).map((t) => (t.id === todo.id ? { ...t, done: true } : t))) },
        { label: 'Snooze 10 min', run: () => putTodos(setDue(live.current.todos, todo.id, Date.now() + SNOOZE_MS)) },
      ],
      onSeen: () => putTodos(markReminded(live.current.todos, new Set([todo.id]), Date.now())),
    });

    const check = () => {
      clearTimeout(timer);
      const now = Date.now();
      const { state, settings } = live.current.pomodoro;
      const advanced = advancePomodoro(state, settings, now);
      const current = advanced ?? state;
      retainAlerts('pomodoro', new Set(live.current.pomodoroAlerts ? [pomodoroKey(current)] : []));
      if (advanced) {
        putPomodoro(advanced);
        if (live.current.pomodoroAlerts) raisePhaseAlert(state.phase, advanced);
        if (settings.soundEnabled) playChime();
      }

      const list = live.current.todos;
      const due = list.filter((t) => !t.done && t.dueAt != null && t.dueAt <= now);
      retainAlerts('todo', new Set(live.current.todoAlerts ? due.map(todoKey) : []));
      if (live.current.todoAlerts) {
        // Latest deadline last: the newest alert is the one shown.
        for (const t of pendingReminders(list, now).sort((a, b) => a.dueAt! - b.dueAt!)) raiseTodoAlert(t, now);
      }

      const waits = list.filter((t) => !t.done && t.dueAt != null && t.dueAt > now).map((t) => t.dueAt! - now);
      if (current.status === 'running' && current.startedAt != null) {
        waits.push(current.startedAt + phaseDurationMs(current.phase, settings) - now);
      }
      timer = setTimeout(check, Math.max(50, Math.min(MAX_WAIT_MS, ...waits)));
    };
    check();
    const offVisibility = subscribeVisibility(check);
    return () => { clearTimeout(timer); offVisibility(); };
  }, [enabled, todos, pomodoro, todoAlerts, pomodoroAlerts]);
}
