// scripts/bundles.mjs
// Validate, zip and publish bundles in bundles/<id>/ to the marketplace.
//   node scripts/bundles.mjs build            # validate + zip all
//   node scripts/bundles.mjs publish [id...]  # validate, then submit
//   node scripts/bundles.mjs seed             # validate + zip all into
//                                              # app/src-tauri/resources/seed/<kind>/
//
// NOTE ON THE REAL SERVER ROUTE (verified against server/src/*.rs — the
// server is the source of truth, not any plan doc):
//   - There is no `/admin/publish` endpoint. Submission is `POST /submissions`
//     (server/src/submit.rs), authenticated with a normal *user session*
//     bearer token (from `POST /auth/login`, itself gated on email
//     verification) — NOT the server's ADMIN_TOKEN. The admin token only
//     guards `/admin/queue` and `/admin/decide`, i.e. reviewing submissions,
//     not making them.
//   - The body is JSON, not multipart/form-data, and there is no zip upload:
//     `{ kind, manifest, code }` where `manifest` is the bundle's
//     manifest.json file content as a raw string and `code` is either
//     main.js's content (kind "visualizer") or view.json's content (kind
//     "tile" — see server/src/submit.rs: for "tile" it runs
//     `validate_view_spec(code)` and stores the result under the name
//     "main.js" internally, but the wire field is still `code`). The server
//     builds its own zip internally (`submit::zip_bundle`) once a submission
//     is approved; nothing here needs to ship a zip over the wire.
//   - Kind "preset" (a MilkDrop/Butterchurn preset) is the one exception:
//     the payload rides in a dedicated `preset_json` field, not `code` (see
//     server/src/submit.rs's `SubmitBody`), because presets are pure data —
//     `submit()` sets `auto_approve = body.kind == "preset"` and the
//     submission lands with status "approved" immediately, no human review
//     queue, no AI report (validation IS the entire review for pure data).
//   - For kind "visualizer" or "tile", a fresh submission instead lands with
//     status "pending" — it only appears in the signed `/index.json` after a
//     human approves it via `/admin/decide`. Publishing those two kinds is
//     therefore inherently two-step and NOT completed by this script alone.
// The server rejects a duplicate id@version outright (`INSERT OR IGNORE`
// affecting 0 rows -> 409), regardless of the prior row's status; republishing
// after a fix requires a version bump. This script skips ids/versions already
// present in the live (approved) index, and counts that 409 as "already
// there", so a run that stopped half way can simply be started again.
import { readdirSync, readFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
// BUNDLES_DIR lets this script build against a different staging root, e.g.
// bundles-presets/ (Task 7's staged MilkDrop preset folders), without moving
// those folders into bundles/ itself. Default stays bundles/ so every other
// verb (seed, the live-index skip check, etc.) behaves exactly as before.
const BUNDLES = process.env.BUNDLES_DIR ? resolve(process.env.BUNDLES_DIR) : join(ROOT, 'bundles');
const DIST = join(BUNDLES, 'dist');
// Where seed zips land for Tauri to bundle as resources. Layout mirrors what
// seed.rs (app/src-tauri/src/seed.rs) reads: resources/seed/<kind>/<id>-<version>.zip.
const SEED_ROOT = join(ROOT, 'app', 'src-tauri', 'resources', 'seed');
const SERVER = process.env.MARKET_URL ?? 'https://market.basedsecurity.net';

// Mirrors server/src/submit.rs's `sniff_image` + `validate_preview` exactly —
// same magic numbers, same cap — so a preview this script accepts is never
// rejected server-side, and one it rejects would have been rejected there too.
const PREVIEW_CAP = 262_144; // 256 KiB
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function startsWithMagic(buf, magic) {
  return buf.length >= magic.length && magic.every((b, i) => buf[i] === b);
}

/** A bundle's text as it is published: always LF. The server hashes what it is
 *  sent, so the same bundle published from a Windows and from a Mac checkout
 *  has to be the same bytes. */
const readText = (id, file) => readFileSync(join(BUNDLES, id, file), 'utf8').replaceAll('\r\n', '\n');

/** Reads bundles/<id>/preview.png if present and validates it against the
 *  server's exact rules (PNG or JPEG magic number, non-empty, <= 256 KiB of
 *  decoded bytes). Throws (fails the run loudly) rather than returning a
 *  preview the server would reject — matching the seed verb's precedent of
 *  refusing to emit an artifact the consumer would silently choke on.
 *  Returns null when there is no preview.png at all (a bundle without one
 *  publishes exactly as it does today). */
function readPreview(id) {
  const p = join(BUNDLES, id, 'preview.png');
  if (!existsSync(p)) return null;
  const buf = readFileSync(p);
  if (buf.length === 0) throw new Error(`${id}: preview.png is empty`);
  if (buf.length > PREVIEW_CAP) {
    throw new Error(`${id}: preview.png too large (${buf.length} > ${PREVIEW_CAP} bytes)`);
  }
  if (!startsWithMagic(buf, PNG_MAGIC) && !startsWithMagic(buf, JPEG_MAGIC)) {
    throw new Error(`${id}: preview.png is not a PNG or JPEG (bad magic number)`);
  }
  return buf;
}

const ID_RE = /^[a-z0-9-]{1,64}$/;
// m.version is interpolated straight into a PowerShell -Command string in
// zip() below. Only reachable by someone who can already edit the repo, but
// a version containing a quote (or backtick, `$`, etc.) would escape the
// Compress-Archive argument — reject anything that isn't a plain version-ish
// token before it ever reaches that string.
const VERSION_RE = /^[\w.+-]+$/;

// The `seed` verb's stricter charsets, mirroring `is_safe_id` / `is_safe_version`
// in app/src-tauri/src/seed.rs exactly — NOT the same as ID_RE/VERSION_RE above.
// build/publish legitimately allow the looser [\w.+-] charset (semver
// pre-release tags like "1.0.0-beta" are fine on the marketplace server), but
// a seed filename is `<id>-<version>.zip` split on the LAST hyphen
// (parse_seed_path). A version containing a hyphen shifts the split: e.g.
// "aurora-1.0.0-beta.zip" parses to id "aurora-1.0.0" (rejected by
// is_safe_id's dot exclusion) and version "beta" — parse_seed_path then
// returns None and seed_sync silently skips the file, so `npm run
// bundles:seed` would print a "✓" for a zip the installer can never install.
const SEED_ID_RE = /^[a-z0-9-]{1,64}$/;
const SEED_VERSION_RE = /^[a-z0-9.]{1,32}$/;

function bundleIds() {
  return readdirSync(BUNDLES, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'dist')
    .map((d) => d.name);
}

/** A bundle is a scripted visualizer (`main.js`), a declarative tile
 *  (`view.json`), or a MilkDrop preset (`preset.json`) — told apart by which
 *  file the folder actually has, same rule the smoke harness
 *  (sandbox/bundles.test.ts) uses for the first two. */
function bundleKind(id) {
  const hasMainJs = existsSync(join(BUNDLES, id, 'main.js'));
  const hasViewJson = existsSync(join(BUNDLES, id, 'view.json'));
  const hasPresetJson = existsSync(join(BUNDLES, id, 'preset.json'));
  if (hasMainJs && !hasViewJson && !hasPresetJson) return { kind: 'visualizer', codeFile: 'main.js' };
  if (hasViewJson && !hasMainJs && !hasPresetJson) return { kind: 'tile', codeFile: 'view.json' };
  if (hasPresetJson && !hasMainJs && !hasViewJson) return { kind: 'preset', codeFile: 'preset.json' };
  throw new Error(`${id}: must have exactly one of main.js (visualizer), view.json (tile), or preset.json (preset)`);
}

function validate(id) {
  if (!ID_RE.test(id)) throw new Error(`${id}: folder name is not a valid bundle id`);
  if (!existsSync(join(BUNDLES, id, 'manifest.json'))) throw new Error(`${id}: missing manifest.json`);
  const { kind, codeFile } = bundleKind(id);
  const m = JSON.parse(readFileSync(join(BUNDLES, id, 'manifest.json'), 'utf8'));
  if (m.id !== id) throw new Error(`${id}: manifest id is "${m.id}"`);
  if (m.api !== 1) throw new Error(`${id}: api must be 1`);
  if (!Array.isArray(m.permissions)) throw new Error(`${id}: permissions must be an array`);
  if (kind !== 'tile' && m.permissions.length !== 0) {
    throw new Error(`${id}: ${kind} bundles must not declare permissions`);
  }
  if (!m.version) throw new Error(`${id}: version is required`);
  if (!VERSION_RE.test(m.version)) throw new Error(`${id}: version "${m.version}" has characters outside [\\w.+-]`);
  if (kind === 'tile') {
    // Parseable JSON is all this script checks; the smoke harness runs the
    // real validateViewSpec (a TS module, not importable from this plain
    // .mjs script without a build step) against every tile bundle.
    try {
      JSON.parse(readFileSync(join(BUNDLES, id, 'view.json'), 'utf8'));
    } catch (e) {
      throw new Error(`${id}: view.json is not valid JSON: ${e.message}`);
    }
  }
  if (kind === 'preset') {
    // Same shallow check as the tile branch above: parseable JSON, and here
    // specifically an object (Butterchurn's preset format is a JSON object of
    // named shader/wave params, not an array or scalar) — the real preset
    // parser lives in the sandbox, not this plain .mjs script.
    let preset;
    try {
      preset = JSON.parse(readFileSync(join(BUNDLES, id, 'preset.json'), 'utf8'));
    } catch (e) {
      throw new Error(`${id}: preset.json is not valid JSON: ${e.message}`);
    }
    if (typeof preset !== 'object' || preset === null || Array.isArray(preset)) {
      throw new Error(`${id}: preset.json must be a JSON object`);
    }
  }
  return { m, kind, codeFile };
}

function zip(id, version, codeFile, outDir = DIST) {
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${id}-${version}.zip`);
  // PowerShell's Compress-Archive ships with Windows; no npm dependency needed.
  // This is a local build artifact for inspection/distribution outside the
  // marketplace flow — the live `/submissions` route does not consume it (see
  // note above): the server builds its own zip from the raw manifest/code
  // strings once a submission is approved.
  //
  // Only zip manifest.json + the kind's payload file (main.js or view.json) —
  // NOT `-Path '<dir>\*'`, which used to sweep up README.md and anything else
  // sitting in the bundle folder. `marketplace_install`'s entry allowlist
  // rejects any unexpected zip entry, so an extra file made the locally built
  // zip uninstallable (M11).
  const manifestPath = join(BUNDLES, id, 'manifest.json');
  const codePath = join(BUNDLES, id, codeFile);
  execFileSync('powershell', [
    '-NoProfile', '-Command',
    `Compress-Archive -Path '${manifestPath}','${codePath}' -DestinationPath '${out}' -Force`,
  ], { stdio: 'inherit' });
  return out;
}

/** Extracts the id portion of a `<id>-<version>.zip` filename by splitting on
 *  the LAST hyphen — mirrors `parse_seed_path`'s `rsplit_once('-')` in
 *  seed.rs, so an id containing a hyphen (`tile-quote`) is not confused with
 *  a different, longer id that merely shares its prefix. */
function stemIdOf(filename) {
  const stem = filename.replace(/\.zip$/i, '');
  const idx = stem.lastIndexOf('-');
  return idx === -1 ? null : stem.slice(0, idx);
}

/** Removes any other `<id>-*.zip` in `dir` so a version bump doesn't leave
 *  the old version's zip sitting alongside the new one — seed_sync (Rust)
 *  walks the whole directory and would otherwise see two versions of one id. */
function cleanStaleSeedZips(dir, id, keepVersion) {
  if (!existsSync(dir)) return;
  const keep = `${id}-${keepVersion}.zip`;
  for (const f of readdirSync(dir)) {
    if (f.toLowerCase().endsWith('.zip') && f !== keep && stemIdOf(f) === id) {
      unlinkSync(join(dir, f));
      console.log(`  - removed stale ${f}`);
    }
  }
}

async function liveIndex() {
  try {
    const res = await fetch(`${SERVER}/index.json`);
    if (!res.ok) return [];
    const idx = await res.json();
    return idx.bundles ?? [];
  } catch {
    console.warn('! could not read the live index; publishing without a skip check');
    return [];
  }
}

const [cmd, ...only] = process.argv.slice(2);
const ids = only.length ? only : bundleIds();
if (!ids.length) { console.error('no bundles found'); process.exit(1); }

// One malformed folder must not abort the whole run — with a dozen bundles
// landing, a single throw here would hide every other bundle's result.
// Collect per-bundle failures and report all of them, then fail the run.
const built = [];
const failed = [];
for (const id of ids) {
  try {
    const { m, kind, codeFile } = validate(id);
    let path = null;
    if (cmd === 'build') {
      path = zip(id, m.version, codeFile);
    } else if (cmd === 'seed') {
      // Defense in depth: reject anything parse_seed_path/is_safe_id/
      // is_safe_version (seed.rs) would reject, before writing a zip that
      // *looks* successful but that seed_sync will silently never install.
      // Do NOT rename or coerce the version to fit — fail the build instead.
      if (kind === 'preset') {
        // Same fail-loud precedent as the version-charset check below: refuse
        // to emit an artifact seed.rs would never install, rather than
        // silently skipping it. seed.rs only walks resources/seed/tile/ and
        // resources/seed/visualizer/ — presets are excluded from the seeded
        // (bundled-with-the-app) set by design; they only ever reach a user
        // via the marketplace's /submissions + /index.json flow.
        throw new Error(`${id}: presets are never seeded (seed.rs excludes them by design)`);
      }
      if (!SEED_ID_RE.test(id)) {
        throw new Error(`${id}: id has characters outside seed.rs's is_safe_id charset [a-z0-9-]`);
      }
      if (!SEED_VERSION_RE.test(m.version)) {
        throw new Error(
          `${id}: version "${m.version}" has characters outside seed.rs's is_safe_version charset ` +
          `[a-z0-9.] (no hyphen). Seed filenames are <id>-<version>.zip split on the LAST hyphen ` +
          `(parse_seed_path), so a hyphenated version like a pre-release tag cannot round-trip — ` +
          `bump to a plain version instead of coercing this one.`
        );
      }
      // `kind` here is only ever "tile" or "visualizer" at this point (the
      // "preset" case above already threw), matching the two subdirectories
      // seed.rs walks.
      const outDir = join(SEED_ROOT, kind);
      cleanStaleSeedZips(outDir, id, m.version);
      path = zip(id, m.version, codeFile, outDir);
    }
    console.log(`✓ ${id}@${m.version} (${kind})${path ? ` → ${path}` : ''}`);
    built.push({ id, version: m.version, kind, codeFile, path });
  } catch (e) {
    console.error(`✗ ${id}: ${e.message}`);
    failed.push(id);
  }
}

if (cmd === 'publish') {
  // A user *session* token, not the server's ADMIN_TOKEN — obtain one via
  // POST /auth/register (or /auth/login if the account already exists) with
  // a verified email; see server/src/auth.rs. The admin token only guards
  // /admin/queue and /admin/decide, which this script does not call.
  const token = process.env.MARKET_TOKEN;
  if (!token) { console.error('MARKET_TOKEN is not set (a user session token, not the server admin token — see server/src/auth.rs)'); process.exit(1); }
  const live = await liveIndex();
  for (const b of built) {
    if (live.some((l) => l.id === b.id && l.version === b.version)) {
      console.log(`- ${b.id}@${b.version} already published, skipping`);
      continue;
    }

    // The offline pipeline's render gate deliberately withholds preview.png from
    // a preset that renders black — such a preset is staged (it passed
    // validate()'s shallow JSON checks) but must never be published, since a
    // published preset with no preview is indistinguishable from one nobody got
    // around to generating a preview for. One gate-rejected preset must not
    // block the rest of the batch, and is no failure either: some presets
    // render black for good. Only asking for one by name and not getting it is.
    if (b.kind === 'preset' && !existsSync(join(BUNDLES, b.id, 'preview.png'))) {
      console.log(`- ${b.id}: preset has no preview.png (render-gate reject), not publishing`);
      if (only.length) process.exitCode = 1;
      continue;
    }

    const manifest = readText(b.id, 'manifest.json');
    const code = readText(b.id, b.codeFile);

    // bundles/<id>/preview.png never enters the zip (the installer's entry
    // allowlist would reject it) — it travels only as this JSON field. Skip
    // just this bundle rather than submit one whose preview the server will
    // reject; readPreview() already applied the server's exact rules. One
    // bad preview must not block unrelated bundles later in the batch — same
    // isolation principle as the validate/zip loop's failed[] above and the
    // submission-failure handling three lines below.
    let preview;
    try {
      const buf = readPreview(b.id);
      // Contract with server/src/submit.rs's `SubmitBody.preview`: base64,
      // standard alphabet, WITH padding — i.e. exactly what Node's
      // `Buffer.from(bytes).toString('base64')` (used here) produces. The
      // server decodes with `base64::engine::general_purpose::STANDARD`,
      // which expects the same. A different alphabet or stripped padding
      // decodes to garbage or fails outright.
      if (buf) preview = buf.toString('base64');
    } catch (e) {
      console.error(`✗ ${b.id}: ${e.message}`);
      process.exitCode = 1;
      continue;
    }

    // Wire field per server/src/submit.rs: presets go over as `preset_json`,
    // not `code` — the server's SubmitBody has a dedicated field for them
    // (they're stored/validated differently from a visualizer's main.js or a
    // tile's view.json). Every other kind keeps sending `code` unchanged.
    const payload = b.kind === 'preset' ? { preset_json: code } : { code };
    const submit = () => fetch(`${SERVER}/submissions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: b.kind, manifest, ...payload, ...(preview ? { preview } : {}) }),
    });
    let res = await submit();
    // Submissions are limited per minute, and a full catalogue is well past
    // that. A wait longer than this is the hourly allowance of an account
    // without a staff role, which is worth stopping for.
    for (let tries = 0; res.status === 429 && tries < 5; tries++) {
      const wait = Number(res.headers.get('retry-after') ?? 60);
      if (wait > 120) break;
      console.log(`  waiting ${wait}s, the server limits submissions`);
      await new Promise((done) => setTimeout(done, wait * 1000));
      res = await submit();
    }
    if (res.status === 409) {
      console.log(`- ${b.id}@${b.version} already submitted, skipping`);
    } else if (!res.ok) {
      console.error(`✗ ${b.id}: ${res.status} ${await res.text()}`);
      process.exitCode = 1;
    } else {
      const out = await res.json();
      console.log(`↑ submitted ${b.id}@${b.version} — status: ${out.status}${out.status === 'pending' ? ' (awaiting admin approval via /admin/decide before it appears in /index.json)' : ''}`);
    }
  }
}

if (cmd !== 'build' && cmd !== 'publish' && cmd !== 'seed') {
  console.error('usage: node scripts/bundles.mjs build|publish|seed [id...]');
  process.exit(1);
}

if (failed.length) {
  console.error(`\n${failed.length} of ${ids.length} bundle(s) failed validation: ${failed.join(', ')}`);
  process.exit(1);
}
