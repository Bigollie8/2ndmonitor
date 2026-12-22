import { test } from 'node:test';
import assert from 'node:assert/strict';

import { shortcutLabel } from './platform';
import { matchesShortcut } from './shortcuts';

const press = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) =>
  ({ key, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

test('shortcutLabel: spells keys out on Windows and uses the symbols on a Mac', () => {
  assert.equal(shortcutLabel('mod+E', false), 'Ctrl+E');
  assert.equal(shortcutLabel('mod+Shift+Z', false), 'Ctrl+Shift+Z');
  assert.equal(shortcutLabel('mod+1-9', false), 'Ctrl+1-9');
  assert.equal(shortcutLabel('mod+,', true), '⌘,');
  assert.equal(shortcutLabel('mod+Shift+Z', true), '⇧⌘Z');
  assert.equal(shortcutLabel('Alt+Drag', true), '⌥ Drag');
  assert.equal(shortcutLabel('F11', true), 'F11');
});

test('matchesShortcut: Ctrl and Command both work, Caps Lock does not break letters', () => {
  assert.ok(matchesShortcut(press('e', { ctrlKey: true }), 'edit'));
  assert.ok(matchesShortcut(press('E', { metaKey: true }), 'edit'));
  assert.ok(!matchesShortcut(press('e'), 'edit'));
  assert.ok(!matchesShortcut(press('E', { ctrlKey: true, shiftKey: true }), 'edit'));
});

test('matchesShortcut: undo and redo do not overlap', () => {
  const z = press('z', { ctrlKey: true });
  const shiftZ = press('Z', { ctrlKey: true, shiftKey: true });
  assert.deepEqual([matchesShortcut(z, 'undo'), matchesShortcut(z, 'redo')], [true, false]);
  assert.deepEqual([matchesShortcut(shiftZ, 'undo'), matchesShortcut(shiftZ, 'redo')], [false, true]);
  assert.ok(matchesShortcut(press('y', { ctrlKey: true }), 'redo'));
});

test('matchesShortcut: profiles 1 to 9, and plain keys only without a modifier', () => {
  assert.ok(matchesShortcut(press('9', { ctrlKey: true }), 'profile'));
  assert.ok(matchesShortcut(press('1', { ctrlKey: true, shiftKey: true }), 'profile')); // AZERTY
  assert.ok(!matchesShortcut(press('0', { ctrlKey: true }), 'profile'));
  assert.ok(matchesShortcut(press('?', { shiftKey: true }), 'help'));
  assert.ok(matchesShortcut(press('v'), 'viz'));
  assert.ok(!matchesShortcut(press('v', { ctrlKey: true }), 'viz'));
});
