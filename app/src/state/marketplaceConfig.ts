// Marketplace server config — the URL + pinned signing pubkey every
// marketplace-backed fetch/install/uninstall call uses. Single source of
// truth: both ContentLibrary (fetches the index, installs/removes bundles)
// and Settings' Marketplace pane (edits the override) import this module
// rather than each holding their own copy — two sources of truth for a
// pinned signing key is exactly the kind of thing that silently breaks when
// the key rotates.
export const LS_URL = 'marketplace.url';
export const LS_PUBKEY = 'marketplace.pubkey';

// Official hub marketplace, pre-configured so the catalog works with no
// setup. The pinned keys are the ed25519 public keys its index may be signed
// with. Any one of them will do.
//
// More than one, because a key can be lost or have to be replaced, and an app
// that trusts only that key shows no store until it has been updated. So:
//   - The first is the one the server signs with today. A key that may still
//     come back stays in the list; one that is given up moves to
//     RETIRED_PUBKEYS.
//   - Add a SPARE: run `hub-marketplace init` in an empty folder on a machine
//     that is not the server, put the signing.key it makes in a password
//     manager, and its public key here. TODO(owner): there is no spare yet.
//   - Changing keys then is: put the spare's signing.key on the server, move
//     the old key to RETIRED_PUBKEYS, add a new spare.
export const DEFAULT_URL = 'https://market.basedsecurity.net';
export const DEFAULT_PUBKEYS: readonly string[] = [
  // The store on the Mac mini, made 2026-12-22.
  '2e75637bbd0bea765a92b754f14a0d9de846a1326a1b664e9b036ad87d4cdaf8',
  // The original server, now lost. Kept because its key may yet be recovered;
  // retire it once it is certain that it will not be.
  '35a3b117c5e6ed793b5b78640db3075c48feb0d943541d86f3b462c9bed8d816',
];
/** Keys the official server used to sign with. Not trusted; listed so that a
 *  copy of one saved in Settings is recognised as "the official server" and
 *  not as somebody's own choice. */
export const RETIRED_PUBKEYS: readonly string[] = [];

const tidyUrl = (url: string) => url.trim().replace(/\/+$/, '');
const tidyKey = (key: string) => key.trim().toLowerCase();

/** Is this the official server, under its current key or an earlier one?
 *
 *  Settings used to save the built-in values as if they were an override, so
 *  anybody who ever pressed Save there kept that key through every update.
 *  Such a copy must follow the app, not outlive it. */
export function isOfficial(url: string, pubkey: string, retired = RETIRED_PUBKEYS): boolean {
  return tidyUrl(url) === DEFAULT_URL
    && [...DEFAULT_PUBKEYS, ...retired].includes(tidyKey(pubkey));
}

/** Effective server config: user override if they pointed at their own
 *  server, otherwise the built-in default. */
export const cfgUrl = (): string => localStorage.getItem(LS_URL) || DEFAULT_URL;
const savedKey = (): string | null => {
  const key = localStorage.getItem(LS_PUBKEY);
  return key && !isOfficial(cfgUrl(), key) ? key : null;
};
/** Every key an index may be signed with. */
export const cfgPubkeys = (): string[] => {
  const key = savedKey();
  return key ? [key] : [...DEFAULT_PUBKEYS];
};
export const isDefaultServer = (): boolean => tidyUrl(cfgUrl()) === DEFAULT_URL && savedKey() === null;

/** Saves a server of the user's own. The official one is not saved at all, so
 *  that it keeps following the app. */
export function saveServer(url: string, pubkey: string): void {
  if (isOfficial(url, pubkey)) {
    localStorage.removeItem(LS_URL);
    localStorage.removeItem(LS_PUBKEY);
  } else {
    localStorage.setItem(LS_URL, url.trim());
    localStorage.setItem(LS_PUBKEY, tidyKey(pubkey));
  }
}
