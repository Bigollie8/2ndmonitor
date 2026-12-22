// What the app puts on the user's Discord profile, and when. Pure, so the
// privacy rule is testable: nothing is published until the user says yes, and
// a title is only published when it comes from a music app.
import { isMusicSource } from './mediaSource';

export interface PresenceActivity {
  details: string;
  state: string | null;
}

export interface PresenceInput {
  enabled: boolean;
  /** Also name what browsers and video players are playing. */
  allSources: boolean;
  playing: boolean;
  title: string;
  artist: string;
  sourceAppId: string;
}

/** Shown while nothing nameable is playing. */
const GENERIC: PresenceActivity = { details: 'Watching the dashboard', state: null };

/** The activity to publish. `null` means "clear it". */
export function presenceActivity(i: PresenceInput): PresenceActivity | null {
  if (!i.enabled) return null;
  if (!i.playing || !i.title) return GENERIC;
  if (!i.allSources && !isMusicSource(i.sourceAppId)) return GENERIC;
  return {
    details: `Listening to ${i.title}`.slice(0, 120),
    state: i.artist ? `by ${i.artist}`.slice(0, 120) : null,
  };
}

/** Rich Presence was on by default up to 0.9.23, and a saved `true` looks the
 *  same whether the user chose it or never saw it. So everyone starts from off
 *  and is asked once, except people who had already turned it off. Mutates
 *  `loaded`, like the other tweak migrations; does nothing the second time. */
export function migratePresence(loaded: Record<string, unknown>): void {
  if (loaded.discordPresenceAsked !== undefined) return;
  loaded.discordPresenceAsked = loaded.discordRichPresence === false;
  loaded.discordRichPresence = false;
}
