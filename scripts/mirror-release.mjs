#!/usr/bin/env node
// Publishes a release's artifacts to the public repo the updater reads from.
//
//   GH_TOKEN=... node scripts/mirror-release.mjs <tag> <assets-dir> <notes-file>
//   node scripts/mirror-release.mjs --verify <tag>      only check the live feed
//
// The release is a draft until every asset has been uploaded, downloaded again
// and compared. A draft is invisible to the updater, so clients keep getting
// the previous version until the new one is complete.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASES_REPO = process.env.RELEASES_REPO || 'Bigollie8/2ndmonitor-releases';

/** null when there is nothing at that name; any other gh failure propagates. */
function ghOrNull(gh, args) {
  try {
    return JSON.parse(gh(args));
  } catch (e) {
    if (/release not found|HTTP 404/i.test(String(e?.stderr ?? '') + String(e?.message ?? ''))) return null;
    throw e;
  }
}

function isNewer(a, b) {
  const [x, y] = [a, b].map((t) => t.replace(/^v/, '').split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i] > y[i];
}

const hashes = (dir) => new Map(readdirSync(dir).map((name) =>
  [name, createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')]));

/** Names of assets that are missing, extra or different on the release. */
function differences({ gh, repo, tag, wanted }) {
  const dir = mkdtempSync(join(tmpdir(), 'mirror-check-'));
  try {
    gh(['release', 'download', tag, '--repo', repo, '--dir', dir]);
    const got = hashes(dir);
    return [...new Set([...wanted.keys(), ...got.keys()])].filter((n) => wanted.get(n) !== got.get(n));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function mirrorRelease({ gh, repo, tag, assetsDir, notesFile, log = console.log }) {
  const wanted = hashes(assetsDir);
  if (wanted.size === 0) throw new Error(`no assets to mirror in ${assetsDir}`);

  const latest = ghOrNull(gh, ['api', `repos/${repo}/releases/latest`])?.tag_name;
  if (latest && isNewer(latest, tag)) {
    throw new Error(`${repo} already serves ${latest}; publishing ${tag} as latest would roll the update feed back`);
  }

  const existing = ghOrNull(gh, ['release', 'view', tag, '--repo', repo, '--json', 'isDraft,assets']);
  if (!existing) {
    // The releases repo carries no source, so the tag is cut from its default
    // branch; it exists purely to hang assets off.
    gh(['release', 'create', tag, '--repo', repo, '--draft', '--target', 'main',
      '--title', `2ndMonitor ${tag}`, '--notes-file', notesFile]);
  } else if (!existing.isDraft) {
    if (existing.assets.length > 0 && differences({ gh, repo, tag, wanted }).length === 0) {
      log(`${tag} is already public with identical assets`);
      return;
    }
    gh(['release', 'edit', tag, '--repo', repo, '--draft=true']);
  }

  log(`uploading ${wanted.size} assets to the ${tag} draft on ${repo}`);
  gh(['release', 'upload', tag, ...[...wanted.keys()].map((n) => join(assetsDir, n)), '--repo', repo, '--clobber']);

  const bad = differences({ gh, repo, tag, wanted });
  if (bad.length > 0) {
    throw new Error(`these assets differ after upload, so ${tag} was left as a draft: ${bad.join(', ')}`);
  }
  gh(['release', 'edit', tag, '--repo', repo, '--draft=false', '--latest']);
  log(`published ${tag}`);
}

/** What an installed client, with no credentials, would trip over. */
export async function feedProblems({ fetch, repo, tag }) {
  const url = `https://github.com/${repo}/releases/latest/download/latest.json`;
  try {
    const res = await fetch(url);
    if (!res.ok) return [`${url} returned ${res.status}`];
    const manifest = await res.json();
    if (manifest.version !== tag.replace(/^v/, '')) return [`${url} serves ${manifest.version}, expected ${tag}`];
    const assets = [...new Set(Object.values(manifest.platforms ?? {}).map((p) => p.url))];
    if (assets.length === 0) return [`${url} lists no platforms`];
    const problems = [];
    for (const asset of assets) {
      const head = await fetch(asset, { method: 'HEAD' });
      if (!head.ok) problems.push(`${asset} returned ${head.status}`);
    }
    return problems;
  } catch (e) {
    return [`${url}: ${e?.message ?? e}`];
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const verifyOnly = process.argv[2] === '--verify';
  const [tag, assetsDir, notesFile] = process.argv.slice(verifyOnly ? 3 : 2);
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '') || (!verifyOnly && (!assetsDir || !notesFile))) {
    console.error('usage: mirror-release.mjs <vX.Y.Z> <assets-dir> <notes-file> | --verify <vX.Y.Z>');
    process.exit(1);
  }
  try {
    if (!verifyOnly) {
      const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      mirrorRelease({ gh, repo: RELEASES_REPO, tag, assetsDir, notesFile });
    }
    // GitHub can take a moment to move "latest" after a draft is published.
    let problems = [];
    for (let attempt = 1; attempt <= 6; attempt++) {
      problems = await feedProblems({ fetch, repo: RELEASES_REPO, tag });
      if (problems.length === 0) break;
      if (attempt < 6) await new Promise((r) => setTimeout(r, 10_000));
    }
    if (problems.length > 0) throw new Error(`the public update feed is not serving ${tag}: ${problems.join('; ')}`);
    console.log(`public update feed serves ${tag} and every installer it names is reachable`);
  } catch (e) {
    console.error(`::error::${String(e?.message ?? e).replace(/\r?\n/g, ' ')}`);
    process.exit(1);
  }
}
