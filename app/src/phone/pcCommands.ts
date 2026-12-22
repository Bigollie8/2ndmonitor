// PC side of the credential-backed calls a phone may make (pcApi.ts). These
// are not Tauri commands: the relay (relay.ts) answers them here, in the
// desktop page, using credentials the phone never sees. Everything in `args`
// comes from the phone, so each command decides for itself where a credential
// may be sent: the Home Assistant address saved on this PC, Google's pollen
// API, or the hosts an installed tile's manifest declares.
import { fetchEntities, getStoredUrl, listEntities, pressEntity } from '../state/homeAssistant';
import { fetchPollenSample } from '../state/pollen';
import { bundleSecretKey, getSecret } from '../state/secrets';
import { fetchTileHttp, loadTileBundle, redactSecrets } from '../tiles/tileSource';

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
type Args = Record<string, unknown>;

/** What the commands need from the PC; replaced in tests. */
export interface PcDeps {
  invoke: Invoke;
  getSecret: (key: string) => Promise<string | null>;
  haUrl: () => string;
  fetchEntities: typeof fetchEntities;
  listEntities: typeof listEntities;
  pressEntity: typeof pressEntity;
  fetchPollenSample: typeof fetchPollenSample;
}

const LEGACY_KEYS: Record<string, string> = {
  ha_token: '2mh.ha.token',
  google_pollen_key: '2mh.googlePollen.token',
};

function realDeps(invoke: Invoke): PcDeps {
  return {
    invoke,
    getSecret: (key) => getSecret(key, { legacyLocalStorageKey: LEGACY_KEYS[key] }),
    haUrl: getStoredUrl,
    fetchEntities,
    listEntities,
    pressEntity,
    fetchPollenSample,
  };
}

const MAX_ENTITIES = 100;
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '') throw new Error(`bad ${what}`);
  return v;
}

function entityId(v: unknown): string {
  const id = str(v, 'entity id');
  if (!ENTITY_ID.test(id)) throw new Error('bad entity id');
  return id;
}

/** Runs `use` with the secret and keeps its value out of any error message. */
async function withSecrets<T>(values: Record<string, string>, use: () => Promise<T>): Promise<T> {
  try {
    return await use();
  } catch (e) {
    throw new Error(redactSecrets(e instanceof Error ? e.message : String(e), values));
  }
}

/** A response without the secret values. Some APIs repeat the credential they
 *  were called with (ntfy puts the topic in every message), and the phone must
 *  not receive it that way either. */
function redactResponse(v: unknown, values: Record<string, string>): unknown {
  if (typeof v === 'string') return redactSecrets(v, values);
  if (typeof v === 'number') return Object.values(values).includes(String(v)) ? '***' : v;
  if (Array.isArray(v)) return v.map((x) => redactResponse(x, values));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [redactSecrets(k, values), redactResponse(x, values)]));
  }
  return v;
}

async function homeAssistant(d: PcDeps): Promise<{ url: string; token: string }> {
  const url = d.haUrl();
  const token = await d.getSecret('ha_token');
  if (!url || !token) throw new Error('Connect Home Assistant on the PC first');
  return { url, token };
}

const COMMANDS: Record<string, (args: Args, d: PcDeps) => Promise<unknown>> = {
  hub_secret_has: async ({ key }, d) => {
    const k = str(key, 'key');
    // A Home Assistant token is only usable together with the PC's address.
    if (k === 'ha_token' && !d.haUrl()) return false;
    return !!(await d.getSecret(k));
  },

  hub_ha_states: async ({ entityIds }, d) => {
    if (!Array.isArray(entityIds) || entityIds.length > MAX_ENTITIES) throw new Error('bad entity list');
    const { url, token } = await homeAssistant(d);
    return d.fetchEntities(url, token, entityIds.filter((id): id is string => typeof id === 'string' && ENTITY_ID.test(id)));
  },

  hub_ha_entities: async (_args, d) => {
    const { url, token } = await homeAssistant(d);
    return d.listEntities(url, token);
  },

  // pressEntity itself only acts on lights, switches, scenes and the like.
  hub_ha_press: async ({ entityId: id, state }, d) => {
    const entity = { entity_id: entityId(id), state: String(state ?? ''), attributes: {}, last_updated: '' };
    const { url, token } = await homeAssistant(d);
    return d.pressEntity(url, token, entity);
  },

  hub_pollen: async ({ lat, lon }, d) => {
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('bad location');
    }
    const token = await d.getSecret('google_pollen_key');
    return withSecrets(token ? { token } : {}, () => d.fetchPollenSample(lat, lon, token));
  },

  hub_tile_fetch: async ({ bundleId, config }, d) => {
    const id = str(bundleId, 'tile id');
    const invoke = d.invoke as Parameters<typeof loadTileBundle>[0];
    const bundle = await loadTileBundle(invoke, id);
    const source = bundle.spec.source;
    if (source.kind !== 'http') throw new Error("this tile doesn't use a web request");
    const values: Record<string, string> = {};
    for (const s of bundle.manifest.secrets ?? []) {
      const v = await d.getSecret(bundleSecretKey(id, s.key));
      if (!v) throw new Error(`Connect ${s.label} on the PC first`);
      values[s.key] = v;
    }
    const cfg = config && typeof config === 'object' && !Array.isArray(config) ? (config as Args) : {};
    return withSecrets(values, async () =>
      redactResponse(await fetchTileHttp(invoke, { perms: bundle.perms, source }, cfg, values), values));
  },
};

export function isPcCommand(cmd: string): boolean {
  return Object.prototype.hasOwnProperty.call(COMMANDS, cmd);
}

export function runPcCommand(cmd: string, args: Args, invoke: Invoke, deps: PcDeps = realDeps(invoke)): Promise<unknown> {
  return COMMANDS[cmd]!(args, deps);
}
