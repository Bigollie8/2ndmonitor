import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { mirrorRelease, feedProblems } from './mirror-release.mjs';

const ASSETS = { 'app-setup.exe': 'exe-bytes', 'app-setup.exe.sig': 'sig', 'latest.json': '{"v":1}' };

/** A releases repo in memory. `calls` records every state-changing command
 *  along with what the public could see when it ran. */
function fakeRepo({ releases = {}, corrupt = null } = {}) {
  const calls = [];
  const flag = (args, name) => args[args.indexOf(name) + 1];
  const gh = (args) => {
    const [area, verb, tag] = args;
    if (area === 'api') {
      const live = Object.entries(releases).filter(([, r]) => !r.draft).map(([t]) => t);
      if (live.length === 0) throw new Error('gh: Not Found (HTTP 404)');
      return JSON.stringify({ tag_name: live.at(-1) });
    }
    const release = releases[tag];
    if (verb === 'create') {
      assert.ok(!release, 'created twice');
      releases[tag] = { draft: args.includes('--draft'), assets: {} };
    } else if (!release) {
      throw new Error('release not found');
    } else if (verb === 'view') {
      return JSON.stringify({ isDraft: release.draft, assets: Object.keys(release.assets).map((name) => ({ name })) });
    } else if (verb === 'upload') {
      for (const f of args.slice(3, args.indexOf('--repo'))) {
        const name = basename(f);
        release.assets[name] = name === corrupt ? 'garbled' : readFileSync(f, 'utf8');
      }
    } else if (verb === 'download') {
      for (const [name, text] of Object.entries(release.assets)) writeFileSync(join(flag(args, '--dir'), name), text);
    } else if (verb === 'edit') {
      release.draft = args.includes('--draft=true');
    }
    if (verb !== 'view' && verb !== 'download') calls.push({ verb, draft: releases[tag].draft });
    return '';
  };
  return { gh, calls, releases };
}

function run(repo, tag = 'v1.2.0') {
  const dir = mkdtempSync(join(tmpdir(), 'mirror-test-'));
  try {
    const assetsDir = join(dir, 'assets');
    mkdirSync(assetsDir);
    for (const [name, text] of Object.entries(ASSETS)) writeFileSync(join(assetsDir, name), text);
    assert.equal(readdirSync(assetsDir).length, 3);
    mirrorRelease({ gh: repo.gh, repo: 'o/r', tag, assetsDir, notesFile: 'notes.md', log: () => {} });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a new release stays a draft until every asset is up', () => {
  const repo = fakeRepo({ releases: { 'v1.1.0': { draft: false, assets: {} } } });
  run(repo);
  assert.deepEqual(repo.calls, [
    { verb: 'create', draft: true }, { verb: 'upload', draft: true }, { verb: 'edit', draft: false },
  ]);
  assert.deepEqual(repo.releases['v1.2.0'], { draft: false, assets: ASSETS });
});

test('the first release ever has no latest to compare with', () => {
  const repo = fakeRepo();
  run(repo);
  assert.equal(repo.releases['v1.2.0'].draft, false);
});

test('an asset that comes back different is never published', () => {
  const repo = fakeRepo({ corrupt: 'app-setup.exe' });
  assert.throws(() => run(repo), /app-setup\.exe/);
  assert.equal(repo.releases['v1.2.0'].draft, true);
});

test('a rerun finishes a draft left by a failed attempt', () => {
  const repo = fakeRepo({ releases: { 'v1.2.0': { draft: true, assets: { 'latest.json': 'old' } } } });
  run(repo);
  assert.deepEqual(repo.releases['v1.2.0'], { draft: false, assets: ASSETS });
});

test('a rerun with identical assets leaves the live release alone', () => {
  const repo = fakeRepo({ releases: { 'v1.2.0': { draft: false, assets: { ...ASSETS } } } });
  run(repo);
  assert.deepEqual(repo.calls, []);
});

test('a rerun with rebuilt assets takes the release down before replacing them', () => {
  // Overwriting live would pair the old signature with the new installer for
  // anyone updating mid-upload. As a draft, clients just see the previous one.
  const repo = fakeRepo({ releases: { 'v1.2.0': { draft: false, assets: { ...ASSETS, 'app-setup.exe': 'old' } } } });
  run(repo);
  assert.deepEqual(repo.calls, [
    { verb: 'edit', draft: true }, { verb: 'upload', draft: true }, { verb: 'edit', draft: false },
  ]);
});

test('rerunning an old tag cannot make it the latest release again', () => {
  const repo = fakeRepo({ releases: { 'v1.10.0': { draft: false, assets: {} } } });
  assert.throws(() => run(repo, 'v1.9.0'), /v1\.10\.0/);
  assert.deepEqual(repo.calls, []);
});

const feed = (version, url) => ({
  version, platforms: { 'windows-x86_64': { url }, 'darwin-aarch64': { url } },
});
const fakeFetch = (manifest, assetStatus = 200) => async (url, init) =>
  init?.method === 'HEAD'
    ? new Response(null, { status: assetStatus })
    : new Response(JSON.stringify(manifest), { status: 200 });
const GOOD = 'https://github.com/o/r/releases/download/v1.2.0/app.exe';

test('the feed check wants the new version and reachable installers', async () => {
  const check = (f) => feedProblems({ fetch: f, repo: 'o/r', tag: 'v1.2.0' });
  assert.deepEqual(await check(fakeFetch(feed('1.2.0', GOOD))), []);
  assert.match((await check(fakeFetch(feed('1.1.0', GOOD))))[0], /1\.1\.0/);
  assert.match((await check(fakeFetch(feed('1.2.0', GOOD), 404)))[0], /404/);
  assert.match((await check(fakeFetch({ version: '1.2.0', platforms: {} })))[0], /no platforms/);
  assert.match((await check(async () => new Response('', { status: 404 })))[0], /404/);
  assert.match((await check(async () => { throw new Error('offline'); }))[0], /offline/);
});
