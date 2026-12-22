import { useEffect, useRef, useState, useCallback } from 'react';
import { migrateImport } from './settingsImport';

const STORAGE_KEY = 'hub:tweaks:v1'; // legacy localStorage key, used only for one-time migration
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// Guards untrusted JSON (Tauri file hydrate, imported file) before it reaches
// mergeTweaks. Arrays and primitives must be rejected here: mergeTweaks's
// `{...loaded}` spread would otherwise turn `[1,2,3]` into `{0:1,1:2,2:3}` and
// silently merge those numeric-string keys onto live app state.
// Exported for unit tests.
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// One-level deep-merge: for each key, if both sides are plain objects, merge fields;
// otherwise replace. Prevents partial saved JSON from dropping nested fields like
// weatherLocation.{lat,lon} or vizColorOverride.{accent,accent2}.
// Exported for unit tests — every persisted setting in the app flows through this.
export function mergeTweaks<T extends Record<string, unknown>>(defaults: T, loaded: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...defaults };
  for (const k of Object.keys(loaded)) {
    const lv = loaded[k];
    const dv = out[k];
    const bothObjs =
      lv !== null && typeof lv === 'object' && !Array.isArray(lv) &&
      dv !== null && typeof dv === 'object' && !Array.isArray(dv);
    out[k] = bothObjs ? { ...(dv as object), ...(lv as object) } : lv;
  }
  return out as T;
}

/** Why loading failed. `corrupt` will fail the same way every time and needs a
 *  recovery; `io` (a locked file, a phone that lost its link) may pass. */
export interface LoadProblem {
  kind: 'corrupt' | 'io';
  path: string;
  reason: string;
  /** The file is valid JSON; it is what it says that cannot be used. Rust
   *  sees nothing wrong with such a file, so a recovery has to say so. */
  rejected?: true;
}

/** Data saved in the settings file but kept out of React state, because it
 *  changes with every keystroke (state/tileData.ts). */
export interface Sidecar {
  /** Keep the sidecar's part of a settings object; returns the rest. */
  take: (raw: Record<string, unknown>) => Record<string, unknown>;
  /** The part to add when `values` are saved. */
  saved: (values: Record<string, unknown>) => Record<string, unknown>;
  onSaveNeeded: (save: () => void) => () => void;
}
const NOTE_SAVE_MS = 500;

type Upgrade = {
  migrate?: (loaded: Record<string, unknown>) => Record<string, unknown>;
  /** Says what is wrong with migrated settings the app could not run on. */
  validate?: (values: Record<string, unknown>) => string | null;
};

/** Bring stored settings to the current shape, or throw when their contents
 *  are damaged. May mutate `raw`, as migrations do. */
export function upgradeStored(raw: Record<string, unknown>, { migrate, validate }: Upgrade = {}): Record<string, unknown> {
  const next = migrate ? migrate(raw) : raw;
  const damage = validate?.(next);
  if (damage) throw new Error(damage);
  return next;
}

/** What a failed read means. Rust rejects with a tagged object (tweaks.rs
 *  LoadError); a phone's own blob comes through the relay as plain text.
 *  Exported for unit tests. */
export function toLoadProblem(err: unknown): LoadProblem {
  if (isPlainObject(err) && (err.kind === 'corrupt' || err.kind === 'io')) {
    return { kind: err.kind, path: String(err.path ?? ''), reason: String(err.reason ?? '') };
  }
  const reason = err instanceof Error ? err.message : String(err);
  const damaged = err instanceof SyntaxError || /^parse: |must be a JSON object$/.test(reason);
  return { kind: damaged ? 'corrupt' : 'io', path: '', reason };
}

/** Waits between attempts to read a file that could not be opened. Antivirus
 *  and backup tools hold one for a moment, typically right after sign-in. */
const LOAD_RETRY_MS = [300, 1000, 2500];

async function tauriLoad(): Promise<unknown | null> {
  if (!isTauri) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<unknown | null>('tweaks_load');
}
async function tauriSave(value: unknown): Promise<void> {
  if (!isTauri) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('tweaks_save', { value });
}

let flushPending: (() => Promise<void>) | null = null;

/** Write any debounced settings change now and wait for it to land. Call before
 *  anything that ends the process: saves run 300 ms behind the UI. Gives up
 *  after 3 s so a stuck disk can never block quitting or updating. */
export async function flushTweaks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0)); // let React commit a setTweak from this same click
  await Promise.race([flushPending?.(), new Promise((r) => setTimeout(r, 3000))]);
}

export function useTweaks<T extends Record<string, unknown>>(
  defaults: T,
  opts?: Upgrade & {
    sidecar?: Sidecar;
    /** True from a change until it is stored. */
    onUnsaved?: (on: boolean) => void;
    store?: { load: () => Promise<unknown | null>; save: (value: unknown) => Promise<void> };
  },
): [T, <K extends keyof T>(key: K, value: T[K]) => void, (raw: Record<string, unknown>) => void, boolean, { error: string | null; problem: LoadProblem | null; retry: () => void; restore: (raw: Record<string, unknown> | null) => void }] {
  const take = (raw: Record<string, unknown>) => opts?.sidecar?.take(raw) ?? raw;
  // Synchronous initial state from localStorage (browser dev + first-paint hint).
  const [values, setValues] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (!isPlainObject(parsed)) throw new Error('Settings must be an object');
        return mergeTweaks(defaults, take(upgradeStored(parsed, opts)));
      }
    } catch { /* fall through */ }
    return defaults;
  });

  // True once the async Tauri hydrate below has succeeded (loaded, migrated-from-
  // localStorage, or nothing saved yet) — `values` then reflects everything
  // this hook is ever going to load from disk. Stays false when loading failed:
  // `values` is then only the defaults, and seeding starter profiles or opening
  // onboarding on top of them looked like a wiped install. Consumers that must not act on
  // the pre-hydrate default (e.g. a boot-time seed sync reading `catalogRemoved`,
  // which starts `[]` in TWEAK_DEFAULTS) gate on this instead of guessing with a
  // timeout — see App.tsx's seed_sync effect.
  const [hydrated, setHydrated] = useState(false);
  const [loadOk, setLoadOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<LoadProblem | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());

  // Async hydrate from Tauri file (single-shot on mount).
  useEffect(() => {
    let cancelled = false;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<unknown | null> => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await (opts?.store?.load ?? tauriLoad)();
        } catch (err) {
          const delay = LOAD_RETRY_MS[attempt];
          if (cancelled || delay === undefined || toLoadProblem(err).kind === 'corrupt') throw err;
          await new Promise<void>((resolve) => { wait = setTimeout(resolve, delay); });
        }
      }
    };
    (async () => {
      const fail = (p: LoadProblem) => {
        if (cancelled) return;
        setLoadOk(false);
        setProblem(p);
      };
      let fromFile: unknown;
      try {
        fromFile = await load();
      } catch (err) {
        fail(toLoadProblem(err));
        return;
      }
      if (cancelled) return;
      // The read worked, so whatever throws from here on is the contents, and
      // would throw again on every retry.
      try {
        if (isPlainObject(fromFile)) {
          setValues(mergeTweaks(defaults, take(upgradeStored(fromFile, opts))));
        } else if (fromFile !== null) {
          throw new SyntaxError('Saved settings are not a JSON object.');
        } else {
          const legacy = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
          if (legacy !== null) {
            const raw: unknown = JSON.parse(legacy);
            if (!isPlainObject(raw)) throw new SyntaxError('Legacy settings are not a JSON object.');
            setValues(mergeTweaks(defaults, take(upgradeStored(raw, opts))));
          }
        }
        setLoadOk(true);
        setHydrated(true);
        setProblem(null);
      } catch (err) {
        fail({ kind: 'corrupt', path: '', reason: err instanceof Error ? err.message : String(err), rejected: true });
      }
    })();
    return () => { cancelled = true; clearTimeout(wait); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryCount]);

  // Persist on change. Both sinks share the 300ms debounce: serializing the
  // full state (profiles, bookmarks, todos) is not free, and without the
  // debounce the localStorage write fired per pointermove while dragging the
  // sensitivity/smoothing sliders.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveNow = useRef<(() => void) | null>(null);
  /** Saves the current values after a wait; null while nothing may be saved. */
  const schedule = useRef<((ms: number) => void) | null>(null);
  const changes = useRef(0);
  useEffect(() => {
    if (!hydrated || !loadOk) return;
    const save = () => {
      saveNow.current = null;
      const change = changes.current;
      const saved = () => {
        setError(null);
        if (change === changes.current) opts?.onUnsaved?.(false);
      };
      const file = { ...values, ...opts?.sidecar?.saved(values) };
      // Under Tauri the file IS the store — the localStorage copy is only a
      // browser-dev fallback and the one-time migration source read on first
      // run (see the hydrate effect above, which writes the file when it finds
      // no file but a localStorage blob). Writing both meant stringifying the
      // entire state twice per save, the localStorage half synchronously on
      // the main thread (0.7.3 P3). This stops WRITING the legacy copy; it
      // never deletes one, so an install that somehow never migrated still
      // has its blob intact.
      if (isTauri || opts?.store) {
        // Serialize native writes: a slow older save must not replace a newer one.
        saveQueue.current = saveQueue.current.catch(() => {}).then(() => (opts?.store?.save ?? tauriSave)(file))
          .then(saved, err => setError(`Settings could not be saved: ${String(err)}`));
      } else {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(file)); saved(); } catch (err) { setError(`Settings could not be saved: ${String(err)}`); }
      }
    };
    schedule.current = (ms) => {
      changes.current++;
      opts?.onUnsaved?.(true);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveNow.current = save;
      saveTimer.current = setTimeout(save, ms);
    };
    schedule.current(300);
    return () => {
      schedule.current = null;
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [values, hydrated, loadOk]);

  const sidecar = opts?.sidecar;
  useEffect(() => sidecar?.onSaveNeeded(() => schedule.current?.(NOTE_SAVE_MS)), [sidecar]);

  useEffect(() => {
    const flush = async () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveNow.current?.();
      await saveQueue.current;
    };
    flushPending = flush;
    return () => { if (flushPending === flush) flushPending = null; };
  }, []);

  const setTweak = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  // Import merge. Despite the name, this does NOT reset to defaults first —
  // it merges the imported payload over the *current* values, matching the
  // Settings UI's "merges over current settings" hint. Merging over `defaults`
  // instead would silently reset every setting the hand-trimmed import file
  // omitted, which is surprising for a partial/curated import. migrateImport
  // keeps the migration from seeding first-launch content into a file that has
  // no profiles, which would replace the user's own. Closes over
  // `defaults`/`opts` the same way the hydrate effect above does — they
  // aren't expected to change across renders. Mirrors the hydrate effect's
  // isPlainObject guard: callers type-assert an untrusted JSON.parse result
  // to Record<string, unknown>, so this is the last line of defense against
  // an array or primitive silently polluting state.
  const replaceAll = useCallback((raw: Record<string, unknown>) => {
    if (!isPlainObject(raw)) {
      console.warn('useTweaks: replaceAll ignored a non-object import payload', raw);
      return;
    }
    const next = take(migrateImport(raw, opts?.migrate));
    setValues((prev) => mergeTweaks(prev, next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Replace everything: undoing an import, going back to a backup, or
  // recovering from a file that would not load. Unlike replaceAll this starts
  // from the defaults, so nothing of the current state survives. null means
  // start fresh. Saving resumes, so a caller recovering from a damaged file
  // must have moved it aside first (settingsBackups.ts setAsideDamaged).
  const restore = useCallback((raw: Record<string, unknown> | null) => {
    const copy = raw ? structuredClone(raw) : {};
    setValues(mergeTweaks(defaults, take(raw && opts?.migrate ? opts.migrate(copy) : copy)));
    setLoadOk(true);
    setHydrated(true);
    setProblem(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retry = () => {
    if (!loadOk) setRetryCount(n => n + 1);
    else setValues(prev => ({ ...prev }));
  };
  return [values, setTweak, replaceAll, hydrated, { error, problem, retry, restore }];
}
