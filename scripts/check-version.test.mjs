import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readVersions, versionProblems } from './check-version.mjs';

const files = (v, over = {}) => ({
  'app/src-tauri/tauri.conf.json': JSON.stringify({ version: v }),
  'app/package.json': JSON.stringify({ version: v }),
  'app/package-lock.json': JSON.stringify({ version: v, packages: { '': { version: v } } }),
  'app/src-tauri/Cargo.toml':
    `[package]\nname = "second-monitor-hub"\nversion = "${v}"\n\n[dependencies]\nserde = { version = "1" }\n`,
  'app/src-tauri/Cargo.lock':
    `[[package]]\nname = "scopeguard"\nversion = "1.2.0"\n\n[[package]]\nname = "second-monitor-hub"\nversion = "${v}"\n`,
  ...over,
});
const problems = (contents, tag) => versionProblems(readVersions((p) => contents[p]), tag);

test('matching files pass, with and without a matching tag', () => {
  assert.deepEqual(problems(files('1.2.3')), []);
  assert.deepEqual(problems(files('1.2.3'), 'v1.2.3'), []);
  assert.deepEqual(problems(files('1.2.3'), '1.2.3'), []);
});

test('CRLF checkouts read the same', () => {
  const crlf = Object.fromEntries(
    Object.entries(files('1.2.3')).map(([k, t]) => [k, t.replace(/\n/g, '\r\n')]));
  assert.deepEqual(problems(crlf), []);
});

test('a tag pushed without the bump names every stale place', () => {
  const found = problems(files('1.2.3'), 'v1.2.4');
  assert.equal(found.length, 6);
  assert.match(found[0], /tauri\.conf\.json.*1\.2\.3.*1\.2\.4/);
});

test('one forgotten file is reported without a tag', () => {
  const found = problems(files('1.2.3', { 'app/package.json': '{"version":"1.2.2"}' }));
  assert.equal(found.length, 1);
  assert.match(found[0], /app\/package\.json/);
});

test('a version that cannot be found is a problem, not a pass', () => {
  const found = problems(files('1.2.3', { 'app/src-tauri/Cargo.lock': '' }));
  assert.equal(found.length, 1);
  assert.match(found[0], /Cargo\.lock/);
});

test('the repository agrees with itself, and the CLI rejects a wrong tag', () => {
  const script = fileURLToPath(new URL('./check-version.mjs', import.meta.url));
  const ok = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(spawnSync(process.execPath, [script, 'v0.0.0'], { encoding: 'utf8' }).status, 1);
});
