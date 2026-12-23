// Sends webview failures to crash.log. React's boundaries catch render errors
// and the browser swallows rejected promises, so neither Rust's panic hook nor
// the WebView2 crash handler ever sees them, while the error panel tells
// people the details are in the log.
import { isPhone } from '../phone/env';
import { isTauri } from './tauri';

const FIELD_CAP = 8 * 1024;
/** Redaction runs on the UI thread, so it never sees more than this. */
const REDACT_CAP = 2 * FIELD_CAP;
const PER_MINUTE = 6;
/** The same failure is written again only after this long. */
const REPEAT_MS = 10 * 60_000;

/** Logs get attached to public bug reports: drop URL queries and fragments
 *  (tokens, coordinates) and the account name in home-folder paths. */
export function redactDetail(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]{0,30}:\/\/[^\s?#]*)[?#]\S*/gi, (whole, base: string) =>
      // Stack frames end in :line:column, which is worth keeping, as is the
      // bracket or quote that closes them.
      base + (/(?::\d+){0,2}[)"'>,]{0,4}$/.exec(whole)?.[0] ?? ''))
    .replace(/([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@"'<>]+@/gi, '$1')
    .replace(/([\\/](?:Users|home)[\\/]+)[^\\/\r\n:"'<>|]+/gi, '$1~');
}

export function clip(text: string, max = FIELD_CAP): string {
  return text.length > max ? `${text.slice(0, max)}… (cut)` : text;
}

/** Redact and bound one field. A long text is cut between words, so half a
 *  secret at the cut cannot slip past the patterns. */
export function logField(text: string): string {
  let head = text;
  if (text.length > REDACT_CAP) {
    head = text.slice(0, REDACT_CAP);
    const gap = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'));
    head = `${gap > 0 ? head.slice(0, gap) : head}… (cut)`;
  }
  return clip(redactDetail(head));
}

/** Decides whether a failure is written: each distinct one once per REPEAT_MS
 *  and at most PER_MINUTE in all, so a tile failing in a loop cannot push
 *  everything else out of the log. */
export function createReportGate(): (key: string, now: number) => boolean {
  const seen = new Map<string, number>();
  let recent: number[] = [];
  return (key, now) => {
    for (const [k, at] of seen) if (now - at >= REPEAT_MS) seen.delete(k);
    recent = recent.filter((at) => now - at < 60_000);
    if (seen.has(key) || recent.length >= PER_MINUTE) return false;
    seen.set(key, now);
    recent.push(now);
    return true;
  };
}

const allow = createReportGate();

export function reportError(surface: string, error: unknown, componentStack = ''): void {
  // The log belongs to the PC's app; the server refuses a phone's reports.
  if (!isTauri || isPhone) return;
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  // Chromium reports this through window 'error'; it is benign and frequent.
  if (message.includes('ResizeObserver loop')) return;
  if (!allow(`${surface}\n${message}`, Date.now())) return;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('log_frontend_error', {
      surface: logField(surface),
      message: logField(message),
      stack: logField(error instanceof Error ? error.stack ?? '' : ''),
      componentStack: logField(componentStack),
    }))
    // Never let reporting a failure become the next unhandled rejection.
    .catch((err) => console.warn('crash log unavailable:', err));
}

/** Failures outside React's render: event handlers, timers, promises. */
export function installErrorReporting(): void {
  window.addEventListener('error', (e) => reportError('window', e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));
}
