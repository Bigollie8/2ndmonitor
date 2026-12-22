/** Whether this build is running on macOS. Drives UI copy/paths that
 *  genuinely differ by OS (preset/visualizer folder hints, a few Settings
 *  strings) — never user-agent sniffing, and never a second platform
 *  mechanism: this reads the same build-time signal Task 3's
 *  `__SANDBOX_ORIGIN__` uses (see vite.config.ts's `define` block).
 *
 *  The `typeof __IS_MAC__ !== 'undefined'` guard + `process.platform`
 *  fallback mirrors sandbox-html.ts's `SANDBOX_ORIGIN` exactly, and for the
 *  same reason: `tsx` (which runs `npm test` and `gen:sandbox`) does not
 *  evaluate Vite's `define`, so a bare `__IS_MAC__` reference would throw
 *  `ReferenceError` there. Centralizing the guard here means every call site
 *  imports one resolved boolean instead of repeating the `typeof` dance. */
export const IS_MAC: boolean =
  typeof __IS_MAC__ !== 'undefined'
    ? __IS_MAC__
    : (globalThis as { process?: { platform?: string } }).process?.platform === 'darwin';

/** A shortcut as this platform's users know it: `mod+Shift+Z` reads
 *  `Ctrl+Shift+Z` on Windows and `⇧⌘Z` on a Mac (modifiers in Apple's order). */
export function shortcutLabel(combo: string, mac: boolean = IS_MAC): string {
  const mods = combo.split('+');
  const key = mods.pop()!;
  if (!mac) return [...mods.map((m) => (m === 'mod' ? 'Ctrl' : m)), key].join('+');
  const symbols = [['Alt', '⌥'], ['Shift', '⇧'], ['mod', '⌘']]
    .filter(([name]) => mods.includes(name!)).map(([, symbol]) => symbol).join('');
  // Words ("Drag", "Arrow keys") need a gap after the symbol; single keys do not.
  return symbols && key.length > 3 ? `${symbols} ${key}` : symbols + key;
}
