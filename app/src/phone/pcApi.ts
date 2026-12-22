// Phone side of the credential-backed calls. A phone never receives a saved
// key or token: it asks the PC to do the request and gets the result. The PC
// side is pcCommands.ts; src-tauri/src/phone/route.rs lists the names.
import type { HaState } from '../state/homeAssistant';
import type { PollenSample } from '../state/pollen';

async function viaPc<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** Is a credential saved on the PC under this key? */
export const pcHasSecret = (key: string) => viaPc<boolean>('hub_secret_has', { key });

export const fetchHaStatesViaPc = (entityIds: string[]) => viaPc<HaState[]>('hub_ha_states', { entityIds });

export const pressHaEntityViaPc = (entityId: string, state: string) =>
  viaPc<boolean>('hub_ha_press', { entityId, state });

export const fetchPollenViaPc = (lat: number, lon: number) =>
  viaPc<PollenSample | null>('hub_pollen', { lat, lon });

/** Run an installed tile's own request on the PC, with its saved credentials. */
export const fetchTileViaPc = (bundleId: string, config: Record<string, unknown>) =>
  viaPc<unknown>('hub_tile_fetch', { bundleId, config });
