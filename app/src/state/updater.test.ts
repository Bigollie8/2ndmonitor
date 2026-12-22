import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadPercent, highlightsToShow, releaseNoteLines, shouldPrompt, SNOOZE_MS, type UpdaterPromptState } from './updater';

const base: UpdaterPromptState = {
  currentVersion: '0.5.1',
  offeredVersion: '0.5.2',
  promptedThisSession: null,
  snoozedVersion: null,
  snoozedUntil: null,
};
const NOW = 1_754_000_000_000;

test('shouldPrompt: a newly offered newer version prompts', () => {
  assert.equal(shouldPrompt(base, NOW), true);
});

test('shouldPrompt: nothing offered, no prompt', () => {
  assert.equal(shouldPrompt({ ...base, offeredVersion: null }, NOW), false);
});

test('shouldPrompt: the running version is never offered back', () => {
  assert.equal(shouldPrompt({ ...base, offeredVersion: '0.5.1' }, NOW), false);
});

test('shouldPrompt: at most once per version per session', () => {
  assert.equal(shouldPrompt({ ...base, promptedThisSession: '0.5.2' }, NOW), false);
});

test('shouldPrompt: a session prompt for an OLDER version does not mute a newer one', () => {
  assert.equal(shouldPrompt({ ...base, promptedThisSession: '0.5.1' }, NOW), true);
});

test('shouldPrompt: active snooze mutes the snoozed version', () => {
  const s = { ...base, snoozedVersion: '0.5.2', snoozedUntil: NOW + 1000 };
  assert.equal(shouldPrompt(s, NOW), false);
});

test('shouldPrompt: expired snooze prompts again', () => {
  const s = { ...base, snoozedVersion: '0.5.2', snoozedUntil: NOW - 1 };
  assert.equal(shouldPrompt(s, NOW), true);
});

test('shouldPrompt: snooze of an older version does not mute a newer offer', () => {
  const s = { ...base, snoozedVersion: '0.5.2', snoozedUntil: NOW + SNOOZE_MS, offeredVersion: '0.5.3' };
  assert.equal(shouldPrompt(s, NOW), true);
});

test('releaseNoteLines: changelog Markdown becomes plain lines, wrapped bullets rejoined', () => {
  const md = `### Added
- **Your hub on your phone.** The new companion app shows
  tiles on a phone. See [the guide](https://example.com/x) or run \`hub\`.
* Second bullet

### Security
Plain paragraph over
two lines.
`;
  assert.deepEqual(releaseNoteLines(md), [
    'Your hub on your phone. The new companion app shows tiles on a phone. See the guide or run hub.',
    'Second bullet',
    'Plain paragraph over two lines.',
  ]);
  assert.deepEqual(releaseNoteLines(null), []);
  assert.deepEqual(releaseNoteLines('### Fixed\r\n- One\r\n- Two\r\n'), ['One', 'Two']);
});

test('downloadPercent: whole numbers up to 100, unknown without a total', () => {
  assert.equal(downloadPercent(0, 200), 0);
  assert.equal(downloadPercent(99, 200), 49);
  assert.equal(downloadPercent(250, 200), 100);
  assert.equal(downloadPercent(50, undefined), null);
  assert.equal(downloadPercent(50, 0), null);
});

const NOTES = [
  { version: '0.9.25', highlights: [{ title: 'new', text: '' }] },
  { version: '0.9.23', highlights: [{ title: 'old', text: '' }] },
];

test('highlightsToShow: after an upgrade, the newest card the user has not seen', () => {
  const show = (currentVersion: string, lastSeen: string | null, existingUser = true) =>
    highlightsToShow({ currentVersion, lastSeen, existingUser, notes: NOTES })?.highlights[0]!.title ?? null;
  assert.equal(show('0.9.25', '0.9.23'), 'new');
  assert.equal(show('1.0.0', '0.9.24'), 'new');
  assert.equal(show('0.9.24', '0.9.22'), 'old');
  assert.equal(show('0.9.26', '0.9.25'), null, 'an upgrade with nothing new to say stays quiet');
  assert.equal(show('0.9.25', '0.9.25'), null);
  assert.equal(show('0.9.23', '0.9.25'), null, 'a downgrade says nothing');
});

test('highlightsToShow: no recorded version means an old install, unless setup never ran', () => {
  const input = { currentVersion: '0.9.25', lastSeen: null, notes: NOTES };
  assert.equal(highlightsToShow({ ...input, existingUser: true })?.version, '0.9.25');
  assert.equal(highlightsToShow({ ...input, existingUser: false }), null);
});
