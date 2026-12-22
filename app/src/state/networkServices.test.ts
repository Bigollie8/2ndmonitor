import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NETWORK_SERVICES, renderPrivacyDoc, servicesForTile } from './networkServices';
import { TILE_META } from './tileMeta';

const appDir = fileURLToPath(new URL('../..', import.meta.url));

/** Hosts that appear in the code but are never contacted by the app. */
const NOT_CONTACTED = new Set([
  // Placeholders and test data.
  'example.com', 'market.example.com', 'bbc.example', 'x.test',
  // Links a click opens in the user's own browser: articles from the feeds,
  // and the Equalizer APO download page.
  'www.bbc.co.uk', 'www.npr.org', 'www.nytimes.com', 'sourceforge.net',
]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'tile-capture' ? [] : sources(p); // a dev-only page
    return /\.(tsx?|rs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

function hostsIn(text: string): string[] {
  const code = text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');
  return [...code.matchAll(/\b(?:https|wss):\/\/((?:\$?\{[^}]*\}|[A-Za-z0-9.-])+)/g)]
    .map((m) => m[1]!.replace(/\$?\{[^}]*\}/g, '*').replace(/\.+$/, '').toLowerCase())
    .filter((h) => /[a-z]\.[a-z]/.test(h) || /\*\.[a-z]/.test(h));
}

test('every host in the code is disclosed', () => {
  const known = new Set(NETWORK_SERVICES.flatMap((s) => s.hosts));
  const files = [
    ...sources(join(appDir, 'src')), ...sources(join(appDir, 'src-tauri', 'src')),
    join(appDir, 'src-tauri', 'tauri.conf.json'),
  ];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (f.endsWith('networkServices.ts')) continue;
    if (f.endsWith('dataSources.ts')) continue; // credits: links a click opens in the browser
    for (const h of hostsIn(readFileSync(f, 'utf8'))) {
      seen.add(h);
      if (!known.has(h) && !NOT_CONTACTED.has(h) && h !== 'schema.tauri.app') missing.push(`${h} in ${f}`);
    }
  }
  assert.deepEqual(missing, [], 'add these to NETWORK_SERVICES, then run `npm run gen:privacy`');
  // And the scan itself works: it must have found the ones we know are there.
  for (const h of ['lrclib.net', 'api.open-meteo.com', 'github.com', 'ws*.blitzortung.org']) assert.ok(seen.has(h), h);
});

test('PRIVACY.md is up to date', () => {
  const doc = readFileSync(join(appDir, '..', 'PRIVACY.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(doc, renderPrivacyDoc(), 'run `npm run gen:privacy` in app/');
});

test('rows name real tiles, and online tiles have a row', () => {
  for (const s of NETWORK_SERVICES) for (const t of s.tiles ?? []) assert.ok(t in TILE_META, `${s.id}: ${t}`);
  assert.deepEqual(servicesForTile('scratchpad'), []);
  for (const t of ['aircraft', 'stocks', 'news', 'homeAssistant']) assert.ok(servicesForTile(t).length > 0, t);
});
