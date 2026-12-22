import type { ClientIdCheck } from './discordId';

/** Checks a Spotify Client ID before the browser opens, for the same reason as
 *  checkDiscordClientId: Spotify answers a bad one with its own error page and
 *  never returns to the app. The Client Secret has the same shape, so it can't
 *  be told apart here. */
export function checkSpotifyClientId(raw: string): ClientIdCheck {
  const v = raw.trim();
  if (v === '') return { ok: false, problem: 'Paste your Client ID above.' };
  if (/^[0-9a-f]{32}$/i.test(v)) return { ok: true };
  if (/^https?:\/\//i.test(v)) {
    return { ok: false, problem: 'That looks like a link. Paste just the Client ID from your app’s Settings page on the Spotify dashboard.' };
  }
  if (v.length !== 32) {
    return { ok: false, problem: `A Client ID is 32 characters; this one is ${v.length}. Check you copied all of it.` };
  }
  return { ok: false, problem: 'A Client ID only has digits and the letters a to f. Copy it again from the Spotify dashboard.' };
}
