// When lyric lines light up, relative to the playback position. The media
// session reports a position that lags the sound by about half a second, which
// a fixed head start makes up for. Bluetooth headphones add a delay of their
// own that nothing reports, so the user can shift the lines per output device,
// or for one song whose timings are off.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { isTauri } from './tauri';

/** Head start that suits a wired output. */
const HEAD_START_SECS = 0.4;
export const DELAY_STEP = 0.1;
const MAX_DELAY = 5;
const MAX_SONGS = 200;
const KEY = '2mh.lyrics.delays';
/** Used until the output is known, and in the browser. */
const ANY_OUTPUT = 'default';

export interface LyricDelays {
  /** Output device id → seconds later (negative: earlier). */
  outputs: Record<string, number>;
  /** Track key → seconds, replacing the output's. Oldest first. */
  songs: Record<string, number>;
}

const NONE: LyricDelays = { outputs: {}, songs: {} };

const clean = (secs: number) => Math.max(-MAX_DELAY, Math.min(MAX_DELAY, Math.round(secs * 10) / 10)) || 0;

const numbers = (v: unknown): Record<string, number> =>
  Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {})
    .filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1])));

export function parseDelays(raw: string | null): LyricDelays {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<LyricDelays> | null;
    return { outputs: numbers(v?.outputs), songs: numbers(v?.songs) };
  } catch {
    return NONE;
  }
}

export function delayFor(d: LyricDelays, output: string, song: string | null): number {
  return (song !== null ? d.songs[song] : undefined) ?? d.outputs[output] ?? 0;
}

/** Set the delay for whichever of the two is in charge of this song. */
export function withDelay(d: LyricDelays, output: string, song: string | null, secs: number): LyricDelays {
  return song !== null && song in d.songs
    ? { ...d, songs: { ...d.songs, [song]: clean(secs) } }
    : { ...d, outputs: { ...d.outputs, [output]: clean(secs) } };
}

/** Give one song a delay of its own, starting from the current one, or end that. */
export function withOwnDelay(d: LyricDelays, output: string, song: string, own: boolean): LyricDelays {
  const { [song]: _, ...others } = d.songs;
  if (!own) return { ...d, songs: others };
  const kept = Object.entries(others).slice(-(MAX_SONGS - 1));
  return { ...d, songs: { ...Object.fromEntries(kept), [song]: delayFor(d, output, song) } };
}

export function delayLabel(secs: number): string {
  if (secs === 0) return 'In time';
  return `${Math.abs(secs).toFixed(1)} s ${secs > 0 ? 'later' : 'earlier'}`;
}

/** Whole seconds until the first line, while it is close enough to count down. */
export function countIn(firstLineMs: number | undefined, positionSecs: number): number {
  // Too early in the song to need announcing.
  if (firstLineMs === undefined || firstLineMs < 5000) return 0;
  const left = Math.ceil(firstLineMs / 1000 - positionSecs);
  return left >= 1 && left <= 3 ? left : 0;
}

let delays: LyricDelays | null = null;
const subscribers = new Set<() => void>();
const read = (): LyricDelays => (delays ??= parseDelays(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)));

function write(next: LyricDelays): void {
  delays = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* full or blocked: lasts until restart */ }
  for (const fn of subscribers) fn();
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
}

/** The songs with a delay of their own are named, so they go with the saved lyrics. */
export function forgetSongDelays(): void {
  write({ ...read(), songs: {} });
}

const OUTPUT_CHECK_MS = 10_000;

/** The default output's id, looked at now and then while `active`. */
function useOutputId(active: boolean): string {
  const [id, setId] = useState(ANY_OUTPUT);
  useEffect(() => {
    if (!active || !isTauri) return;
    let cancelled = false;
    const check = () => {
      if (document.hidden) return;
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke<string | null>('mixer_output_id'))
        .then((v) => { if (!cancelled && v) setId(v); })
        .catch((err) => console.warn('mixer_output_id failed', err));
    };
    check();
    const timer = setInterval(check, OUTPUT_CHECK_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active]);
  return id;
}

/** `song` is the track key (`trackKeyOf`). `active`: timed lyrics are showing. */
export function useLyricTiming(song: string | null, active: boolean) {
  const d = useSyncExternalStore(subscribe, read, read);
  const output = useOutputId(active);
  const delay = delayFor(d, output, song);
  return {
    delay,
    /** Add to the playback position before looking up the line. */
    offsetSecs: HEAD_START_SECS - delay,
    ownDelay: song !== null && song in d.songs,
    setDelay: (secs: number) => write(withDelay(read(), output, song, secs)),
    setOwnDelay: (own: boolean) => { if (song !== null) write(withOwnDelay(read(), output, song, own)); },
  };
}
