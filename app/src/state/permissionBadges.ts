// ─────────────────────────────────────────────────────────────────────────────
// What a bundle's declared permissions look like on a card, and in prose.
//
// Pure module — no React, no Tauri — so it is node-testable.
//
// `describePermission` moved here from ContentLibrary.tsx, where it lived
// inside the install confirm dialog. That made the dialog the FIRST place a
// user could learn a tile wanted network access — the last possible moment.
// The same text now appears on the card badge, in the detail view, and in
// the dialog, from one source.
// ─────────────────────────────────────────────────────────────────────────────
import { parsePermission } from '../sandbox/manifest';
import type { PermissionTrust } from './catalog';
import { servicesForTile } from './networkServices';

export interface PermBadge {
  text: string;
  /** Tooltip — carries the specifics the badge itself has no room for. */
  title: string;
  tone: 'neutral' | 'warn';
}

/** Human phrasing for one permission string. */
export function describePermission(p: string): string {
  const parsed = parsePermission(p);
  if (!parsed.ok) return p;
  if (parsed.perm.kind === 'net') return `Access the internet at ${parsed.perm.host}`;
  if (parsed.perm.kind === 'secret') return `Store a credential named "${parsed.perm.key}"`;
  return `Run the app command "${parsed.perm.command}"`;
}

/** What to say in the detail view when there is no permission list to show. */
export function describeNoPermissions(trust: PermissionTrust | undefined, id: string): string {
  if (trust === 'declared') {
    return 'Declares no permissions — it cannot reach the network, store credentials, or run app commands.';
  }
  if (trust === 'built-in') {
    const services = servicesForTile(id);
    return services.length > 0
      ? `Part of the app. It uses the internet: ${services.join('; ')}. Settings → Privacy says what is sent.`
      : 'Part of the app. It does not contact any online service.';
  }
  return 'Its permissions are not known right now. They come from the marketplace, which has no entry for it or could not be reached.';
}

export function permissionBadges(permissions: string[], trust?: PermissionTrust): PermBadge[] {
  if (permissions.length === 0 && trust === 'built-in') {
    return [{ text: 'part of the app', title: 'Built in, so it has no separate permissions', tone: 'neutral' }];
  }
  if (permissions.length === 0 && trust !== 'declared') {
    return [{ text: 'not checked', title: 'Its permissions are not known until the marketplace can be reached', tone: 'neutral' }];
  }
  if (permissions.length === 0) {
    // Declaring nothing is a genuine selling point — "this cannot phone home"
    // — so it gets a badge rather than an empty space.
    // 'no network', not 'offline' (0.9.13): users read the bare word
    // 'offline' as "this item is unavailable" — the tester report. The
    // badge means the OPPOSITE: this bundle declares no permissions and
    // cannot phone home.
    return [{ text: 'no network', title: 'Declares no permissions', tone: 'neutral' }];
  }

  const hosts: string[] = [];
  const keys: string[] = [];
  const commands: string[] = [];
  const unparsed: string[] = [];

  for (const p of permissions) {
    const parsed = parsePermission(p);
    if (!parsed.ok) { unparsed.push(p); continue; }
    if (parsed.perm.kind === 'net') hosts.push(parsed.perm.host);
    else if (parsed.perm.kind === 'secret') keys.push(parsed.perm.key);
    else commands.push(parsed.perm.command);
  }

  const badges: PermBadge[] = [];
  if (hosts.length > 0) {
    badges.push({
      text: 'internet',
      title: hosts.length === 1
        ? `Accesses ${hosts[0]}`
        : `Accesses ${hosts.length} hosts: ${hosts.join(', ')}`,
      tone: 'neutral',
    });
  }
  if (keys.length > 0) {
    badges.push({
      text: 'key',
      title: `Stores ${keys.length === 1 ? 'a credential' : `${keys.length} credentials`}: ${keys.join(', ')}`,
      tone: 'warn',
    });
  }
  if (commands.length > 0) {
    badges.push({
      text: 'command',
      title: `Runs app commands: ${commands.join(', ')}`,
      tone: 'warn',
    });
  }
  if (unparsed.length > 0) {
    // Dropping something we could not parse would UNDERSTATE what the bundle
    // asked for. Overstating is recoverable; understating is not.
    badges.push({
      text: 'unknown',
      title: `Declares permissions this app version does not recognise: ${unparsed.join(', ')}`,
      tone: 'warn',
    });
  }
  return badges;
}
