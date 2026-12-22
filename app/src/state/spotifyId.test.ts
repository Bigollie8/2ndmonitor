import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSpotifyClientId } from './spotifyId';

test('accepts 32 hex digits, with or without stray whitespace', () => {
  assert.equal(checkSpotifyClientId('0123456789abcdef0123456789abcdef').ok, true);
  assert.equal(checkSpotifyClientId(' 0123456789ABCDEF0123456789abcdef\n').ok, true);
});

test('names the likely mistake', () => {
  assert.match(checkSpotifyClientId('https://developer.spotify.com/dashboard').problem ?? '', /link/i);
  assert.match(checkSpotifyClientId('0123456789abcdef').problem ?? '', /16/);
  assert.match(checkSpotifyClientId('z'.repeat(32)).problem ?? '', /letters a to f/i);
  assert.equal(checkSpotifyClientId('  ').ok, false);
});
