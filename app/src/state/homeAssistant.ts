/** Home Assistant REST API. The user provides the base URL of their HA install
 *  (e.g. http://homeassistant.local:8123) and a long-lived access token. We
 *  poll a configured set of entity_ids and let the user toggle on/off-style
 *  domains (light, switch, fan, input_boolean, automation, scene).
 *
 *  Reference: https://developers.home-assistant.io/docs/api/rest/ */

import { isTauri } from './tauri';
import { IS_MAC } from './platform';

// The long-lived token lives in the encrypted secret store (see
// state/secrets.ts, key "ha_token"; legacy localStorage key "2mh.ha.token"
// is migrated on first read). Base URL + entity list are not secrets and
// stay in plain localStorage.
//
// On a phone both the address and the token stay on the PC, which makes the
// requests (phone/pcApi.ts); the phone only keeps its own entity list.
import { isPhone } from '../phone/env';
import { fetchHaEntitiesViaPc, listHaEntitiesViaPc, pressHaEntityViaPc } from '../phone/pcApi';

const URL_KEY = '2mh.ha.url';
const ENTITIES_KEY = '2mh.ha.entities';

export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_updated: string;
}

export function getStoredUrl(): string {
  if (isPhone) return 'pc';
  return localStorage.getItem(URL_KEY) ?? '';
}
export function setStoredUrl(u: string): void {
  const cleaned = normalizeHaUrl(u);
  if (cleaned) localStorage.setItem(URL_KEY, cleaned);
  else localStorage.removeItem(URL_KEY);
}
export function getStoredEntities(): string[] {
  const raw = localStorage.getItem(ENTITIES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    }
  } catch { /* fall through */ }
  return [];
}
export function setStoredEntities(list: string[]): void {
  const cleaned = list.map((s) => s.trim()).filter((s) => s.length > 0);
  localStorage.setItem(ENTITIES_KEY, JSON.stringify(cleaned));
}

/** Why a call failed, from home_assistant.rs. */
export type HaErrorKind =
  | 'bad_url' | 'unauthorized' | 'refused' | 'unreachable'
  | 'not_home_assistant' | 'redirected' | 'server_error' | 'bad_request';

/** No address in any of these: they can be on screen in streamer mode. */
const HA_ERROR_TEXT: Record<HaErrorKind, string> = {
  bad_url: 'That address is not valid. It should look like http://homeassistant.local:8123.',
  unauthorized: 'Home Assistant rejected the token. Create a new one under Profile → Security.',
  refused: 'Home Assistant refused this PC. It blocks addresses after repeated failed logins.',
  unreachable: "Can't reach Home Assistant. Check that it is running and the address is right."
    // macOS blocks devices on the home network until the app is allowed.
    + (IS_MAC ? ' Also check that this app is on under System Settings > Privacy & Security > Local Network.' : ''),
  not_home_assistant: 'Something answered at that address, but it is not Home Assistant.',
  redirected: 'That address forwards to another one. Enter the final address, usually the https:// one.',
  server_error: 'Home Assistant reported an error of its own.',
  bad_request: 'Home Assistant has no such entity or action.',
};

export class HaError extends Error {
  constructor(readonly kind: HaErrorKind) { super(HA_ERROR_TEXT[kind]); }
}

/** The invoke rejects with the bare kind; anything else (a denied command, a
 *  crashed worker) is passed through as an ordinary error. */
export function toHaError(err: unknown): Error {
  if (typeof err === 'string' && Object.prototype.hasOwnProperty.call(HA_ERROR_TEXT, err)) {
    return new HaError(err as HaErrorKind);
  }
  console.warn('Home Assistant call failed', err);
  return new Error('The Home Assistant request failed.');
}

async function haInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  // Browser dev has no native side, and Home Assistant refuses other origins.
  if (!isTauri) throw new HaError('unreachable');
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toHaError(err);
  }
}

/** One configured entity; `state` is null when Home Assistant doesn't know it. */
export interface HaEntity {
  entity_id: string;
  state: HaState | null;
}

/** Throws HaError when nothing could be read. */
export function fetchEntities(baseUrl: string, token: string, entityIds: string[]): Promise<HaEntity[]> {
  if (isPhone) return fetchHaEntitiesViaPc(entityIds);
  return haInvoke('ha_states', { baseUrl, token, entityIds });
}

/** Throws HaError saying what is wrong with the address or the token. */
export async function testConnection(baseUrl: string, token: string): Promise<void> {
  await fetchEntities(baseUrl, token, []);
}

export interface HaEntitySummary {
  entity_id: string;
  name: string;
  unit: string | null;
  device_class: string | null;
}

/** Everything Home Assistant has, for the entity picker. */
export function listEntities(baseUrl: string, token: string): Promise<HaEntitySummary[]> {
  if (isPhone) return listHaEntitiesViaPc();
  return haInvoke('ha_entities', { baseUrl, token });
}

/** "homeassistant.local:8123/" → "http://homeassistant.local:8123". */
export function normalizeHaUrl(raw: string): string {
  const t = raw.trim().replace(/\/+$/, '');
  return !t || /^[a-z]+:\/\//i.test(t) ? t : `http://${t}`;
}

export function domainOf(entityId: string): string {
  const dot = entityId.indexOf('.');
  return dot === -1 ? '' : entityId.slice(0, dot);
}

/** Domains the tile knows how to toggle. Anything else renders as read-only. */
const TOGGLEABLE_DOMAINS = new Set(['light', 'switch', 'fan', 'input_boolean', 'automation']);
const ACTIONABLE_DOMAINS = new Set([...TOGGLEABLE_DOMAINS, 'scene', 'script']);

export function isActionable(entityId: string): boolean {
  return ACTIONABLE_DOMAINS.has(domainOf(entityId));
}

/** What pressing the row does. `optimistic` is the state to show until Home
 *  Assistant confirms; scenes and scripts just fire, so they have none. */
export function pressAction(entity: HaState): { service: string; optimistic: string | null } | null {
  const domain = domainOf(entity.entity_id);
  if (domain === 'scene' || domain === 'script') return { service: 'turn_on', optimistic: null };
  if (!TOGGLEABLE_DOMAINS.has(domain)) return null;
  return entity.state === 'on'
    ? { service: 'turn_off', optimistic: 'off' }
    : { service: 'turn_on', optimistic: 'on' };
}

/** Throws HaError when Home Assistant didn't take it. */
export function callService(baseUrl: string, token: string, entityId: string, service: string): Promise<void> {
  return haInvoke('ha_call_service', { baseUrl, token, entityId, service });
}

/** Does what pressing the row does. False when the entity can't be pressed;
 *  throws HaError when Home Assistant didn't take it. */
export async function pressEntity(baseUrl: string, token: string, entity: HaState): Promise<boolean> {
  if (isPhone) return pressHaEntityViaPc(entity.entity_id, entity.state);
  const action = pressAction(entity);
  if (!action) return false;
  await callService(baseUrl, token, entity.entity_id, action.service);
  return true;
}
