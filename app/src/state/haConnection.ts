/** The one Home Assistant connection, shared by the Smart home and Energy
 *  tiles: connecting in either shows up in the other at once. The address is in
 *  localStorage, the token in the encrypted secret store. */
import { useEffect, useSyncExternalStore } from 'react';
import { getStoredUrl, setStoredUrl } from './homeAssistant';
import { deleteSecret, getSecret, setSecret } from './secrets';

const TOKEN_KEY = 'ha_token';

export interface HaConnection {
  url: string;
  token: string;
  /** False until the secret store has answered; show no setup before that. */
  loaded: boolean;
}

let current: HaConnection = { url: '', token: '', loaded: false };
let loading = false;
const listeners = new Set<() => void>();

function set(next: HaConnection) {
  current = next;
  for (const l of listeners) l();
}

async function load() {
  if (current.loaded || loading) return;
  loading = true;
  let token = '';
  try {
    token = (await getSecret(TOKEN_KEY, { legacyLocalStorageKey: '2mh.ha.token' })) ?? '';
  } catch (err) {
    console.warn('Home Assistant token load failed', err);
  }
  loading = false;
  if (!current.loaded) set({ url: getStoredUrl(), token, loaded: true });
}

export async function connectHa(url: string, token: string): Promise<void> {
  await setSecret(TOKEN_KEY, token);
  setStoredUrl(url);
  set({ url: getStoredUrl(), token, loaded: true });
}

export async function disconnectHa(): Promise<void> {
  await deleteSecret(TOKEN_KEY);
  setStoredUrl('');
  set({ url: '', token: '', loaded: true });
}

export function useHaConnection(): HaConnection {
  useEffect(() => { void load(); }, []);
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => current,
  );
}
