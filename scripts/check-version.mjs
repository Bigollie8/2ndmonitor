#!/usr/bin/env node
// Fails unless every file that stores the app version agrees, and agrees with
// the release tag when one is given.
//
//   node scripts/check-version.mjs [vX.Y.Z]
//
// latest.json takes its version from the tag while the installed app reports
// the one compiled in from tauri.conf.json. A tag pushed without the bump
// would therefore offer every user the same update again after each install.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** `[where, version | undefined]` per stored copy. `read(path)` returns a
 *  file's text. tauri.conf.json comes first: it is the one the app reports. */
export function readVersions(read) {
  const lock = JSON.parse(read('app/package-lock.json'));
  return [
    ['app/src-tauri/tauri.conf.json', JSON.parse(read('app/src-tauri/tauri.conf.json')).version],
    ['app/package.json', JSON.parse(read('app/package.json')).version],
    ['app/package-lock.json', lock.version],
    ['app/package-lock.json (root package)', lock.packages?.['']?.version],
    ['app/src-tauri/Cargo.toml',
      read('app/src-tauri/Cargo.toml').match(/^\[package\][^[]*?^version = "([^"]+)"/m)?.[1]],
    ['app/src-tauri/Cargo.lock',
      read('app/src-tauri/Cargo.lock').match(/^name = "second-monitor-hub"\r?\nversion = "([^"]+)"/m)?.[1]],
  ];
}

export function versionProblems(versions, tag) {
  const expected = tag ? tag.replace(/^v/, '') : versions[0][1];
  return versions
    .filter(([, version]) => !version || version !== expected)
    .map(([where, version]) => `${where} says ${version ?? '(no version found)'}, expected ${expected}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2];
  const versions = readVersions((p) => readFileSync(join(ROOT, p), 'utf8'));
  const problems = versionProblems(versions, tag);
  if (problems.length > 0) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  console.log(`version ${versions[0][1]} is consistent${tag ? ` and matches ${tag}` : ''}`);
}
