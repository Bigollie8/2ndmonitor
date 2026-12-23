import test from 'node:test';
import assert from 'node:assert/strict';
import { presenceActivity, migratePresence, type PresenceInput } from './richPresence';

const base: PresenceInput = {
  enabled: true, allSources: false, playing: true,
  title: 'Song', artist: 'Band', sourceAppId: 'Spotify.exe',
};

test('a music app is named', () => {
  assert.deepEqual(presenceActivity(base), { details: 'Listening to Song', state: 'by Band' });
});

test('browser, video player and unknown titles never leave unless opted in', () => {
  for (const sourceAppId of ['chrome.exe', 'MSEdge', 'com.apple.Safari', 'vlc.exe', 'Microsoft.ZuneVideo_8wekyb3d8bbwe!Microsoft.ZuneVideo', 'Teams.exe', '']) {
    const a = presenceActivity({ ...base, title: 'Private video', sourceAppId });
    assert.ok(a, sourceAppId);
    assert.ok(!JSON.stringify(a).includes('Private video'), sourceAppId);
    assert.ok(!JSON.stringify(a).includes('Band'), sourceAppId);
    const opted = presenceActivity({ ...base, title: 'Private video', sourceAppId, allSources: true });
    assert.equal(opted?.details, 'Listening to Private video');
  }
});

test('off clears the activity, and paused is generic', () => {
  assert.equal(presenceActivity({ ...base, enabled: false }), null);
  assert.ok(!presenceActivity({ ...base, playing: false })?.details.includes('Song'));
});

test('migration: a saved "on" becomes a question, an explicit "off" is final', () => {
  const on: Record<string, unknown> = { discordRichPresence: true };
  migratePresence(on);
  assert.deepEqual(on, { discordRichPresence: false, discordPresenceAsked: false });

  const off: Record<string, unknown> = { discordRichPresence: false };
  migratePresence(off);
  assert.deepEqual(off, { discordRichPresence: false, discordPresenceAsked: true });
});

test('migration: an answer given in this version survives the next launch', () => {
  const yes: Record<string, unknown> = { discordRichPresence: true, discordPresenceAsked: true };
  migratePresence(yes);
  assert.equal(yes.discordRichPresence, true);
});
