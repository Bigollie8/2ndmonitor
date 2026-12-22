import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HaError, normalizeHaUrl, pressAction, toHaError, type HaState } from './homeAssistant';
import { parseWatts } from './energy';

const entity = (entity_id: string, state: string): HaState =>
  ({ entity_id, state, attributes: {}, last_updated: '' });

test('each failure kind from the native side reads as a sentence, unknown ones do not leak', (t) => {
  t.mock.method(console, 'warn', () => {});
  const err = toHaError('unauthorized');
  assert.ok(err instanceof HaError);
  assert.match(err.message, /rejected the token/);
  const odd = toHaError('Command ha_states not allowed by ACL');
  assert.ok(!(odd instanceof HaError));
  assert.doesNotMatch(odd.message, /ACL/);
  assert.ok(!(toHaError('toString') instanceof HaError));
});

test('normalizeHaUrl accepts what people type', () => {
  assert.equal(normalizeHaUrl(' homeassistant.local:8123/ '), 'http://homeassistant.local:8123');
  assert.equal(normalizeHaUrl('https://ha.example.com//'), 'https://ha.example.com');
  assert.equal(normalizeHaUrl('  '), '');
});

test('pressing toggles switches, fires scenes and ignores sensors', () => {
  assert.deepEqual(pressAction(entity('light.a', 'on')), { service: 'turn_off', optimistic: 'off' });
  assert.deepEqual(pressAction(entity('switch.a', 'off')), { service: 'turn_on', optimistic: 'on' });
  assert.deepEqual(pressAction(entity('scene.movie', '2026-01-01')), { service: 'turn_on', optimistic: null });
  assert.equal(pressAction(entity('sensor.temp', '20')), null);
});

test('parseWatts converts kilowatts and keeps unavailable as no reading', () => {
  assert.equal(parseWatts('2.5', 'kW'), 2500);
  assert.equal(parseWatts('430', 'W'), 430);
  assert.equal(parseWatts('unavailable', 'W'), null);
});
