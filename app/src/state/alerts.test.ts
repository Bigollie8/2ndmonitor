import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { dismissAlert, raiseAlert, readAlerts, retainAlerts, subscribeAlerts } from './alerts';

const mk = (key: string, source: 'todo' | 'pomodoro' = 'todo') => ({ key, source, label: 'l', title: key, actions: [] });

afterEach(() => { for (const a of [...readAlerts()]) dismissAlert(a.key); });

test('raising the same key twice shows it once and says so', () => {
  assert.equal(raiseAlert(mk('a')), true);
  assert.equal(raiseAlert(mk('a')), false);
  assert.deepEqual(readAlerts().map((a) => a.key), ['a']);
});

test('newer alerts have a higher sequence, even after others were dismissed', () => {
  raiseAlert(mk('a'));
  const first = readAlerts()[0]!.seq;
  dismissAlert('a');
  raiseAlert(mk('b'));
  assert.ok(readAlerts()[0]!.seq > first);
});

test('retainAlerts drops only the stale alerts of its own source', () => {
  raiseAlert(mk('a')); raiseAlert(mk('b')); raiseAlert(mk('p', 'pomodoro'));
  retainAlerts('todo', new Set(['b']));
  assert.deepEqual(readAlerts().map((a) => a.key), ['b', 'p']);
});

test('listeners hear changes only: a new array each time, none for a no-op', () => {
  let calls = 0;
  const off = subscribeAlerts(() => { calls++; });
  raiseAlert(mk('a'));
  const list = readAlerts();
  raiseAlert(mk('a')); dismissAlert('nope'); retainAlerts('todo', new Set(['a']));
  assert.equal(calls, 1);
  assert.equal(readAlerts(), list);
  off();
  dismissAlert('a');
  assert.equal(calls, 1);
});
