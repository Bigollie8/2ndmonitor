// What the native side can do on this platform (src-tauri/src/platform.rs).
// Tiles and Settings read this to hide or explain a feature instead of each
// checking the OS. On the phone it describes the computer it is paired with.
import { useSyncExternalStore } from 'react';
import { isTauri } from './tauri';

export type Capability =
  | 'nowPlaying' | 'masterVolume' | 'perAppVolume' | 'systemEq'
  | 'gpu' | 'appGpu' | 'temps' | 'hotkeys' | 'glass';

/** null = works; a string = why not. */
export type Capabilities = Partial<Record<Capability, string | null>>;

/** Why `feature` is missing here, or null when it works. Unknown counts as
 *  working, so a failed lookup never hides anything. */
export function whyMissing(caps: Capabilities | null, feature: Capability): string | null {
  return caps?.[feature] ?? null;
}

// Null until the answer is in. Only glass waits for it (it would flash).
let current: Capabilities | null = isTauri ? null : {};
let asked = false;
const listeners = new Set<() => void>();

function load(): void {
  if (asked || current) return;
  asked = true;
  import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke<Capabilities>('platform_capabilities'))
    .catch((err) => { console.warn('platform_capabilities failed', err); return {}; })
    .then((caps) => { current = caps; listeners.forEach((l) => l()); });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  load();
  return () => { listeners.delete(listener); };
}

export function useCapabilities(): Capabilities | null {
  return useSyncExternalStore(subscribe, () => current);
}
