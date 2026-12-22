import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LS_URL, LS_PUBKEY, DEFAULT_URL, DEFAULT_PUBKEYS,
  cfgUrl, cfgPubkeys, isDefaultServer, isOfficial, saveServer,
} from './marketplaceConfig';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};
const OTHER_KEY = 'ab'.repeat(32);

test('saving the official server saves nothing, so it keeps following the app', () => {
  store.clear();
  saveServer(`${DEFAULT_URL}/`, DEFAULT_PUBKEYS[0].toUpperCase());
  assert.equal(store.size, 0);
  assert.equal(isDefaultServer(), true);
});

test('an official key an older version saved does not outlive an update', () => {
  store.clear();
  store.set(LS_URL, DEFAULT_URL);
  store.set(LS_PUBKEY, DEFAULT_PUBKEYS[0]);
  assert.deepEqual(cfgPubkeys(), [...DEFAULT_PUBKEYS]);
  assert.equal(isDefaultServer(), true);
  // The same once that key has been replaced by another.
  assert.equal(isOfficial(DEFAULT_URL, OTHER_KEY), false);
  assert.equal(isOfficial(DEFAULT_URL, OTHER_KEY, [OTHER_KEY]), true);
});

test("somebody's own server is trusted with its own key and no other", () => {
  store.clear();
  saveServer(' https://my.example ', OTHER_KEY.toUpperCase());
  assert.equal(cfgUrl(), 'https://my.example');
  assert.deepEqual(cfgPubkeys(), [OTHER_KEY]);
  assert.equal(isDefaultServer(), false);
});

test('the official key on another address is still an override', () => {
  // A mirror, or a new home being tried out before the switch.
  store.clear();
  saveServer('https://mirror.example', DEFAULT_PUBKEYS[0]);
  assert.equal(cfgUrl(), 'https://mirror.example');
  assert.deepEqual(cfgPubkeys(), [DEFAULT_PUBKEYS[0]]);
  assert.equal(isDefaultServer(), false);
});
