// Settings search: each word of the query is matched on its own against the
// label, hint, keywords and category title, and label hits rank first.
// Pure, so the searches people actually type can be pinned in tests.

/** Words people use for a row that its label and hint do not contain —
 *  synonyms and option names. Keyed by row id; the test keeps it complete. */
export const SETTINGS_KEYWORDS: Record<string, string[]> = {
  'data-health': ['diagnostics', 'offline', 'network', 'refresh', 'problem'],
  'viz-style': ['visualiser', 'milkdrop', 'bars', 'preset', 'effect'],
  'viz-reduce-flashing': ['epilepsy', 'photosensitive', 'seizure', 'strobe', 'flicker', 'calm', 'accessibility'],
  'viz-artbg': ['cover', 'background', 'image'],
  'viz-cloud-backup': ['sync', 'save', 'milkdrop', 'restore'],
  'viz-audio-source': ['sound', 'input', 'microphone', 'app', 'spotify', 'discord', 'music'],
  'viz-sensitivity': ['volume', 'reactive', 'louder', 'boost'],
  'viz-auto-gain': ['volume', 'quiet', 'automatic', 'normalize'],
  'viz-smoothing': ['jumpy', 'calm', 'flicker'],
  'viz-color-override': ['colour', 'palette'],
  'viz-lyrics': ['karaoke', 'words', 'text', 'song'],
  'appearance-surface': ['theme', 'look', 'skin', 'style', 'dark'],
  'appearance-accent': ['colour', 'color', 'palette', 'highlight'],
  'appearance-density': ['compact', 'regular', 'spacious', 'spacing', 'padding'],
  'appearance-clock-format': ['12h', '24h', '12 hour', '24 hour', 'military', 'am pm', 'units'],
  'appearance-ui-scale': ['zoom', 'size', 'bigger', 'smaller', 'text', 'font', 'dpi', 'resolution'],
  'appearance-motion': ['animation', 'animations', 'accessibility', 'reduce motion', 'transitions', 'movement', 'motion sickness'],
  'appearance-glass': ['transparent', 'transparency', 'blur', 'acrylic', 'see through'],
  'appearance-glass-strength': ['transparent', 'transparency', 'opacity', 'blur'],
  'appearance-autohide-topbar': ['title bar', 'menu', 'header', 'autohide'],
  'appearance-fullscreen': ['full screen', 'f11', 'borderless', 'maximize', 'taskbar'],
  'appearance-display': ['screen', 'display', 'second', 'move', 'which monitor', 'home'],
  'appearance-streamer': ['privacy', 'private', 'hide location', 'hide messages', 'notifications', 'obs', 'stream', 'twitch', 'share'],
  'content-library': ['widgets', 'install', 'uninstall', 'manage', 'installed', 'hidden'],
  'market': ['marketplace', 'store', 'shop', 'download', 'bundles', 'get more', 'widgets'],
  'marketplace-community': ['chat', 'people', 'social'],
  'marketplace-profile': ['login', 'log in', 'sign up', 'password', 'user'],
  'marketplace-server': ['url', 'self host', 'pubkey', 'advanced'],
  'account-spotify': ['music', 'queue', 'login', 'connect', 'client id'],
  'account-discord': ['voice', 'login', 'connect', 'notifications', 'client id'],
  'account-homeassistant': ['smart home', 'lights', 'hass', 'token', 'connect'],
  'weather-location': ['city', 'town', 'place', 'forecast', 'gps', 'zip', 'address'],
  'weather-temp-unit': ['celsius', 'fahrenheit', 'degrees', 'units', 'metric', 'imperial'],
  'weather-wind-unit': ['mph', 'kmh', 'km/h', 'units', 'metric', 'imperial'],
  'performance-mode': ['fps', 'battery', 'balanced', 'uncapped', 'gpu', 'cpu', 'slow', 'lag', 'power', 'frame rate'],
  'performance-custom-fps': ['frames', 'hz', 'limit'],
  'performance-custom-dpr': ['quality', 'pixel', 'sharp'],
  'performance-custom-audiohz': ['spectrum', 'cpu'],
  'performance-game-mode': ['gaming', 'games', 'fps', 'lag', 'stutter', 'full screen', 'automatic', 'game mode'],
  'performance-game-ignore': ['game mode', 'exclude', 'exception', 'ignore', 'video'],
  'performance-save-power': ['laptop', 'energy', 'saver', 'unplugged', 'automatic'],
  'system-version': ['about', 'build', 'number'],
  'system-updates': ['upgrade', 'release', 'latest', 'download'],
  'system-autostart': ['boot', 'login', 'autostart', 'start with windows'],
  'system-start-in-tray': ['hidden', 'minimized', 'quiet', 'background', 'autostart'],
  'system-tray': ['tray', 'menu bar', 'dock', 'quit', 'exit', 'minimize', 'background', 'x button'],
  'system-alert-todos': ['alert', 'notification', 'due', 'task', 'alarm', 'popup'],
  'system-alert-pomodoro': ['notification', 'focus', 'break', 'timer', 'sound', 'chime', 'popup'],
  'system-rich-presence': ['status', 'activity', 'privacy'],
  'system-rich-presence-all': ['discord', 'status', 'video', 'chrome', 'privacy'],
  'system-report': ['bug', 'support', 'help', 'contact', 'feedback', 'crash', 'issue'],
  'system-bookmarks': ['youtube', 'netflix', 'video', 'browser', 'links', 'websites'],
  'advanced-perfdebug': ['fps', 'diagnostics', 'developer', 'log'],
  'advanced-audiodebug': ['sound', 'diagnostics', 'developer'],
  'system-browser-signout': ['cookies', 'logout', 'log out', 'netflix', 'youtube', 'privacy', 'clear'],
  'system-licences': ['license', 'credits', 'attribution', 'legal', 'third party'],
  'shortcuts-global': ['hotkey', 'hotkeys', 'keyboard', 'keys', 'keybind', 'mute', 'main monitor'],
  'system-data-sources': ['credits', 'attribution', 'open-meteo', 'terms', 'providers'],
  'privacy-lyrics': ['words', 'karaoke', 'lrclib', 'song'],
  'privacy-lyrics-all': ['video', 'chrome', 'youtube', 'titles'],
  'privacy-lyrics-saved': ['cache', 'history', 'delete', 'clear'],
  'privacy-services': ['network', 'data', 'tracking', 'telemetry', 'servers', 'internet', 'policy'],
  'advanced-crash-log': ['bug', 'error', 'report', 'support'],
  'advanced-onboarding': ['welcome', 'tutorial', 'first run', 'setup', 'wizard'],
  'advanced-reset-layout': ['clear', 'start over', 'delete tiles', 'empty', 'default'],
  'advanced-export': ['backup', 'save', 'transfer'],
  'advanced-backups': ['restore', 'undo', 'recover', 'history', 'copy'],
  'advanced-import': ['restore', 'load', 'transfer'],
  'phone-companion': ['mobile', 'iphone', 'android', 'remote', 'qr', 'pair'],
};

/** Words that carry no meaning in "how do I turn off the tray". */
const FILLER = new Set(['a', 'an', 'and', 'can', 'change', 'do', 'does', 'for', 'how', 'i', 'in', 'is', 'it', 'my', 'of', 'off', 'on', 'or', 'set', 'the', 'to', 'turn', 'where', 'with']);

/** 3 for the label, 2 for a keyword, 1 for the hint or category, 0 for none. */
function wordScore(word: string, label: string, keywords: string, rest: string): number {
  // Short words only count at the start of a word: "am" is not in "streamer".
  const hit = (text: string) => (word.length < 4 ? ` ${text.replace(/[^\p{L}\p{N}/]+/gu, ' ')}`.includes(` ${word}`) : text.includes(word));
  return hit(label) ? 3 : hit(keywords) ? 2 : hit(rest) ? 1 : 0;
}

export function searchSettings<R extends { id: string; label: string; hint?: string }, P extends { title: string; rows: R[] }>(
  panes: P[], query: string,
): { pane: P; rows: R[] }[] {
  const all = query.toLowerCase().split(/[\s,.?!"']+/).filter(Boolean);
  const meaningful = all.filter((w) => !FILLER.has(w));
  const words = meaningful.length ? meaningful : all;
  if (words.length === 0) return [];
  return panes
    .map((pane) => {
      const scored = pane.rows
        .map((row) => {
          const scores = words.map((w) => wordScore(w, row.label.toLowerCase(),
            (SETTINGS_KEYWORDS[row.id] ?? []).join(' '), `${row.hint ?? ''} ${pane.title}`.toLowerCase()));
          return { row, score: scores.includes(0) ? 0 : scores.reduce((a, b) => a + b, 0) };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score);
      return { pane, rows: scored.map((s) => s.row), best: scored[0]?.score ?? 0 };
    })
    .filter((g) => g.rows.length > 0)
    .sort((a, b) => b.best - a.best)
    .map(({ pane, rows }) => ({ pane, rows }));
}
