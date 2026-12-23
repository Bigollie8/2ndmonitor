// ─────────────────────────────────────────────────────────────────────────────
// Auto-update prompt gating — the pure decision behind UpdateToast.
//
// Pure module (no React, no Tauri) so it is node-testable; the toast component
// owns the effects: calling the updater plugin's check(), persisting the
// snooze in the tweaks store, and download/relaunch.
//
// Policy: prompt at most once per offered version per app session, honor a
// 24h snooze per version ("Later"), and never prompt for the version already
// running (the plugin shouldn't offer it, but a misconfigured latest.json
// must not produce an update loop).
// ─────────────────────────────────────────────────────────────────────────────

import { compareVersions } from './appCompat';

export const SNOOZE_MS = 24 * 60 * 60 * 1000;

export interface UpdaterPromptState {
  currentVersion: string;
  /** Version the updater endpoint offered, null when up to date / unreachable. */
  offeredVersion: string | null;
  /** Last version a toast was shown for in THIS session (not persisted). */
  promptedThisSession: string | null;
  /** Persisted "Later" state — version it applies to and when it expires. */
  snoozedVersion: string | null;
  snoozedUntil: number | null;
}

export function shouldPrompt(s: UpdaterPromptState, nowMs: number): boolean {
  if (s.offeredVersion == null) return false;
  if (s.offeredVersion === s.currentVersion) return false;
  if (s.promptedThisSession === s.offeredVersion) return false;
  if (
    s.snoozedVersion === s.offeredVersion
    && s.snoozedUntil != null
    && s.snoozedUntil > nowMs
  ) return false;
  return true;
}

/** Release notes (the changelog section, in Markdown) as plain one-line items:
 *  headings dropped, wrapped bullets rejoined, emphasis and links unwrapped.
 *  Rendered as text, so nothing in a manifest can inject markup. */
export function releaseNoteLines(markdown: string | null): string[] {
  const items: string[] = [];
  let open = false;
  for (const raw of (markdown ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) { open = false; continue; }
    const bullet = /^[-*+]\s+/.exec(line);
    const text = bullet ? line.slice(bullet[0].length) : line;
    if (bullet || !open) items.push(text);
    else items[items.length - 1] += ` ${text}`;
    open = true;
  }
  return items.map((item) => item
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, ''));
}

/** Whole percent downloaded, or null when the server sent no total size. */
export function downloadPercent(received: number, total: number | undefined): number | null {
  return total ? Math.min(100, Math.floor((received / total) * 100)) : null;
}

/** The newest set of highlights the user has not seen, or null. A missing
 *  `lastSeen` is an install from before this was recorded — unless setup never
 *  ran, which makes it a fresh install with nothing to compare against. */
export function highlightsToShow<N extends { version: string }>(s: {
  currentVersion: string; lastSeen: string | null; existingUser: boolean; notes: N[];
}): N | null {
  if (s.lastSeen === null && !s.existingUser) return null;
  return s.notes
    .filter((n) => compareVersions(n.version, s.currentVersion) <= 0
      && (s.lastSeen === null || compareVersions(n.version, s.lastSeen) > 0))
    .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}
