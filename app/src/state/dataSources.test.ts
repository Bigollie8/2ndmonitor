import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DATA_SOURCES } from './dataSources';
import { NETWORK_SERVICES } from './networkServices';

// Not somebody's data: the app's own servers, accounts, or a site the user opens.
const NO_CREDIT = ['updates', 'marketplace', 'discord', 'twitch', 'home-assistant', 'browser', 'bundles'];

test('every service that supplies data is credited in Settings', () => {
  const credited = new Set(DATA_SOURCES.flatMap((s) => s.services));
  for (const s of NETWORK_SERVICES) {
    assert.equal(credited.has(s.id), !NO_CREDIT.includes(s.id), `${s.id}: add it to DATA_SOURCES or NO_CREDIT`);
  }
  for (const id of credited) assert.ok(NETWORK_SERVICES.some((s) => s.id === id), id);
});

test('the terms record covers every host data comes from', () => {
  const doc = readFileSync(new URL('../../../docs/data-sources.md', import.meta.url), 'utf8');
  for (const s of NETWORK_SERVICES) {
    if (NO_CREDIT.includes(s.id)) continue;
    for (const h of s.hosts) assert.ok(doc.includes(h), `${h} is missing from docs/data-sources.md`);
  }
});
