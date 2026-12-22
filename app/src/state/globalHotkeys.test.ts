import { test } from 'node:test';
import assert from 'node:assert/strict';

import { assignHotkey, captureHotkey, hotkeyLabel, parseGlobalHotkeys, stepId } from './globalHotkeys';

const press = (code: string, key: string, mods = '') => ({
  code, key,
  ctrlKey: mods.includes('C'), altKey: mods.includes('A'), shiftKey: mods.includes('S'), metaKey: mods.includes('M'),
});
const keysOf = (...args: Parameters<typeof press>) => {
  const r = captureHotkey(press(...args), false);
  return r.kind === 'keys' ? r.keys : r.kind;
};

test('captureHotkey: a letter needs two modifiers, one of them not Shift', () => {
  assert.equal(keysOf('KeyP', 'p', 'CA'), 'Control+Alt+KeyP');
  assert.equal(keysOf('KeyP', 'P', 'CS'), 'Control+Shift+KeyP');
  assert.equal(keysOf('KeyC', 'c', 'C'), 'refused'); // would take Copy from every app
  assert.equal(keysOf('KeyV', 'v'), 'refused');
  assert.equal(keysOf('KeyV', 'V', 'S'), 'refused');
});

test('captureHotkey: function keys need one modifier, F13 and up none, Alt+F4 never', () => {
  assert.equal(keysOf('F9', 'F9'), 'refused');
  assert.equal(keysOf('F9', 'F9', 'S'), 'refused');
  assert.equal(keysOf('F9', 'F9', 'A'), 'Alt+F9');
  assert.equal(keysOf('F4', 'F4', 'A'), 'refused');
  assert.equal(keysOf('F13', 'F13'), 'F13');
});

test('captureHotkey: waits while only modifiers are down, refuses keys it cannot register everywhere', () => {
  assert.equal(keysOf('ControlLeft', 'Control', 'C'), 'waiting');
  assert.equal(keysOf('BracketLeft', '[', 'CA'), 'refused');
});

test('captureHotkey: Windows registers the letter on the key cap, a Mac the key position', () => {
  // The key an AZERTY keyboard labels A sits where QWERTY has Q.
  const e = press('KeyQ', 'a', 'CA');
  assert.deepEqual(captureHotkey(e, false), { kind: 'keys', keys: 'Control+Alt+KeyA' });
  assert.deepEqual(captureHotkey(e, true), { kind: 'keys', keys: 'Control+Alt+KeyQ' });
  // Ctrl+Alt turns some letters into symbols; the key itself still counts.
  assert.equal(keysOf('KeyE', '€', 'CA'), 'Control+Alt+KeyE');
});

test('parseGlobalHotkeys: keeps only shortcuts the recorder could have made', () => {
  assert.deepEqual(parseGlobalHotkeys({
    toggleHub: 'Control+Alt+KeyH', vizNext: 'KeyV', streamer: 7, nonsense: 'Control+Alt+KeyN', profileNext: 'Control+Alt+Banana',
  }), { toggleHub: 'Control+Alt+KeyH' });
  assert.deepEqual(parseGlobalHotkeys(null), {});
});

test('assignHotkey: a shortcut moves to its new action instead of being in two places', () => {
  const map = { toggleHub: 'Control+Alt+KeyH' };
  assert.deepEqual(assignHotkey(map, 'streamer', 'Control+Alt+KeyH'), { streamer: 'Control+Alt+KeyH' });
  assert.deepEqual(assignHotkey(map, 'toggleHub', null), {});
  assert.deepEqual(map, { toggleHub: 'Control+Alt+KeyH' });
});

test('hotkeyLabel: reads like the keys on the keyboard', () => {
  assert.equal(hotkeyLabel('Control+Alt+KeyP', false), 'Ctrl+Alt+P');
  assert.equal(hotkeyLabel('Super+Shift+Digit2', false), 'Win+Shift+2');
  assert.equal(hotkeyLabel('Control+Alt+ArrowRight', false), 'Ctrl+Alt+→');
  assert.equal(hotkeyLabel('Control+Super+KeyP', true), '⌃⌘P');
});

test('stepId: wraps both ways, and starts at an end when the current one is gone', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(stepId(ids, 'c', 1), 'a');
  assert.equal(stepId(ids, 'a', -1), 'c');
  assert.equal(stepId(ids, 'gone', 1), 'a');
  assert.equal(stepId(ids, 'gone', -1), 'c');
  assert.equal(stepId([], 'a', 1), null);
});
