// scripts/gen-third-party-licenses.mjs
// Regenerates THIRD-PARTY-LICENSES.md from the REAL dependency trees.
//
//   node scripts/gen-third-party-licenses.mjs [--check]
//
// Two sources, because this app ships two dependency graphs into one binary:
//   - npm:   app/node_modules/**/package.json  (what Vite bundles into the webview)
//   - cargo: `cargo metadata` for app/src-tauri (what links into the exe)
//
// npm devDependencies (vite, tsx, eslint) are left out: they never reach a
// user's machine. The one exception is butterchurn-presets, whose presets are
// copied into the app; it is in ASSETS below with the fonts. For cargo this is
// the app crate's whole resolved graph, build scripts included, because
// `cargo metadata` does not say which crates end up in the binary and listing
// one too many is the harmless mistake.
//
// The output is the same on every OS: cargo is asked for both shipping
// platforms at once, wherever this runs.
//
// `--check` exits non-zero if the generated content differs from the files on
// disk, so CI can catch a dependency added without refreshing the notices.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'app');
const OUT = join(ROOT, 'THIRD-PARTY-LICENSES.md');
/** Copies Tauri bundles into the installer — see the write step below. */
const LEGAL = join(APP, 'src-tauri', 'resources', 'legal');

/** Things copied into the app that no package manager knows are there. */
const PRESET_PACK = join(APP, 'src', 'components', 'milkdrop-starter-pack.json');
const ICON_LICENCE = join(APP, 'src', 'components', 'iconPaths.LICENSE.txt');
const FONTS = [
  { name: 'Inter', url: 'https://github.com/rsms/inter', file: 'OFL-Inter.txt' },
  { name: 'JetBrains Mono', url: 'https://github.com/JetBrains/JetBrainsMono', file: 'OFL-JetBrainsMono.txt' },
  { name: 'Schibsted Grotesk', url: 'https://github.com/schibsted/schibsted-grotesk', file: 'OFL-SchibstedGrotesk.txt' },
];

// Plain code-unit order: localeCompare can differ between machines, and the
// output has to be byte-identical for --check.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => byText(a.name, b.name) || byText(a.version, b.version);

const LICENCE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense)/i;

/** The licence and notice files a package ships in its root folder. */
function licenceTexts(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && LICENCE_FILE.test(f.name))
    .map((f) => readFileSync(join(dir, f.name), 'utf8'));
}

/** One entry per distinct text with every package that carries it. Copies that
 *  differ only in spacing or punctuation count as the same text. */
export function groupTexts(rows) {
  const groups = new Map();
  for (const row of rows) {
    for (const text of row.texts) {
      const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (!key) continue;
      if (!groups.has(key)) {
        const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
          .split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
        groups.set(key, { text: clean, users: new Set() });
      }
      groups.get(key).users.add(`${row.name} ${row.version}`.trim());
    }
  }
  return [...groups.values()].map((g) => ({ text: g.text, users: [...g.users].sort(byText) }))
    .sort((a, b) => b.users.length - a.users.length || byText(a.users[0], b.users[0]) || byText(a.text, b.text));
}

/** Runtime npm deps, resolved transitively from app/package.json's
 *  `dependencies` (NOT devDependencies — see the header). */
function npmPackages() {
  const rootPkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8'));
  const wanted = new Set(Object.keys(rootPkg.dependencies ?? {}));
  const seen = new Map();
  const modules = join(APP, 'node_modules');
  if (!existsSync(modules)) {
    throw new Error('app/node_modules is missing — run `npm --prefix app install` first');
  }

  const read = (name) => {
    const p = join(modules, name, 'package.json');
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
  };

  // Breadth-first over the flat node_modules layout npm installs.
  const queue = [...wanted];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    const pkg = read(name);
    if (!pkg) continue;
    seen.set(name, {
      name: pkg.name ?? name,
      version: pkg.version ?? '?',
      license: normaliseLicense(pkg),
      url: repoUrl(pkg),
      authors: typeof pkg.author === 'string' ? pkg.author : pkg.author?.name ?? '',
      texts: licenceTexts(join(modules, name)),
    });
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (!seen.has(dep)) queue.push(dep);
    }
  }
  return [...seen.values()].sort(byName);
}

function normaliseLicense(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(' OR ');
  return 'UNKNOWN';
}

function repoUrl(pkg) {
  const r = pkg.repository;
  const raw = typeof r === 'string' ? r : r?.url;
  if (!raw) return pkg.homepage ?? '';
  if (/^[\w.-]+\/[\w.-]+$/.test(raw)) return `https://github.com/${raw}`;
  return raw.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://');
}

/** The app crate's resolved dependency graph, for Windows and macOS together. */
function cargoCrates() {
  const json = execFileSync(
    'cargo',
    ['metadata', '--locked', '--format-version', '1',
      ...['x86_64-pc-windows-msvc', 'aarch64-apple-darwin', 'x86_64-apple-darwin']
        .flatMap((target) => ['--filter-platform', target])],
    {
      cwd: join(APP, 'src-tauri'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const meta = JSON.parse(json);
  const local = new Set(meta.workspace_members ?? []);
  return meta.packages
    .filter((p) => !local.has(p.id))
    .map((p) => ({
      name: p.name,
      version: p.version,
      license: p.license ?? (p.license_file ? `see ${p.license_file}` : 'UNKNOWN'),
      url: p.repository ?? p.homepage ?? '',
      authors: (p.authors ?? []).join(', '),
      texts: licenceTexts(dirname(p.manifest_path)),
    }))
    .sort(byName);
}

function tally(rows) {
  const counts = new Map();
  for (const r of rows) counts.set(r.license, (counts.get(r.license) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]));
}

function table(rows) {
  const lines = ['| Package | Version | Licence |', '| --- | --- | --- |'];
  for (const r of rows) {
    const name = r.url ? `[${r.name}](${r.url})` : r.name;
    lines.push(`| ${name} | ${r.version} | ${r.license} |`);
  }
  return lines.join('\n');
}

/** Packages that ship no licence file, so the credit has to be spelled out. */
function withoutText(rows) {
  return rows.filter((r) => r.texts.length === 0).map((r) =>
    `- ${r.url ? `[${r.name}](${r.url})` : r.name} ${r.version}, ${r.license}${r.authors ? `, by ${r.authors}` : ''}`);
}

function build() {
  const npm = npmPackages();
  const cargo = cargoCrates();
  const presetPackDir = join(APP, 'node_modules', 'butterchurn-presets');
  const assets = [
    ...FONTS.map((f) => ({
      name: `${f.name} (font)`, version: '', texts: [readFileSync(join(APP, 'public', 'fonts', f.file), 'utf8')],
    })),
    { name: 'butterchurn-presets', version: '', texts: licenceTexts(presetPackDir) },
    { name: 'Lucide (icons)', version: '', texts: [readFileSync(ICON_LICENCE, 'utf8')] },
  ];
  const presets = Object.keys(JSON.parse(readFileSync(PRESET_PACK, 'utf8')));
  const unknown = [...npm, ...cargo].filter((r) => r.license === 'UNKNOWN');
  const texts = groupTexts([...npm, ...cargo, ...assets]);

  const body = `# Third-party licences

Second-Monitor Hub itself is licensed under the Business Source License 1.1
(see \`LICENSE\`). It redistributes the third-party components listed below,
each under its own licence, and those licences continue to govern those
components. The full licence texts are at the end of this file.

This file is generated — run \`node scripts/gen-third-party-licenses.mjs\`
after changing dependencies. It covers the Windows and macOS builds together.

## Fonts (bundled with the application)

Each is licensed under the SIL Open Font License 1.1.

${FONTS.map((f) => `- [${f.name}](${f.url})`).join('\n')}

## Icons (bundled with the application)

The interface icons are copied from [Lucide](https://lucide.dev) under the ISC
licence. Some of them derive from Feather, under the MIT licence.

## MilkDrop presets (bundled with the application)

The built-in MilkDrop visualizer includes ${presets.length} presets, converted for Butterchurn
and distributed in [butterchurn-presets](https://github.com/jberg/butterchurn-presets)
under the MIT licence. The presets themselves are the work of the artists named
in their titles:

${presets.map((name) => `- ${name.replace(/([\\_[\]*])/g, '\\$1')}`).join('\n')}

## JavaScript (bundled into the application webview)

${npm.length} packages.

${tally(npm).map(([l, n]) => `- ${l}: ${n}`).join('\n')}

${table(npm)}

## Rust (used to build the application binary)

${cargo.length} crates. The source code of those under the MPL-2.0 is available from the
repository each name links to.

${tally(cargo).map(([l, n]) => `- ${l}: ${n}`).join('\n')}

${table(cargo)}
${unknown.length > 0 ? `
## Needs attention

${unknown.length} component(s) declare no licence in their metadata and must be
checked by hand before a release:

${unknown.map((r) => `- ${r.name} ${r.version}`).join('\n')}
` : ''}
## Components that ship no licence file

These declare a licence without including its text. The standard text of each
licence appears below under other components.

${withoutText([...npm, ...cargo]).join('\n')}

## Licence texts

${texts.map((t) => `### ${t.users.join(', ')}\n\n~~~~text\n${t.text}\n~~~~`).join('\n\n')}
`;
  return { body, npm, cargo, unknown };
}

function main() {
  const { body, npm, cargo, unknown } = build();
  // The installer's copies live inside the crate because Tauri resource paths
  // that climb out of src-tauri with ../.. are fragile. A stale notice file in
  // a shipped installer is exactly the failure this script exists to prevent,
  // so they are written, and checked, along with the original.
  const outputs = [
    [OUT, body],
    [join(LEGAL, 'THIRD-PARTY-LICENSES.md'), body],
    [join(LEGAL, 'LICENSE.txt'), readFileSync(join(ROOT, 'LICENSE'), 'utf8')],
  ];
  if (process.argv.includes('--check')) {
    // Line endings are ignored: git may check these out as CRLF on Windows.
    const lf = (s) => s.replace(/\r\n/g, '\n');
    const stale = outputs.filter(([path, want]) => !existsSync(path) || lf(readFileSync(path, 'utf8')) !== lf(want));
    if (stale.length > 0) {
      for (const [path] of stale) console.error(`${path} is out of date`);
      console.error('run node scripts/gen-third-party-licenses.mjs and commit the result');
      process.exit(1);
    }
    console.log('third-party licence files are up to date');
    return;
  }
  mkdirSync(LEGAL, { recursive: true });
  for (const [path, text] of outputs) writeFileSync(path, text);
  console.log(`wrote ${OUT} and the bundled copies: ${npm.length} npm packages, ${cargo.length} cargo crates`);
  if (unknown.length > 0) {
    console.warn(`! ${unknown.length} component(s) declare no licence — see the "Needs attention" section`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
