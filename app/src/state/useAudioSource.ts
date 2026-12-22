// Drives the Settings source picker: the apps currently available to pick
// from, and the live status of whatever the visualizer is actually
// listening to. Mirrors the invoke-then-listen shape of useDiscordRpc /
// useSpotify in tauri.ts.
import { useCallback, useEffect, useState } from 'react';
import { isTauri } from './tauri';
import type { AudioSource } from './audioSource';

export interface SourceOption {
  /** Lowercased executable basename — the stable identity of a source. */
  exe: string;
  name: string;
  icon: string | null;
}

/** Mirrors Rust's `AudioSourceState` (audio.rs) exactly — note the
 *  snake_case `live_exes`, which crosses the wire as serde emits it. */
export interface AudioSourceState {
  requested: AudioSource;
  /** Which backend family feeds the FFT ring right now. */
  active: 'mix' | 'apps';
  /** Selected exes with a live capture attached. A requested exe missing
   *  here is contributing silence — it isn't running / has no session. */
  live_exes: string[];
  /** False when the capture could not be opened and nothing can be heard.
   *  Plain silence is still `true`. */
  capturing: boolean;
  supported: boolean;
  reason: string | null;
}

export function useAudioSource(): {
  options: SourceOption[];
  status: AudioSourceState | null;
  refresh: () => void;
} {
  const [options, setOptions] = useState<SourceOption[]>([]);
  const status = useAudioSourceStatus();

  const refresh = useCallback(() => {
    if (!isTauri) return;
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        setOptions(await invoke<SourceOption[]>('audio_sources_list'));
      } catch (err) {
        console.error('audio_sources_list failed', err);
      }
    })();
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { options, status, refresh };
}

/** Just the live status, for surfaces that don't need the app list. */
export function useAudioSourceStatus(): AudioSourceState | null {
  const [status, setStatus] = useState<AudioSourceState | null>(null);

  // Status: `audio:source` for updates, plus `audio_get_source` for the value
  // at mount. Listening first, so a change between the two is never missed
  // (events only go out when something changes). The backend emits `audio:source` once at startup, which
  // almost certainly fires before this listener registers — `audio_get_source`
  // exists specifically to close that race (see LAST_STATE in audio.rs).
  useEffect(() => {
    if (!isTauri) return;
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const { invoke } = await import('@tauri-apps/api/core');
      let heard = false;
      const unlisten = await listen<AudioSourceState>('audio:source', (e) => {
        if (cancelled) return;
        heard = true;
        setStatus(e.payload);
      });
      if (cancelled) { unlisten(); return; }
      cleanup = unlisten;
      try {
        const initial = await invoke<AudioSourceState>('audio_get_source');
        if (!cancelled && !heard) setStatus(initial);
      } catch { /* ignore */ }
    })().catch((err) => console.error('audio:source listen failed', err));
    return () => { cancelled = true; cleanup?.(); };
  }, []);

  return status;
}
