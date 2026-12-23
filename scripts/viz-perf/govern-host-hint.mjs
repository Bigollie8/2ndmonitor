// Teaches the quality governor pasted into the visualizer bundles to follow the
// host's cost hint (viz.perf) and to report back (viz.stats).
//
//   node scripts/viz-perf/govern-host-hint.mjs --check [paths...]
//   node scripts/viz-perf/govern-host-hint.mjs --write [paths...] [--include-held]
//
// With no paths: docs/viz-kit/kit.js and every bundles/<id>/main.js.
//
// It only ever swaps a whole governor block it knows, byte for byte apart from
// line endings and indentation, for governor-host-hint.v1.js. A block somebody
// has edited is reported as "unrecognised" and nothing at all is written.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

/** Bundles another session is still reviewing. Not written without --include-held. */
export const HELD = ['beatgrid', 'freqgrid', 'strings', 'terrain', 'vectorscope'];
export const MARKER = '// host hint v1';

const OPEN = /^[ \t]*\/\/\/\/ KIT:governor[ \t]*\r?$/gm;
const CLOSE = /^[ \t]*\/\/\/\/ \/KIT:governor[ \t]*\r?$/gm;
const LOOKS_GOVERNED = /KIT:governor|\bgov(?:New|Set|Begin|End)\b/;

const normalise = (s) => s.split(/\r?\n/).map((l) => l.trim()).join('\n').trim();
const digest = (s) => createHash('sha256').update(normalise(s)).digest('hex');

/** Digests of the original blocks this tool may replace. */
const KNOWN_ORIGINALS = new Map([
  ['caf1aefb737d5771bb5e20b5f200fabb0e6fc5c9bb963a25dd729ff8ccdbfa8c', 'kit'],
]);

/** The canonical patched block, LF, no trailing newline. */
export const PATCHED = readFileSync(path.join(HERE, 'governor-host-hint.v1.js'), 'utf8')
  .replace(/\r\n/g, '\n').trimEnd();

/** Pure: { status: 'would-patch'|'already'|'none'|'unrecognised', output, reason? }.
 *  `output` equals `source` unless the status is 'would-patch'. */
export function patchSource(source) {
  const same = (status, reason) => ({ status, output: source, reason });
  const opens = [...source.matchAll(OPEN)];
  const closes = [...source.matchAll(CLOSE)];
  if (!opens.length && !closes.length) {
    return LOOKS_GOVERNED.test(source)
      ? same('unrecognised', 'uses the governor but has no KIT:governor block markers')
      : same('none');
  }
  if (opens.length !== 1 || closes.length !== 1 || closes[0].index < opens[0].index) {
    return same('unrecognised', `expected one KIT:governor block, found ${opens.length} opening and ${closes.length} closing marker(s)`);
  }
  const start = opens[0].index;
  const end = closes[0].index + closes[0][0].replace(/\r$/, '').length;
  const block = source.slice(start, end);
  if (normalise(block) === normalise(PATCHED)) return same('already');
  if (block.includes(MARKER)) return same('unrecognised', 'carries the host hint marker but differs from the canonical patched block');
  if (!KNOWN_ORIGINALS.has(digest(block))) return same('unrecognised', 'the governor block was edited locally; patch it by hand');
  const eol = block.includes('\r\n') ? '\r\n' : '\n';
  return { status: 'would-patch', output: source.slice(0, start) + PATCHED.replace(/\n/g, eol) + source.slice(end) };
}

export function defaultTargets(root = ROOT) {
  const bundles = path.join(root, 'bundles');
  return [
    path.join(root, 'docs/viz-kit/kit.js'),
    ...readdirSync(bundles, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(bundles, d.name, 'main.js'))
      .filter((p) => existsSync(p)),
  ];
}

export const isHeld = (file) => HELD.includes(path.basename(path.dirname(path.resolve(file))).toLowerCase());

/** Returns the exit code: 0 fine, 1 something needs a hand or was refused, 2 bad usage. */
export function run(argv, { root = ROOT, log = console.log } = {}) {
  const flags = argv.filter((a) => a.startsWith('--'));
  const paths = argv.filter((a) => !a.startsWith('--'));
  const unknown = flags.filter((f) => !['--check', '--write', '--include-held'].includes(f));
  const write = flags.includes('--write');
  if (unknown.length || write === flags.includes('--check')) {
    if (unknown.length) log(`unknown option: ${unknown.join(' ')}`);
    log('usage: govern-host-hint.mjs --check|--write [--include-held] [paths...]');
    return 2;
  }
  const includeHeld = flags.includes('--include-held');
  const results = (paths.length ? paths : defaultTargets(root)).map((file) => {
    const held = isHeld(file);
    try {
      return { file, held, ...patchSource(readFileSync(file, 'utf8')) };
    } catch (e) {
      return { file, held, status: 'unrecognised', reason: `cannot read: ${e.message}` };
    }
  });
  const bad = results.filter((r) => r.status === 'unrecognised');
  const refused = write && !includeHeld ? results.filter((r) => r.held && r.status === 'would-patch') : [];
  // All or nothing: a problem in one file, or a held bundle asked for by name, stops the lot.
  const abort = write && (bad.length > 0 || (paths.length > 0 && refused.length > 0));

  const words = { 'would-patch': 'would patch', already: 'already patched', none: 'no governor', unrecognised: 'UNRECOGNISED' };
  const count = {};
  for (const r of results) {
    let word = words[r.status];
    if (refused.includes(r)) word = 'held, not written';
    else if (write && !abort && r.status === 'would-patch') {
      writeFileSync(r.file, r.output);
      word = 'patched';
    }
    count[word] = (count[word] || 0) + 1;
    const notes = [r.reason, r.held && 'held: under review elsewhere'].filter(Boolean).join('; ');
    log(`${word.padEnd(18)} ${path.relative(root, path.resolve(r.file)).replace(/\\/g, '/')}${notes ? `  (${notes})` : ''}`);
  }
  log(Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', '));
  if (abort) log('Nothing was written: fix or leave out the files above first (--include-held allows the held bundles).');
  return bad.length || abort ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
