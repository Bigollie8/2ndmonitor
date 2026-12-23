#!/usr/bin/env node
// The capture lab: runs one visualizer bundle against the app's real sandbox
// document with a fixed synthetic song, takes pictures, and times it.
// Usage and how to read the output: LAB.md beside this file.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const PROJECTS = join(ROOT, '..');
const SWARM = join(PROJECTS, '2ndmonitor-vizswarm');
const SHOTS = join(SWARM, 'data', 'shots');
const PW = join(PROJECTS, '2ndmonitor-swarm', 'pw', 'package.json');
const POSTERS = join(ROOT, 'app', 'src', 'assets', 'posters');

const MOMENTS = [['silence', 0.8], ['quiet', 2.8], ['drop', 5.1], ['loud', 9.55]];
const HERO_AT = 9.55; // a kick and a snare landed 50 ms ago
const SONG_END = 12;
const SHAPES = [['wide', 1152, 388], ['16:9', 1280, 720], ['tall', 540, 720]];
const PREVIEW_CAP = 262_144; // as in scripts/preview-capture.ts
const POSTER_GOAL = 18_000; // all posters together must stay under 1 MB (previewSource.test.ts)
const CODE_CAP = 256 * 1024;
const WATCHDOG_MS = Number(process.env.VIZ_LAB_TIMEOUT_MS) || 240_000;

// Only a few captures may use the graphics card at once. Fourteen agents
// rendering 3D scenes flat out at the same moment took the display driver, and
// the whole PC, down on 2026-12-22. Each run takes a slot before it starts a
// browser and gives it back when it exits; a slot whose owner died is reclaimed.
const LOCKS = join(SWARM, 'data', 'locks');
const GPU_SLOTS = Number(process.env.VIZ_LAB_GPU_SLOTS) || 1; // one capture at a time, by the owner's request
const SLOT_STALE_MS = 6 * 60_000;
let gpuSlot = null;
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function releaseGpu() {
  if (gpuSlot) { try { rmSync(gpuSlot, { recursive: true, force: true }); } catch { /* best effort */ } gpuSlot = null; }
  if (benchHeld) { try { rmSync(join(LOCKS, 'bench'), { recursive: true, force: true }); } catch { /* best effort */ } benchHeld = false; }
}
const BENCH = join(LOCKS, 'bench');
let benchHeld = false;
// True while a live owner holds the folder; clears it when the owner is gone.
function lockHeld(dir) {
  if (!existsSync(dir)) return false;
  try {
    const owner = JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'));
    if (pidAlive(owner.pid) && Date.now() - owner.at <= SLOT_STALE_MS) return true;
    rmSync(dir, { recursive: true, force: true });
    return false;
  } catch {
    // No readable owner yet: being written this instant, or its writer died.
    try { if (Date.now() - statSync(dir).mtimeMs > 15_000) { rmSync(dir, { recursive: true, force: true }); return false; } } catch { return false; }
    return true;
  }
}
function tryTake(dir) {
  try { mkdirSync(dir); writeFileSync(join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() })); return true; }
  catch (e) { if (e.code !== 'EEXIST') throw e; lockHeld(dir); return false; }
}
const nap = () => new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
// A capture takes one of GPU_SLOTS slots, and never starts while a timing run
// holds or is waiting for the card. A timing run (exclusive) announces itself
// first, which stops new captures, then waits until every slot is empty, so it
// is never measured against, or on top of, anything else this tool draws.
async function acquireGpu(exclusive) {
  mkdirSync(LOCKS, { recursive: true });
  let told = false;
  const tell = (why) => { if (!told) { console.error(why); told = true; } };
  if (exclusive) {
    while (!tryTake(BENCH)) { tell('waiting: another timing run is in progress (they run one at a time)'); await nap(); }
    benchHeld = true;
    for (;;) {
      let busy = false;
      for (let i = 0; i < GPU_SLOTS; i++) if (lockHeld(join(LOCKS, `gpu-${i}`))) busy = true;
      if (!busy) return;
      tell('waiting: captures are still running; the timing run starts when the graphics card is idle');
      await nap();
    }
  }
  for (;;) {
    if (!lockHeld(BENCH)) {
      for (let i = 0; i < GPU_SLOTS; i++) {
        const dir = join(LOCKS, `gpu-${i}`);
        if (!tryTake(dir)) continue;
        // A timing run may have announced itself in the meantime: give way.
        if (lockHeld(BENCH)) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } break; }
        gpuSlot = dir;
        return;
      }
    }
    tell(`waiting for a free graphics slot (captures run ${GPU_SLOTS} at a time, and never during a timing run)`);
    await nap();
  }
}
process.on('exit', releaseGpu);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { releaseGpu(); process.exit(130); });

const THEMES = {
  default: { accent: '#7cf5d4', accent2: '#a5b4fc', palette: ['#7cf5d4', '#a5b4fc', '#6f7fc4', '#dff5ee', '#0a1613'] },
  dark: { accent: '#5d6b7a', accent2: '#75605a', palette: ['#5d6b7a', '#75605a', '#6b5a55', '#dde4ea', '#0c1116'] },
  vivid: { accent: '#ff2e88', accent2: '#19e3ff', palette: ['#ff2e88', '#19e3ff', '#0f93ab', '#ffe3ee', '#1d0a12'] },
  // Exactly what the app sends when the album cover has almost no colour (artPalette.ts SILVER):
  // bright and nearly grey. Glow and fog tinted with it read as haze, so every bundle must be looked at with it.
  silver: { accent: '#c5cbd6', accent2: '#a3afc4', palette: ['#c5cbd6', '#a3afc4', '#788191', '#e2e8f3', '#0c0f17'] },
};

class LabError extends Error { constructor(message, code) { super(message); this.code = code; } }
const bundleFault = (m) => new LabError(m, 1); // the visualizer is wrong
const toolFault = (m) => new LabError(m, 2); // the command or the machine is wrong

// ── arguments ───────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const switches = new Set(['publish', 'perf', 'no-perf', 'reduced-motion', 'fallback', 'help']);
  const values = new Set(['label', 'register', 'from', 'size', 'at', 'out', 'theme', 'settings', 'dpr', 'reset-at']);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (switches.has(key)) out[key] = true;
    else if (values.has(key)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw toolFault(`--${key} needs a value`);
      out[key] = v;
    } else throw toolFault(`unknown option --${key}. See scripts/viz-lab/LAB.md`);
  }
  return out;
}
const USAGE = `usage:
  shoot.mjs <id> --label <before|after|wip> [--register <agent id>] [--from <folder>]
  shoot.mjs <id> --size 1920x1080 --at 9.5 --out <file.png>
  shoot.mjs <id> --publish [--out <folder> for a dry run]
options: --theme default|dark|vivid|silver  --settings '{"key":1}'  --reduced-motion  --dpr 2
  --fallback   no WebGL: shows the bundle's Canvas 2D fallback
  --reset-at 6   (single still only) lose and restore the graphics context at that second, as a driver reset does
  --perf   timing run only, alone on the graphics card (never alongside a capture)`;

function loadBundle(id, from) {
  const dir = from ? resolve(from) : join(ROOT, 'bundles', id);
  const read = (f) => {
    const p = join(dir, f);
    if (!existsSync(p)) throw toolFault(`${p} does not exist`);
    return readFileSync(p, 'utf8');
  };
  const code = read('main.js');
  let manifest;
  try { manifest = JSON.parse(read('manifest.json')); } catch (e) {
    if (e instanceof LabError) throw e;
    throw bundleFault(`manifest.json is not valid JSON: ${e.message}`);
  }
  return { id, dir, code, manifest, bytes: Buffer.byteLength(code) };
}

// ── pages ───────────────────────────────────────────────────────────────────
// Cross-origin isolation gives the timing run a fine-grained clock.
const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
};
const HOST_PAGE = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style>
<script>window.__msgs=[];addEventListener('message',function(e){var d=e.data||{};if(d.type==='error'||d.type==='context-lost')__msgs.push(d)});</script>
<iframe id="f" src="/frame"></iframe>`;

async function startServer() {
  const doc = readFileSync(join(ROOT, 'app', 'src-tauri', 'sandbox.html'), 'utf8');
  const prelude = readFileSync(join(HERE, 'frame-prelude.js'), 'utf8');
  if (!doc.includes('<script>')) throw toolFault('app/src-tauri/sandbox.html has no runtime script');
  const frame = doc.replace('<script>', () => `<script>${prelude}</script>\n<script>`);
  const server = createServer((req, res) => {
    const body = req.url === '/frame' ? frame : req.url === '/' ? HOST_PAGE : req.url === '/blank' ? '<!doctype html><body>' : null;
    if (body === null) res.writeHead(404).end(); else res.writeHead(200, HEADERS).end(body);
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

const IGNORED_CONSOLE = /GPU stall due to ReadPixels|Automatic fallback to software WebGL|favicon/;

async function openStage(lab, size, dpr) {
  const page = await lab.context.newPage();
  await page.setViewportSize(size);
  page.on('pageerror', (e) => lab.pageErrors.add(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !IGNORED_CONSOLE.test(m.text())) lab.consoleErrors.add(m.text().slice(0, 600));
  });
  await page.goto(`${lab.url}/`);
  await page.waitForFunction(() => document.getElementById('f').contentWindow?.__lab?.init && document.getElementById('f').contentWindow.viz);
  await page.evaluate(async (o) => {
    const w = window.w = document.getElementById('f').contentWindow;
    // The frame must own these objects, as it does when they arrive by message.
    await w.__lab.init(w.JSON.parse(JSON.stringify(o)));
  }, { code: lab.bundle.code, manifest: lab.bundle.manifest, theme: lab.theme, settings: lab.settings, reducedMotion: lab.reducedMotion, fallback: lab.fallback, size, dpr });
  await collect(page, lab);
  return page;
}

async function collect(page, lab) {
  const got = await page.evaluate(() => ({ msgs: window.__msgs, errs: w.__lab.errors }));
  for (const m of got.msgs) {
    // With --reset-at the loss is ours; what matters is the state after the restore.
    if (m.type === 'context-lost' && lab.resetExpected) { lab.out.sawContextLost = true; continue; }
    lab.bundleErrors.add(m.type === 'context-lost' ? 'the WebGL context was lost' : m.message + (m.line ? ` (main.js line ${m.line})` : ''));
  }
  for (const e of got.errs) lab.bundleErrors.add(e);
}

/** Play the song at 60 fps up to `at` seconds, then let the picture reach the screen. */
async function playTo(page, at) {
  await page.evaluate(async (until) => {
    const paint = () => new Promise((r) => requestAnimationFrame(() => r()));
    let n = 0;
    while (w.__lab.time() < until - 1e-4) {
      w.__lab.step(1 / 60, true);
      if (++n % 12 === 0) { w.__lab.finish(); await paint(); }
    }
    w.__lab.finish(); await paint(); await paint();
  }, at);
}

async function measure(lab) {
  const page = await openStage(lab, { width: 1920, height: 1080 }, lab.dpr);
  const dom = lab.bundle.manifest.surface === 'dom';
  const r = await page.evaluate(async (dom) => {
    const L = w.__lab, now = () => performance.now();
    const paint = () => new Promise((ok) => requestAnimationFrame(() => ok()));
    const idle = [];
    // Warm up through the quiet part and the build at 30 fps.
    while (L.time() < 5) { L.step(1 / 30, false); L.finish(); if (dom) await paint(); }
    const times = [], script = [];
    for (let i = 0; i < 300; i++) {
      const t = now();
      L.step(1 / 60, false);
      // A page of elements has no canvas to wait for: time it to the next paint.
      if (dom) await paint(); else L.finish();
      times.push(now() - t); script.push(L.scriptMs);
      if (!dom && i % 10 === 9) await paint();
    }
    // The cost of the measuring itself: finish again with nothing new drawn.
    if (!dom) for (let i = 0; i < 30; i++) { const a = now(); L.finish(); idle.push(now() - a); }
    const at = (list, q) => { const s = [...list].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))] * 100) / 100; };
    return { median: at(times, 0.5), p95: at(times, 0.95), scriptMedian: at(script, 0.5), overhead: dom ? undefined : at(idle, 0.5), frames: times.length };
  }, dom);
  await collect(page, lab);
  await page.close();
  return r;
}

// ── pictures ────────────────────────────────────────────────────────────────
const asUrl = (png) => 'data:image/png;base64,' + png.toString('base64');

/** Is there a picture at all, and how different are two of them? */
async function inspect(lab, a, b) {
  return lab.desk.evaluate(async ([ua, ub]) => {
    const load = async (u) => {
      const img = new Image(); img.src = u; await img.decode();
      const c = document.createElement('canvas'); c.width = 320; c.height = Math.max(1, Math.round((320 * img.height) / img.width));
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, c.width, c.height);
      return x.getImageData(0, 0, c.width, c.height).data;
    };
    const p = await load(ua), q = ub ? await load(ub) : null;
    let min = 255, max = 0, sum = 0, lit = 0, diff = 0; const n = p.length / 4;
    for (let i = 0; i < p.length; i += 4) {
      const v = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
      min = Math.min(min, v); max = Math.max(max, v); sum += v; if (v > 24) lit++;
      if (q) diff += (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2])) / 3;
    }
    const r = (v) => Math.round(v * 10) / 10;
    return { contrast: r(max - min), meanBrightness: r(sum / n), litPercent: r((lit / n) * 100), changeFromSilence: q ? r(diff / n) : undefined };
  }, [asUrl(a), b ? asUrl(b) : null]);
}

/** Average difference (0 to 255) between two pictures in blocks of 20x20, so
 *  fine lines that were scaled down differently do not count. */
const coarseDifference = (lab, a, b) => lab.desk.evaluate(async (urls) => {
  const [p, q] = await Promise.all(urls.map(async (u) => {
    const img = new Image(); img.src = u; await img.decode();
    const c = document.createElement('canvas'); c.width = 320; c.height = 180;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 320, 180);
    const d = x.getImageData(0, 0, 320, 180).data, cells = new Float32Array(16 * 9);
    for (let i = 0; i < 320 * 180; i++) cells[((i / 320 / 20) | 0) * 16 + (((i % 320) / 20) | 0)] += (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 1200;
    return cells;
  }));
  return Math.round(p.reduce((sum, v, i) => sum + Math.abs(v - q[i]), 0) / p.length * 10) / 10;
}, [a, b]);

/** Photograph the page. Now and then Chrome hands back a picture with its left part
 *  repeated in strips although the canvas itself is right (seen on scenes that
 *  share no code), so compare with the canvas's own pixels and take it again. */
async function snap(lab, page) {
  for (let tries = 0; ; tries++) {
    const png = await page.screenshot();
    const own = await page.evaluate(() => {
      const all = [...w.document.querySelectorAll('canvas')].filter((c) => !c.hidden && c.isConnected && c.width > 0);
      if (all.length !== 1) return null; // elements or an overlay: nothing to compare with
      const c = document.createElement('canvas'); c.width = 320; c.height = Math.max(1, Math.round((320 * all[0].height) / all[0].width));
      const x = c.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); x.drawImage(all[0], 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    });
    if (!own) return png;
    const off = await coarseDifference(lab, asUrl(png), own);
    lab.out.photoVsCanvas = Math.max(lab.out.photoVsCanvas ?? 0, off);
    if (off < 4) return png;
    lab.out.retaken = (lab.out.retaken ?? 0) + 1;
    if (process.env.VIZ_LAB_KEEP_BAD) writeFileSync(join(process.env.VIZ_LAB_KEEP_BAD, `${lab.bundle.id}-${Date.now()}.png`), png);
    if (tries === 3) { lab.out.warning = `a screenshot still differs from the canvas by ${off} of 255 after four tries`; return png; }
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  }
}

async function contactSheet(lab, rows, title) {
  const cell = 480;
  const html = `<!doctype html><style>
    body{margin:0;background:#17181c;color:#d8dae0;font:15px system-ui;padding:14px;width:${cell * 4 + 36}px}
    h1{font-size:18px;margin:0 0 10px;font-weight:600}.r{display:flex;gap:12px;margin-bottom:12px}
    .c{width:${cell}px}.c div{padding:0 0 4px;color:#9da2ae}.c img{display:block;outline:1px solid #34363f}
    </style><h1></h1>${rows.map((r) => `<div class="r">${r.shots.map((s) => `<div class="c"><div>${r.name} ${r.width}x${r.height}, ${s.name} (${s.at} s)</div><img src="${asUrl(s.png)}" ${r.width > r.height ? `width="${cell}"` : 'height="480"'}></div>`).join('')}</div>`).join('')}`;
  const page = await lab.context.newPage();
  await page.setViewportSize({ width: cell * 4 + 64, height: 800 });
  await page.setContent(html);
  await page.evaluate(async (t) => {
    document.querySelector('h1').textContent = t;
    await Promise.all([...document.images].map((i) => i.decode()));
  }, title);
  const png = await page.screenshot({ fullPage: true });
  await page.close();
  return png;
}

/** Scale a picture down to the size and format a gallery file needs. */
async function encode(lab, png, width, height, format, levels, quality = 0.8) {
  const url = await lab.desk.evaluate(async ([u, w, h, format, levels, quality]) => {
    const img = new Image(); img.src = u; await img.decode();
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.fillStyle = '#000'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    if (levels) {
      const d = x.getImageData(0, 0, w, h), s = 255 / (levels - 1);
      for (let i = 0; i < d.data.length; i++) if (i % 4 !== 3) d.data[i] = Math.round(Math.round(d.data[i] / s) * s);
      x.putImageData(d, 0, 0);
    }
    return format === 'webp' ? c.toDataURL('image/webp', quality) : c.toDataURL('image/png');
  }, [asUrl(png), width, height, format, levels, quality]);
  if (!url.startsWith(`data:image/${format};base64,`)) throw toolFault(`Chrome could not write ${format}`);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

function assertHealthy(lab) {
  const errors = [...lab.bundleErrors, ...lab.pageErrors];
  if (errors.length) throw bundleFault(`the bundle threw: ${errors.slice(0, 4).join(' | ')}`);
}
function assertPicture(stats, where) {
  if (stats.contrast < 10) throw bundleFault(`the picture is blank at ${where} (brightest and darkest parts differ by only ${stats.contrast} of 255)`);
}

// ── the three jobs ──────────────────────────────────────────────────────────
async function still(lab, args) {
  const m = /^(\d+)x(\d+)$/.exec(args.size ?? '1920x1080');
  if (!m) throw toolFault('--size must look like 1920x1080');
  const size = { width: Number(m[1]), height: Number(m[2]) };
  const at = Number(args.at ?? HERO_AT);
  if (!(at > 0 && at <= SONG_END)) throw toolFault(`--at must be between 0 and ${SONG_END} seconds`);
  if (!args.out) throw toolFault('a single still needs --out <file.png>');
  const page = await openStage(lab, size, lab.dpr);
  if (args['reset-at'] !== undefined) {
    lab.resetExpected = true;
    const resetAt = Number(args['reset-at']);
    if (!(resetAt > 0 && resetAt < at - 0.5)) throw toolFault('--reset-at must be after 0 and at least half a second before --at');
    await playTo(page, resetAt);
    const lost = await page.evaluate(() => w.__lab.loseGraphics());
    await page.waitForTimeout(300); // the lost event arrives on its own task
    await page.evaluate(() => { for (let i = 0; i < 6; i++) w.__lab.step(1 / 60, true); }); // frames while the context is gone
    const restored = await page.evaluate(() => w.__lab.restoreGraphics());
    await page.waitForTimeout(500);
    lab.out.reset = { at: resetAt, contextsLost: lost, restoreCalls: restored };
  }
  await playTo(page, at);
  const png = await snap(lab, page);
  const file = resolve(args.out);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, png);
  lab.out.still = file; lab.out.at = at;
  lab.out.picture = await inspect(lab, png);
  lab.out.graphics = await page.evaluate(() => w.__lab.report());
  await collect(page, lab);
  assertHealthy(lab);
  if (at >= 1.5) assertPicture(lab.out.picture, `${at} s`);
}

async function shootAll(lab, args) {
  const label = args.label ?? 'wip';
  if (!['before', 'after', 'wip'].includes(label)) throw toolFault('--label must be before, after or wip');
  const rows = await Promise.all(SHAPES.map(async ([name, width, height]) => {
    const page = await openStage(lab, { width, height }, lab.dpr);
    const shots = [];
    for (const [moment, at] of MOMENTS) {
      await playTo(page, at);
      shots.push({ name: moment, at, png: await snap(lab, page) });
    }
    if (name === '16:9') lab.out.graphics = await page.evaluate(() => w.__lab.report());
    await collect(page, lab);
    await page.close();
    return { name, width, height, shots };
  }));
  const hero = rows[1].shots[3].png;
  mkdirSync(SHOTS, { recursive: true });
  const stem = join(SHOTS, `${lab.bundle.id}-${label}-${Date.now()}`);
  lab.out.hero = `${stem}.png`; lab.out.sheet = `${stem}-sheet.png`;
  writeFileSync(lab.out.hero, hero);
  writeFileSync(lab.out.sheet, await contactSheet(lab, rows, `${lab.bundle.id}, ${label}, ${lab.themeName} theme`));
  lab.out.picture = await inspect(lab, hero, rows[1].shots[0].png);
  assertHealthy(lab);
  for (const r of rows) assertPicture(await inspect(lab, r.shots[3].png), `${r.name}, loud`);
  assertHealthy(lab);
  if (args.register) {
    const r = spawnSync(process.execPath, [join(SWARM, 'viz.mjs'), 'shot', args.register, lab.bundle.id, label, lab.out.hero], { encoding: 'utf8' });
    if (r.status !== 0) throw toolFault(`the dashboard refused the picture: ${(r.stderr || r.stdout || '').trim()}`);
    lab.out.registered = basename(lab.out.hero);
  }
}

async function publish(lab, args) {
  if (args.from) throw toolFault('--publish always uses the bundle in bundles/; drop --from');
  // Drawn at double size and halved, so thin lines stay smooth in a small picture.
  const [wide, poster] = await Promise.all([[1152, 388], [960, 540]].map(async ([width, height]) => {
    const page = await openStage(lab, { width, height }, 1);
    await playTo(page, HERO_AT);
    const png = await snap(lab, page);
    lab.out.graphics ??= await page.evaluate(() => w.__lab.report());
    await collect(page, lab);
    return png;
  }));
  assertHealthy(lab);
  assertPicture(await inspect(lab, wide), 'preview size');
  assertPicture(await inspect(lab, poster), 'poster size');
  let preview;
  for (const levels of [0, 64, 40, 24, 16]) {
    preview = await encode(lab, wide, 576, 194, 'png', levels);
    if (preview.length <= PREVIEW_CAP) break;
  }
  if (preview.length > PREVIEW_CAP) throw toolFault(`preview.png is ${preview.length} bytes, over the ${PREVIEW_CAP} limit`);
  let webp;
  for (const quality of [0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.22, 0.15]) { // busy pictures need the low end to reach the goal
    webp = await encode(lab, poster, 480, 270, 'webp', 0, quality);
    if (webp.length <= POSTER_GOAL) break;
  }
  // --out <folder> is a dry run: same files, somewhere else.
  lab.out.preview = join(args.out ? resolve(args.out) : lab.bundle.dir, 'preview.png');
  lab.out.poster = join(args.out ? resolve(args.out) : POSTERS, `${lab.bundle.id}.webp`);
  mkdirSync(dirname(lab.out.preview), { recursive: true }); mkdirSync(dirname(lab.out.poster), { recursive: true });
  writeFileSync(lab.out.preview, preview); writeFileSync(lab.out.poster, webp);
  lab.out.previewBytes = preview.length; lab.out.posterBytes = webp.length;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const id = args._[0];
  if (args.help || !id) { console.log(USAGE); process.exitCode = args.help ? 0 : 2; return; }
  if (args._.length > 1 || !/^[a-z0-9-]{1,64}$/.test(id)) throw toolFault(`bad visualizer id: ${args._.join(' ')}\n${USAGE}`);
  const themeName = args.theme ?? 'default';
  if (!THEMES[themeName]) throw toolFault(`--theme must be one of ${Object.keys(THEMES).join(', ')}`);
  let settings = {};
  if (args.settings) try { settings = JSON.parse(args.settings); } catch { throw toolFault('--settings must be JSON'); }
  const bundle = loadBundle(id, args.from);
  const dpr = Number(args.dpr ?? 1);
  if (!(dpr >= 0.5 && dpr <= 4)) throw toolFault('--dpr must be between 0.5 and 4');
  const lab = {
    bundle, settings, themeName, theme: THEMES[themeName], dpr: bundle.manifest.hidpi === true ? dpr : 1,
    reducedMotion: args['reduced-motion'] === true, fallback: args.fallback === true,
    bundleErrors: new Set(), pageErrors: new Set(), consoleErrors: new Set(),
    out: { ok: false, id, fallbackForced: args.fallback === true || undefined, surface: bundle.manifest.surface ?? 'canvas', codeKb: Math.round(bundle.bytes / 102.4) / 10 },
  };
  let browser, server, watchdog;
  let failure = null;
  try {
    const { chromium } = createRequire(PW)('playwright');
    if (args.perf && (args.publish || args.size || args.at || args.out || args.label || args.register)) throw toolFault('--perf is a run of its own: do the look captures first, then one --perf run with no other option');
    // The owner can put every capture and timing run on hold (for example while
    // gaming). Nothing here decides for itself that the PC is free: only removing
    // the HOLD file lifts it.
    if (existsSync(join(LOCKS, 'HOLD'))) {
      throw toolFault('ON HOLD: captures and timing runs are paused while the owner is using the PC. Do not retry and do not wait. Carry on with work that needs no drawing, and report this check as not done.');
    }
    await acquireGpu(args.perf === true);
    const s = await startServer(); server = s.server; lab.url = s.url;
    browser = await chromium.launch({
      channel: 'chrome', headless: true,
      args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--disable-frame-rate-limit', '--disable-gpu-vsync', '--force-color-profile=srgb', '--hide-scrollbars'],
    });
    const work = (async () => {
      lab.context = await browser.newContext({ deviceScaleFactor: lab.dpr });
      lab.desk = await lab.context.newPage();
      await lab.desk.goto(`${lab.url}/blank`);
      lab.out.gpu = await lab.desk.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        const i = gl?.getExtension('WEBGL_debug_renderer_info');
        return gl ? gl.getParameter(i ? i.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : 'no WebGL2';
      });
      lab.out.hardwareGpu = !/swiftshader|software|basic render|no WebGL2/i.test(lab.out.gpu);
      if (bundle.bytes > CODE_CAP) throw bundleFault(`main.js is ${bundle.bytes} bytes, over the ${CODE_CAP} limit`);
      if (args.perf) lab.out.frameMs = await measure(lab);
      else if (args.publish) await publish(lab, args);
      else if (args.size || args.at || args.out) await still(lab, args);
      else await shootAll(lab, args);
    })();
    const limit = new Promise((_, no) => {
      watchdog = setTimeout(() => no(bundleFault(`gave up after ${WATCHDOG_MS / 1000} s: the bundle hangs or is far too slow`)), WATCHDOG_MS);
    });
    work.catch(() => {}); // a late failure after the watchdog must not crash us
    await Promise.race([work, limit]);
    lab.out.ok = true;
  } catch (e) { failure = e; } finally {
    clearTimeout(watchdog);
    // A page stuck in an endless loop can keep a polite close waiting.
    if (browser) await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
    server?.closeAllConnections(); server?.close();
    releaseGpu();
  }
  if (lab.out.graphics) {
    const g = lab.out.graphics;
    lab.out.realWebGL2 = g.webgl2; lab.out.contexts = g.kinds; lab.out.glErrors = g.glErrors;
    if (!g.preserveDrawingBuffer) lab.out.warning = 'take the WebGL context with preserveDrawingBuffer: true, or other captures of this bundle can be black';
    delete lab.out.graphics;
  }
  lab.out.bundleErrors = [...lab.bundleErrors]; lab.out.pageErrors = [...lab.pageErrors]; lab.out.consoleErrors = [...lab.consoleErrors].slice(0, 10);
  if (failure) lab.out.error = failure.message;
  console.log(JSON.stringify(lab.out, null, 2).replaceAll('\\\\', '/'));
  if (failure) { console.error(`\nFAILED: ${failure instanceof LabError ? failure.message : failure.stack}`); process.exit(failure.code === 1 ? 1 : 2); }
  process.exit(0);
}

main().catch((e) => { console.error(`FAILED: ${e.message}`); process.exit(e.code === 1 ? 1 : 2); });
