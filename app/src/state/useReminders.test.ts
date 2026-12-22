import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AlertLayer } from '../components/AlertLayer';
import type { Todo } from '../types';
import { dismissAlert, readAlerts } from './alerts';
import { setWindowHidden } from './framePace';
import { DEFAULT_POMODORO_SETTINGS, DEFAULT_POMODORO_STATE, type PomodoroState } from './pomodoro';
import { SNOOZE_MS } from './todos';
import { useReminders } from './useReminders';

const MIN = 60_000;
const NOON = new Date(2026, 7, 18, 12, 0).getTime();
const HOLD = 20_000;
const todo = (id: string, dueAt: number): Todo => ({ id, text: id, done: false, createdAt: 1, dueAt });
const step = (fn: () => void) => act(async () => { fn(); });

/** App in small: the hook, the layer, and the state they write to. */
async function mount(t: TestContext, initial: { todos?: Todo[]; pomodoro?: PomodoroState }) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON });
  const now = { todos: [] as Todo[], pomodoro: DEFAULT_POMODORO_STATE };
  function Hub() {
    const [todos, setTodos] = useState(initial.todos ?? []);
    const [state, setPomodoroState] = useState(initial.pomodoro ?? DEFAULT_POMODORO_STATE);
    const [pomodoro, setPomodoro] = useState({ state, settings: { ...DEFAULT_POMODORO_SETTINGS, soundEnabled: false } });
    if (pomodoro.state !== state) setPomodoro({ ...pomodoro, state });
    Object.assign(now, { todos, pomodoro: state });
    useReminders({ enabled: true, todos, setTodos, pomodoro, setPomodoroState, todoAlerts: true, pomodoroAlerts: true });
    return createElement(AlertLayer, { accent: '#fff', streamer: false });
  }
  let tree!: ReactTestRenderer;
  t.after(async () => {
    await step(() => tree.unmount());
    for (const a of [...readAlerts()]) dismissAlert(a.key);
    setWindowHidden(false);
  });
  await step(() => { tree = create(createElement(Hub)); });
  return {
    now,
    // In small steps: inside one mocked tick, Date already reads the end of it.
    tick: async (ms: number) => {
      for (let left = ms; left > 0; left -= 1_000) await step(() => t.mock.timers.tick(Math.min(1_000, left)));
    },
    press: (label: string) => step(() => tree.root.findAll((n) => n.type === 'button' && n.children.includes(label))[0]!.props.onClick()),
  };
}

test('a due todo raises one alert and is stamped once it has been on screen', async (t) => {
  const hub = await mount(t, { todos: [todo('a', NOON + MIN)] });
  await hub.tick(MIN - 1_000);
  assert.equal(readAlerts().length, 0);
  await hub.tick(1_000);
  assert.deepEqual(readAlerts().map((a) => a.title), ['a']);
  assert.equal(hub.now.todos[0]!.remindedAt, undefined);
  await hub.tick(HOLD);
  assert.equal(hub.now.todos[0]!.remindedAt, NOON + MIN + HOLD);
  await hub.tick(5 * MIN);
  assert.equal(readAlerts().length, 1);
});

test('a todo that comes due while the window is hidden waits for it', async (t) => {
  const hub = await mount(t, { todos: [todo('a', NOON + MIN)] });
  await step(() => setWindowHidden(true));
  await hub.tick(30 * MIN);
  assert.equal(hub.now.todos[0]!.remindedAt, undefined);
  await step(() => setWindowHidden(false));
  assert.equal(readAlerts().length, 1);
  await hub.tick(HOLD);
  assert.notEqual(hub.now.todos[0]!.remindedAt, undefined);
});

test('Dismiss all stamps every todo', async (t) => {
  const hub = await mount(t, { todos: [todo('a', NOON - 3), todo('b', NOON - 2), todo('c', NOON - 1)] });
  assert.equal(readAlerts().length, 3);
  await hub.press('Dismiss all');
  assert.deepEqual(hub.now.todos.map((x) => x.remindedAt), [NOON, NOON, NOON]);
  await hub.tick(5 * MIN);
  assert.equal(readAlerts().length, 0);
});

test('Done and Snooze write the todo they belong to', async (t) => {
  const hub = await mount(t, { todos: [todo('a', NOON - 2), todo('b', NOON - 1)] });
  await hub.press('Done');
  assert.deepEqual(hub.now.todos.map((x) => x.done), [false, true]);
  await hub.press('Snooze 10 min');
  assert.equal(hub.now.todos[0]!.dueAt, NOON + SNOOZE_MS);
  assert.equal(hub.now.todos[0]!.remindedAt, undefined);
  assert.equal(readAlerts().length, 0);
  await hub.tick(SNOOZE_MS);
  assert.deepEqual(readAlerts().map((a) => a.title), ['a']);
});

test('a Pomodoro moves on and says so without its tile', async (t) => {
  const hub = await mount(t, { pomodoro: { ...DEFAULT_POMODORO_STATE, status: 'running', startedAt: NOON } });
  await hub.tick(25 * MIN);
  assert.equal(hub.now.pomodoro.phase, 'shortBreak');
  assert.equal(hub.now.pomodoro.todayCount, 1);
  assert.deepEqual(readAlerts().map((a) => a.title), ['Focus done, take a break']);
  await hub.press('Skip break');
  assert.equal(hub.now.pomodoro.phase, 'focus');
  assert.equal(readAlerts().length, 0);
});
