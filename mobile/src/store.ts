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

export async function addHub(hub: Hub, key: string): Promise<Hub[]> {
  await SecureStore.setItemAsync(keyName(hub.deviceId), key);
  // Re-pairing the same PC replaces its old entry (same name and port).
  const all = await loadHubs();
  const same = (h: Hub) => h.hubName === hub.hubName && h.port === hub.port && h.deviceId !== hub.deviceId;
  for (const old of all.filter(same)) await SecureStore.deleteItemAsync(keyName(old.deviceId));
  const next = [hub, ...all.filter((h) => !same(h) && h.deviceId !== hub.deviceId)];
  await saveHubs(next);
  return next;
}

export async function updateHub(hub: Hub): Promise<void> {
  const list = await loadHubs();
  await saveHubs(list.map((h) => (h.deviceId === hub.deviceId ? hub : h)));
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
