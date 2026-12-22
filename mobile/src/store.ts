// Paired PCs, kept in the OS keychain/keystore. The list holds no secrets;
// each PC's device key is a separate entry.
import * as SecureStore from 'expo-secure-store';
import type { Hub } from './pairing';

const LIST = 'hubs.v1';
const keyName = (deviceId: string) => `hubkey.${deviceId}`;

export async function loadHubs(): Promise<Hub[]> {
  try {
    const raw = await SecureStore.getItemAsync(LIST);
    const list = raw ? (JSON.parse(raw) as Hub[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function saveHubs(list: Hub[]): Promise<void> {
  await SecureStore.setItemAsync(LIST, JSON.stringify(list));
}

/** Save a paired PC in place of `replaces` (see `replacedBy`), which are forgotten. */
export async function addHub(hub: Hub, key: string, replaces: Hub[]): Promise<Hub[]> {
  await SecureStore.setItemAsync(keyName(hub.deviceId), key);
  const gone = new Set(replaces.map((h) => h.deviceId));
  gone.delete(hub.deviceId);
  for (const id of gone) await SecureStore.deleteItemAsync(keyName(id));
  const next = [hub, ...(await loadHubs()).filter((h) => !gone.has(h.deviceId) && h.deviceId !== hub.deviceId)];
  await saveHubs(next);
  return next;
}

export async function updateHub(hub: Hub): Promise<Hub[]> {
  const next = (await loadHubs()).map((h) => (h.deviceId === hub.deviceId ? hub : h));
  await saveHubs(next);
  return next;
}

export async function removeHub(deviceId: string): Promise<Hub[]> {
  await SecureStore.deleteItemAsync(keyName(deviceId));
  const next = (await loadHubs()).filter((h) => h.deviceId !== deviceId);
  await saveHubs(next);
  return next;
}

export async function hubKey(deviceId: string): Promise<string | null> {
  return SecureStore.getItemAsync(keyName(deviceId));
}
