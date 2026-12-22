// scripts/rebuild-market.mjs
// Refill an empty marketplace from this repo. This is the disaster-recovery
// path for a store whose database is gone, and safe to run again: every step
// looks at what is already there.
//
//   MARKET_URL=https://market.basedsecurity.net ADMIN_TOKEN=... \
//   PUBLISHER_EMAIL=... PUBLISHER_PASSWORD=... PUBLISHER_HANDLE=... \
//   node scripts/rebuild-market.mjs
//
// It brings back the tiles and visualizers in bundles/, the MilkDrop presets,
// descriptions and collections. It CANNOT bring back accounts, ratings,
// reviews, comments, topics, follows or people's cloud preset backups. Tell
// users to register again; presets still on their own disk can be backed up
// again from there.
//
// Try it on a local server first (`cargo run -- init`, then
// `ADMIN_TOKEN=x cargo run`, in server/).
//
// The presets are not in git. Before running this, make them:
//   1. node scripts/extract-presets.mjs      -> bundles-presets/<id>/
//   2. scripts/preset-preview-capture.ts     -> their preview.png (see its header)
// A few presets render black, never get a preview and are left out on purpose.
// Without that folder everything else still runs, and this says so at the end.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLES = join(ROOT, 'bundles');
const PRESETS = join(ROOT, 'bundles-presets');

function need(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set. See the top of this file.`);
    process.exit(1);
  }
  return value;
}
const SERVER = need('MARKET_URL').replace(/\/+$/, '');
const ADMIN = need('ADMIN_TOKEN');
const EMAIL = need('PUBLISHER_EMAIL');
const PASSWORD = need('PUBLISHER_PASSWORD');
const HANDLE = need('PUBLISHER_HANDLE');

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${SERVER}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* an error in plain words */ }
  return { status: res.status, ok: res.ok, json, text };
}
async function must(what, ...args) {
  const res = await call(...args);
  if (!res.ok) throw new Error(`${what}: ${res.status} ${res.text}`);
  return res.json;
}
function run(script, env = {}) {
  const out = spawnSync(process.execPath, [join(ROOT, 'scripts', script.file), ...(script.args ?? [])], {
    stdio: 'inherit', env: { ...process.env, MARKET_URL: SERVER, ...env },
  });
  if (out.status !== 0) throw new Error(`${script.file} failed; fix what it says and run this again`);
}

/** Sign in, registering first when the account does not exist. An invite made
 *  with the admin token stands in for the confirmation mail. */
async function publisherToken() {
  const login = () => call('POST', '/auth/login', { body: { email: EMAIL, password: PASSWORD } });
  let res = await login();
  if (res.status === 401) {
    const { code } = await must('making an invite', 'POST', '/admin/invites', {
      token: ADMIN, body: { note: 'catalogue rebuild', maxUses: 1, expiresInDays: 1 },
    });
    const made = await call('POST', '/auth/register', { body: { email: EMAIL, password: PASSWORD, invite: code } });
    if (made.status === 409) throw new Error('that email has an account with another password');
    if (!made.ok) throw new Error(`registering: ${made.status} ${made.text}`);
    res = await login();
  }
  if (!res.ok) throw new Error(`signing in: ${res.status} ${res.text}`);
  return res.json.token;
}

async function setUpPublisher(token) {
  let { handle } = await must('reading the account', 'GET', '/account', { token });
  if (!handle) {
    await must('claiming the handle', 'POST', '/account/handle', { token, body: { handle: HANDLE } });
    handle = HANDLE;
  } else if (handle !== HANDLE) {
    throw new Error(`that account is @${handle}, not @${HANDLE}`);
  }
  // Ordinary accounts may publish ten things an hour.
  const who = await call('GET', '/admin/whoami', { token });
  if (!who.ok) {
    await must('giving the publisher a role', 'POST', '/admin/moderate', {
      token: ADMIN, body: { action: 'set-role', handle, role: 'moderator' },
    });
  }
}

const lf = (text) => text.replaceAll('\r\n', '\n');

/** Approve what this repo published, and nothing else: whatever is waiting is
 *  compared with the file here, so somebody else's submission stays in the
 *  queue for a person to read. */
async function approveOurs() {
  const { pending } = await must('reading the queue', 'GET', '/admin/queue', { token: ADMIN });
  let approved = 0;
  for (const item of pending) {
    const dir = join(BUNDLES, item.id);
    const file = ['main.js', 'view.json'].map((f) => join(dir, f)).find((f) => existsSync(f));
    const ours = /^[a-z0-9-]+$/.test(item.id) && file
      && lf(readFileSync(file, 'utf8')) === item.code
      && lf(readFileSync(join(dir, 'manifest.json'), 'utf8')) === item.manifest;
    if (!ours) {
      console.log(`- ${item.id}@${item.version} is not from this repo as it stands; left in the queue`);
      continue;
    }
    await must(`approving ${item.id}`, 'POST', '/admin/decide', {
      token: ADMIN, body: { id: item.id, version: item.version, approve: true, note: 'catalogue rebuild' },
    });
    approved++;
  }
  console.log(`${approved} approved`);
}

async function addCollections() {
  const wanted = JSON.parse(readFileSync(join(BUNDLES, 'collections.json'), 'utf8'));
  const { collections } = await must('reading collections', 'GET', '/collections');
  const present = new Set(collections.map((c) => c.slug));
  for (const c of wanted) {
    // One that exists may have been edited since.
    if (present.has(c.slug)) continue;
    await must(`adding ${c.slug}`, 'POST', '/admin/collections', { token: ADMIN, body: c });
    console.log(`+ ${c.slug}`);
  }
}

const step = (text) => console.log(`\n== ${text}`);
try {
  step(`Checking ${SERVER}`);
  const ready = await must('the server is not ready', 'GET', '/ready');
  console.log(`public key ${ready.pubkey}, ${ready.listed} versions listed`);

  step(`Signing in as @${HANDLE}`);
  const token = await publisherToken();
  await setUpPublisher(token);

  step('Publishing tiles and visualizers');
  run({ file: 'bundles.mjs', args: ['publish'] }, { MARKET_TOKEN: token, BUNDLES_DIR: BUNDLES });
  await approveOurs();

  const staged = existsSync(PRESETS)
    ? readdirSync(PRESETS).filter((id) => existsSync(join(PRESETS, id, 'preset.json')))
    : [];
  const noPreview = staged.filter((id) => !existsSync(join(PRESETS, id, 'preview.png')));
  if (staged.length) {
    step('Publishing presets');
    run({ file: 'bundles.mjs', args: ['publish'] }, { MARKET_TOKEN: token, BUNDLES_DIR: PRESETS });
  }

  step('Descriptions and collections');
  run({ file: 'backfill-metadata.mjs' }, { ADMIN_TOKEN: ADMIN });
  await addCollections();

  step('Result');
  const { bundles } = await must('reading the index', 'GET', '/index.json');
  const listed = new Set(bundles.map((b) => b.id));
  const missing = readdirSync(BUNDLES, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(BUNDLES, d.name, 'manifest.json')) && !listed.has(d.name))
    .map((d) => d.name);
  const count = (kind) => bundles.filter((b) => b.kind === kind).length;
  console.log(`${count('tile')} tiles, ${count('visualizer')} visualizers, ${count('preset')} presets listed`);
  if (!staged.length) console.log('No presets were published: bundles-presets/ is not there. See the top of this file.');
  if (noPreview.length) {
    console.log(`${noPreview.length} of ${staged.length} presets were left out because they have no preview.png.`
      + ' More than a few means step 2 at the top of this file was not finished.');
  }
  if (missing.length) throw new Error(`still missing: ${missing.join(', ')}`);
} catch (e) {
  console.error(`\n${e.message}`);
  process.exitCode = 1;
}
