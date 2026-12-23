/** Energy tile config — pulls solar + grid power from Home Assistant entities.
 *  Reuses the URL/token from the Home Assistant tile so users don't have to
 *  re-enter credentials. */

export interface EnergyConfig {
  solarEntity: string;
  gridEntity: string;
}

export const DEFAULT_ENERGY_CONFIG: EnergyConfig = {
  solarEntity: '',
  gridEntity: '',
};

export function parseEnergyConfig(raw: unknown): EnergyConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_ENERGY_CONFIG;
  const c = raw as Record<string, unknown>;
  return {
    solarEntity: typeof c.solarEntity === 'string' ? c.solarEntity.trim().slice(0, 128) : '',
    gridEntity: typeof c.gridEntity === 'string' ? c.gridEntity.trim().slice(0, 128) : '',
  };
}

/** Read-numeric helper. HA returns state as a string even for numeric sensors;
 *  unavailable/unknown entities return non-numeric strings we filter out. */
export function parseEntityNumber(state: string | null | undefined): number | null {
  if (!state) return null;
  const n = Number(state);
  return Number.isFinite(n) ? n : null;
}

/** A Home Assistant power sensor in watts. Many inverters report kW, and the
 *  tile labels every reading W. */
export function parseWatts(state: string | null | undefined, unit: unknown): number | null {
  const n = parseEntityNumber(state);
  if (n == null) return null;
  return unit === 'kW' ? n * 1000 : unit === 'MW' ? n * 1_000_000 : n;
}

/** Is this something the Energy tile can show: a live power reading? */
export function isPowerSensor(e: { device_class: string | null; unit: string | null }): boolean {
  return e.device_class === 'power' || e.unit === 'W' || e.unit === 'kW';
}
