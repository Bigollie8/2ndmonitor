// Global shortcuts: which actions have one, which key combinations are allowed,
// and handing the list to src-tauri/src/hotkeys.rs, which registers it.

export const HOTKEY_ACTIONS = [
  { id: 'toggleHub', label: 'Show or hide the hub' },
  { id: 'profileNext', label: 'Next profile' },
  { id: 'profilePrev', label: 'Previous profile' },
  { id: 'vizNext', label: 'Next visualizer' },
  { id: 'streamer', label: 'Streamer mode on or off' },
  { id: 'discordMute', label: 'Mute or unmute Discord' },
] as const;

export type HotkeyAction = typeof HOTKEY_ACTIONS[number]['id'];
/** Action to keys, written `Control+Alt+KeyP`. No entry = no shortcut. */
export type GlobalHotkeys = Partial<Record<HotkeyAction, string>>;

type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

export type Capture =
  | { kind: 'waiting' }
  | { kind: 'refused'; why: string }
  | { kind: 'keys'; keys: string };

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS']);
/** Punctuation is left out: which key that is differs between layouts. */
const KEY = /^(Key[A-Z]|Digit\d|Numpad\d|F([1-9]|1\d|2[0-4])|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|Delete|Space)$/;

/** Why these keys may not be a global shortcut, or null. A global shortcut is
 *  taken away from every other program, so the bar is high. */
function refusal(mods: string[], key: string): string | null {
  if (!KEY.test(key)) return 'Use a letter, number, arrow or function key.';
  const fn = /^F(\d+)$/.exec(key);
  if (fn && Number(fn[1]) >= 13) return null;
  if (key === 'F4' && mods.join() === 'Alt') return 'Alt+F4 closes windows.';
  const strong = mods.some((m) => m !== 'Shift');
  if (fn) return strong ? null : 'Add Ctrl or Alt, so the key keeps working in other programs.';
  return strong && mods.length >= 2 ? null : 'Hold two of Ctrl, Alt and Shift, so other programs keep their own shortcuts.';
}

/** What a key press means while a shortcut is being recorded. */
export function captureHotkey(e: KeyPress, mac: boolean): Capture {
  if (MODIFIER_KEYS.has(e.key)) return { kind: 'waiting' };
  // Windows registers the letter printed on the key, macOS the key's position.
  const key = !mac && /^[a-z]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.code;
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super']
    .filter((m): m is string => !!m);
  const why = refusal(mods, key);
  return why ? { kind: 'refused', why } : { kind: 'keys', keys: [...mods, key].join('+') };
}

export function parseGlobalHotkeys(raw: unknown): GlobalHotkeys {
  const out: GlobalHotkeys = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const { id } of HOTKEY_ACTIONS) {
    const keys = (raw as Record<string, unknown>)[id];
    if (typeof keys !== 'string') continue;
    const mods = keys.split('+');
    const key = mods.pop()!;
    if (mods.every((m) => ['Control', 'Alt', 'Shift', 'Super'].includes(m)) && refusal(mods, key) === null) out[id] = keys;
  }
  return out;
}

export function assignHotkey(map: GlobalHotkeys, action: HotkeyAction, keys: string | null): GlobalHotkeys {
  const next = Object.fromEntries(Object.entries(map).filter(([id, k]) => id !== action && k !== keys)) as GlobalHotkeys;
  if (keys) next[action] = keys;
  return next;
}

const ARROWS: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

export function hotkeyLabel(keys: string, mac: boolean): string {
  const mods = keys.split('+');
  const code = mods.pop()!;
  const key = ARROWS[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
  const names: Record<string, string> = mac
    ? { Control: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' }
    : { Control: 'Ctrl', Super: 'Win' };
  return [...mods.map((m) => names[m] ?? m), key].join(mac ? '' : '+');
}

/** The id `step` places after `current`, wrapping round. */
export function stepId(ids: readonly string[], current: string, step: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const i = ids.indexOf(current);
  if (i === -1) return ids[step === 1 ? 0 : ids.length - 1]!;
  return ids[(i + step + ids.length) % ids.length]!;
}

export type HotkeyProblems = Partial<Record<HotkeyAction, string>>;

// One at a time and in order: two overlapping lists would register both.
let queue: Promise<unknown> = Promise.resolve();

/** Register exactly these shortcuts. Resolves to the ones that were refused. */
export function pushGlobalHotkeys(map: GlobalHotkeys): Promise<HotkeyProblems> {
  const run = queue.then(async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    const bindings = Object.entries(map).map(([action, keys]) => ({ action, keys }));
    const problems = await invoke<{ action: HotkeyAction; message: string }[]>('set_global_hotkeys', { bindings });
    return Object.fromEntries(problems.map((p) => [p.action, p.message])) as HotkeyProblems;
  });
  queue = run.catch(() => {});
  return run;
}
