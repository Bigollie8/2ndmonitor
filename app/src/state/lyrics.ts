import { useEffect, useState } from 'react';

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface LrcLine { tsMs: number; text: string }

/** `idle`: nothing is playing, or the native side hasn't said anything yet. */
export type LyricsStatus = 'idle' | 'loading' | 'found' | 'none' | 'unavailable';

export interface LyricsState {
  /** The track this is about, whatever the status. */
  trackKey: string | null;
  status: LyricsStatus;
  syncedLines: LrcLine[];
  plainLines: string[];
  instrumental: boolean;
  /** Why this track was not looked up: lookups are off, or its app is one we
   *  only name with permission (Settings → Privacy). Null otherwise. */
  skipped: 'off' | 'source' | null;
}

const EMPTY: LyricsState = { trackKey: null, status: 'idle', syncedLines: [], plainLines: [], instrumental: false, skipped: null };

interface LyricsPayload {
  track_key: string;
  status: Exclude<LyricsStatus, 'idle'>;
  synced_lrc: string | null;
  plain_lyrics: string | null;
  instrumental: boolean;
}

/** Parse LRC into [{ tsMs, text }]. Multiple [mm:ss.xx] tags on one line emit
 *  multiple entries. Tag lines like [ar:...], [ti:...], [length:...] are dropped. */
export function parseLrc(lrc: string): LrcLine[] {
  if (!lrc) return [];
  const lines = lrc.split(/\r?\n/);
  const out: LrcLine[] = [];
  // [mm:ss.xx] or [mm:ss]
  const tsRe = /\[(\d+):(\d{1,2}(?:\.\d+)?)\]/g;
  // tag line: [name:value]
  const tagRe = /^\[(?:ar|ti|al|by|length|offset|re|ve|tool|au|lr|t_time):/i;
  for (const raw of lines) {
    if (!raw) continue;
    if (tagRe.test(raw)) continue;
    // Collect all leading timestamps (handle e.g. "[00:01.50][00:30.00]chorus").
    const stamps: number[] = [];
    let lastIdx = 0;
    tsRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = tsRe.exec(raw)) !== null) {
      // Only count timestamps that form a contiguous prefix.
      if (m.index !== lastIdx) break;
      const mm = parseInt(m[1]!, 10);
      const ss = parseFloat(m[2]!);
      stamps.push(Math.round((mm * 60 + ss) * 1000));
      lastIdx = m.index + m[0]!.length;
    }
    if (stamps.length === 0) continue;
    const text = raw.slice(lastIdx).trim();
    for (const ts of stamps) out.push({ tsMs: ts, text });
  }
  out.sort((a, b) => a.tsMs - b.tsMs);
  return out;
}

/** Shown when the player names no artist. The native key has nothing there. */
export const UNKNOWN_ARTIST = 'Unknown artist';

/** Mirrors lyrics.rs `track_key()` — `artist|title|album`, trimmed — so the
 *  frontend can check WHOSE lyrics the store currently holds (0.9.7). The
 *  store holds the last looked-up track, so a video
 *  session (Netflix in a browser via GSMTC) with no LRCLIB match leaves the
 *  previous song's lines cached — and without this check they replayed over
 *  the visualizer against the video's playback position. Null when there is
 *  no meaningful track to match (no title). */
export function trackKeyOf(
  t: { title?: string | null; artist?: string | null; album?: string | null } | null | undefined,
): string | null {
  const title = t?.title?.trim();
  if (!title) return null;
  const artist = (t?.artist ?? '').trim();
  return `${artist === UNKNOWN_ARTIST ? '' : artist}|${title}|${(t?.album ?? '').trim()}`;
}

/** What the lyrics view shows for the playing track. Lines are shown only when
 *  they belong to it: until the store has caught up with a track change, it
 *  still holds the previous song. */
export function lyricsViewState(lyrics: LyricsState, currentKey: string | null): LyricsStatus | 'skipped' {
  if (!currentKey) return 'idle';
  if (lyrics.skipped) return 'skipped';
  if (lyrics.trackKey !== currentKey) return 'loading';
  return lyrics.status;
}

/** Ask again now after an `unavailable`. */
export function retryLyrics(): void {
  if (!isTauri) return;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('lyrics_retry'))
    .catch((err) => console.warn('lyrics_retry failed', err));
}

/** Returns the current synced-line index, or -1 if before the first line. */
export function currentLineIndex(lines: LrcLine[], positionSecs: number): number {
  if (lines.length === 0) return -1;
  const ms = positionSecs * 1000;
  let lo = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.tsMs <= ms) lo = i; else break;
  }
  return lo;
}

// Module-level store. The Tauri event bus broadcasts `lyrics:update` once per
// track change with no replay, so a per-component listener that mounts late
// (e.g. when the user finally clicks the Lyrics tab) misses it. Sharing one
// listener + state across all consumers fixes that race.
let storeState: LyricsState = EMPTY;
const subscribers = new Set<() => void>();
let listenersAttached = false;
let attachInFlight: Promise<void> | null = null;

function setStoreState(next: LyricsState) {
  storeState = next;
  for (const fn of subscribers) fn();
}

function attachListenersOnce(): Promise<void> {
  if (listenersAttached) return Promise.resolve();
  if (attachInFlight) return attachInFlight;
  if (!isTauri) return Promise.resolve();
  attachInFlight = (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    let heard = false;
    const apply = (p: LyricsPayload) => {
      setStoreState({
        trackKey: p.track_key,
        status: p.status,
        syncedLines: parseLrc(p.synced_lrc ?? ''),
        plainLines: (p.plain_lyrics ?? '').split(/\r?\n/).filter((l) => l.length > 0),
        instrumental: p.instrumental,
        skipped: null,
      });
    };
    await listen<LyricsPayload>('lyrics:update', (e) => { heard = true; apply(e.payload); });
    await listen<LyricsState['skipped']>('lyrics:clear', (e) => { heard = true; setStoreState({ ...EMPTY, skipped: e.payload ?? null }); });
    listenersAttached = true;
    // Catch up on whatever was looked up before we were listening. Anything
    // heard meanwhile is newer.
    const { invoke } = await import('@tauri-apps/api/core');
    const last = await invoke<LyricsPayload | null>('lyrics_current');
    if (last && !heard) apply(last);
  })().catch((err) => {
    console.warn('lyrics listen failed:', err);
    attachInFlight = null;
  });
  return attachInFlight;
}

// Titles only go to the lyrics service while something on screen wants them, so
// every mounted lyrics view holds one demand and Rust hears about the first and
// the last. Calls are chained: the listener must be attached before Rust answers
// with a cached result, and a quick unmount/remount must not arrive reversed.
let demand = 0;
let sentDemand: boolean | null = null;
let demandChain: Promise<void> = Promise.resolve();

function syncDemand(): void {
  if (!isTauri) return;
  demandChain = demandChain.then(async () => {
    await attachListenersOnce();
    const want = demand > 0;
    if (want === sentDemand) return;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('set_lyrics_active', { active: want });
    sentDemand = want;
  }).catch((err) => console.warn('lyrics demand failed:', err));
}

/** Push the Settings → Privacy switches to the PC side, which looks nothing up
 *  until it has them. Also restates the demand: a reloaded page starts from
 *  none, whatever the previous one had asked for. */
export async function setLyricsPolicy(online: boolean, allSources: boolean): Promise<void> {
  if (!isTauri) return;
  syncDemand();
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('set_lyrics_policy', { online, allSources });
}

/** `wanted` false keeps the hook mounted without asking for lookups. */
export function useLyrics(wanted = true): LyricsState {
  const [state, setState] = useState<LyricsState>(storeState);
  useEffect(() => {
    if (!wanted) return;
    demand += 1;
    syncDemand();
    return () => { demand -= 1; syncDemand(); };
  }, [wanted]);
  useEffect(() => {
    void attachListenersOnce();
    const update = () => setState(storeState);
    subscribers.add(update);
    update();
    return () => { subscribers.delete(update); };
  }, []);
  return state;
}
