/** Every keyboard shortcut the app teaches. The shortcut sheet and the edit-mode
 *  hint list these rows, and App's key handler matches against the same combos,
 *  so a shortcut cannot exist in one and not the other.
 *
 *  Combos are written `mod+Shift+Z`; `mod` is Ctrl or Command. Show them through
 *  `shortcutLabel` (state/platform.ts), never by hand. */
export interface Shortcut {
  id: string;
  group: 'Everywhere' | 'Editing';
  /** First one is the one shown; the rest also work. */
  combos: readonly [string, ...string[]];
  desc: string;
}

export const SHORTCUTS = [
  { id: 'palette', group: 'Everywhere', combos: ['mod+K'], desc: 'Find anything: tiles, settings, profiles, visualizers' },
  { id: 'viz', group: 'Everywhere', combos: ['V'], desc: 'Cycle visualizer style' },
  { id: 'edit', group: 'Everywhere', combos: ['mod+E'], desc: 'Edit layout' },
  { id: 'settings', group: 'Everywhere', combos: ['mod+,'], desc: 'Settings' },
  { id: 'profile', group: 'Everywhere', combos: ['mod+1-9'], desc: 'Switch profile' },
  { id: 'fullscreen', group: 'Everywhere', combos: ['F11'], desc: 'Fullscreen' },
  { id: 'enlarge', group: 'Everywhere', combos: ['Double-click'], desc: 'On a tile\'s title: open it large. Esc puts it back' },
  { id: 'close', group: 'Everywhere', combos: ['Esc'], desc: 'Close the top panel, or leave edit mode' },
  { id: 'help', group: 'Everywhere', combos: ['?'], desc: 'This overlay' },
  { id: 'nudge', group: 'Editing', combos: ['Arrow keys'], desc: 'Move the selected tile one grid step' },
  { id: 'nudgeFine', group: 'Editing', combos: ['Shift+Arrow keys'], desc: 'Move it by about a pixel' },
  { id: 'noSnap', group: 'Editing', combos: ['Alt+Drag'], desc: 'Move or resize without snapping' },
  { id: 'undo', group: 'Editing', combos: ['mod+Z'], desc: 'Undo' },
  { id: 'redo', group: 'Editing', combos: ['mod+Shift+Z', 'mod+Y'], desc: 'Redo' },
] as const satisfies readonly Shortcut[];

export type ShortcutId = typeof SHORTCUTS[number]['id'];

type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/** True when `e` is the shortcut `id`. */
export function matchesShortcut(e: KeyPress, id: ShortcutId): boolean {
  const combos: readonly string[] = SHORTCUTS.find((s) => s.id === id)!.combos;
  return combos.some((combo) => {
    const mods = combo.split('+');
    const key = mods.pop()!;
    const mod = mods.includes('mod');
    if ((e.metaKey || e.ctrlKey) !== mod) return false;
    if (key === '1-9') return /^[1-9]$/.test(e.key);
    // Shift only tells Ctrl+letter pairs apart. Elsewhere it is part of typing
    // the character: `?` needs it, and so do digits on some layouts.
    if (mod && /^[A-Z]$/.test(key) && e.shiftKey !== mods.includes('Shift')) return false;
    return e.key.toLowerCase() === key.toLowerCase();
  });
}
