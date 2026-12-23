// ─────────────────────────────────────────────────────────────────────────────
// Deciding what an imported JSON file may change. Pure module: no React, no
// Tauri.
//
// The rule: an import changes only what the file contains. App's migrateTweaks
// was written for hydration, where "no profiles" means a first launch and
// starter content is the right answer. Run on an import, that same answer
// replaced every profile and to-do the user had, because arrays merge
// wholesale. migrateImport takes the shape upgrades and drops the inventions.
// ─────────────────────────────────────────────────────────────────────────────
import type { Profile, Todo } from '../types';
import {
  PROFILE_EXPORT_KIND, SETUP_EXPORT_KIND, parseProfileExport, parseSetupExport,
  type ParsedProfile, type ParseSetupResult,
} from './profileIO';

type Raw = Record<string, unknown>;
type Migrate = (loaded: Raw) => Raw;

const isObject = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Latches saying "this profile list has been upgraded". They describe the
 *  profiles they travelled with, so they are dropped along with them. */
const PROFILE_FLAGS = ['orientation_migration_v1', 'mixer_migration_v1', 'tile_array_migration_v1', 'pileRepaired'];

/** Does the file bring a tile arrangement: current profiles, or the
 *  pre-profile `layout`/`hidden` maps that migrate into one? */
function carriesProfiles(raw: Raw): boolean {
  const filled = (v: unknown) => isObject(v) && Object.keys(v).length > 0;
  return (Array.isArray(raw.profiles) && raw.profiles.length > 0) || filled(raw.layout) || filled(raw.hidden);
}

/** Upgrade an imported payload's old shapes without adding anything the file
 *  did not contain. Never mutates `raw`. Safe to apply twice. */
export function migrateImport(raw: Raw, migrate?: Migrate): Raw {
  const copy = structuredClone(raw);
  const out = { ...(migrate ? migrate(copy) : copy) };
  if (!('todos' in raw)) delete out.todos;
  // migratePresence starts everyone from off and unasked; a file that says
  // nothing about Discord must not undo the answer already given.
  if (!('discordRichPresence' in raw)) {
    delete out.discordRichPresence;
    delete out.discordPresenceAsked;
  }
  if (carriesProfiles(raw)) {
    const profiles = out.profiles as { id?: unknown }[] | undefined;
    if (Array.isArray(profiles) && !profiles.some((p) => p?.id === out.activeProfileId)) {
      out.activeProfileId = profiles[0]?.id;
    }
  } else {
    for (const key of ['profiles', 'activeProfileId', 'layout', 'hidden', ...PROFILE_FLAGS]) delete out[key];
  }
  return out;
}

/** App reads `profile[orientation].tiles[n].rect` unguarded, so one malformed
 *  profile would crash the dashboard on this and every later launch. */
function profileProblem(profile: unknown): string | null {
  if (!isObject(profile) || typeof profile.id !== 'string' || !profile.id || typeof profile.name !== 'string') {
    return 'One of the profiles in this file is damaged.';
  }
  for (const orientation of ['landscape', 'portrait']) {
    const slot = profile[orientation];
    const tiles = isObject(slot) ? slot.tiles : null;
    const ok = Array.isArray(tiles) && tiles.every((t: unknown) => isObject(t)
      && typeof t.instanceId === 'string' && typeof t.type === 'string' && isObject(t.rect)
      && [t.rect.x, t.rect.y, t.rect.w, t.rect.h].every(Number.isFinite));
    if (!ok) return `The ${orientation} layout of profile “${profile.name}” is damaged.`;
  }
  if (profile.phone !== undefined && !(isObject(profile.phone) && Array.isArray(profile.phone.tiles))) {
    return `The phone layout of profile “${profile.name}” is damaged.`;
  }
  return null;
}

/** Why migrated settings from disk would crash the dashboard, or null. Looser
 *  than planImport on purpose: a file the app has been running on must not
 *  land someone in recovery over a detail nothing reads. */
export function storedProblem(values: Raw): string | null {
  if (values.profiles !== undefined) {
    if (!Array.isArray(values.profiles)) return 'The list of profiles is damaged.';
    for (const profile of values.profiles) {
      const message = profileProblem(profile);
      if (message) return message;
    }
  }
  if (values.todos !== undefined && !(Array.isArray(values.todos) && values.todos.every(isObject))) {
    return 'The to-do list is damaged.';
  }
  return null;
}

const isTodo = (t: unknown): boolean =>
  isObject(t) && typeof t.id === 'string' && typeof t.text === 'string' && typeof t.createdAt === 'number';

export type ImportPlan =
  | { kind: 'settings'; values: Raw; summary: string[] }
  | { kind: 'profile'; profile: ParsedProfile }
  | { kind: 'setup'; setup: Extract<ParseSetupResult, { ok: true }>['setup'] }
  | { kind: 'error'; message: string };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const names = (list: { name: string }[]) => {
  const shown = list.slice(0, 4).map((p) => p.name).join(', ');
  return list.length > 4 ? `${shown} and ${list.length - 4} more` : shown;
};

/** Work out what importing `raw` over `current` would do, without doing it. */
export function planImport(raw: unknown, current: Raw & { profiles: Profile[]; todos: Todo[] }, migrate?: Migrate): ImportPlan {
  if (!isObject(raw)) return { kind: 'error', message: 'This file does not contain settings.' };
  if (raw.kind === PROFILE_EXPORT_KIND) {
    const result = parseProfileExport(raw);
    return result.ok ? { kind: 'profile', profile: result.profile } : { kind: 'error', message: result.error };
  }
  if (raw.kind === SETUP_EXPORT_KIND) {
    const result = parseSetupExport(raw);
    return result.ok ? { kind: 'setup', setup: result.setup } : { kind: 'error', message: result.error };
  }
  if (raw.kind !== undefined) return { kind: 'error', message: 'This is not a settings, profile or setup file.' };

  let migrated: Raw;
  try {
    migrated = migrateImport(raw, migrate);
  } catch {
    return { kind: 'error', message: 'The layouts in this file are damaged.' };
  }

  const values: Raw = {};
  for (const [key, value] of Object.entries(migrated)) {
    if (PROFILE_FLAGS.includes(key)) { values[key] = value; continue; }
    // Unknown keys, and values that are not the kind of thing this setting
    // holds, are left out rather than saved for a component to trip over.
    if (!Object.prototype.hasOwnProperty.call(current, key)) continue;
    const now = current[key];
    if (Array.isArray(now) !== Array.isArray(value) || isObject(now) !== isObject(value)) continue;
    values[key] = value;
  }
  // Not a setting of its own (see tileData.ts), so `current` does not list it.
  const notes = isObject(migrated.tileData) ? migrated.tileData : null;
  if (notes) values.tileData = notes;
  const pads = Object.values(notes ?? {})
    .filter((n) => isObject(n) && n.type === 'scratchpad' && typeof n.value === 'string' && n.value.trim()).length;
  if (!Object.keys(values).some((k) => !PROFILE_FLAGS.includes(k))) {
    return { kind: 'error', message: 'This file does not contain any settings this app knows.' };
  }

  const profiles = values.profiles as Profile[] | undefined;
  if (profiles) {
    for (const profile of profiles) {
      const message = profileProblem(profile);
      if (message) return { kind: 'error', message };
    }
  }
  const todos = values.todos as Todo[] | undefined;
  if (todos && !todos.every(isTodo)) return { kind: 'error', message: 'The to-do list in this file is damaged.' };

  const others = Object.keys(values).filter((k) =>
    !['profiles', 'activeProfileId', 'todos', 'tileData', ...PROFILE_FLAGS].includes(k)
    && JSON.stringify(values[k]) !== JSON.stringify(current[k])).length;
  return {
    kind: 'settings',
    values,
    summary: [
      profiles
        ? `Replaces your ${plural(current.profiles.length, 'profile')} (${names(current.profiles)}) with ${profiles.length} from the file (${names(profiles)}).`
        : 'Your profiles and layouts stay as they are.',
      todos
        ? `Replaces your ${plural(current.todos.length, 'to-do')} with ${todos.length} from the file.`
        : 'Your to-dos stay as they are.',
      ...(pads ? [`Brings back the text of ${plural(pads, 'scratchpad')}.`] : []),
      others ? `Changes ${plural(others, 'other setting')}.` : 'No other settings change.',
    ],
  };
}
