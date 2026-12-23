#!/usr/bin/env node
// Compares two PNG stills of the same visualizer moment and says how far apart
// they are. The capture lab is deterministic (simulated clock, seeded random
// numbers), so a change that claims to leave the picture alone should produce
// a still that matches the old one almost exactly.
//
//   node scripts/perf-baseline/diff-stills.mjs before.png after.png
//        [--max-mean 0.5] [--max-changed 0.5] [--tolerance 6]
//
// Prints JSON. Exits 0 when the pictures match within the limits, 1 when they
// do not, 2 when a file cannot be read. No dependencies: the PNG reader below
// handles what Chrome's screenshots are (8-bit RGB or RGBA, not interlaced).
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Decode an 8-bit truecolour PNG to { width, height, channels, data }. */
export function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  let pos = 8, width = 0, height = 0, channels = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      const depth = body[8], colour = body[9], interlace = body[12];
      if (depth !== 8) throw new Error(`bit depth ${depth} is not supported (need 8)`);
      if (interlace !== 0) throw new Error('interlaced PNGs are not supported');
      channels = colour === 2 ? 3 : colour === 6 ? 4 : 0;
      if (!channels) throw new Error(`colour type ${colour} is not supported (need RGB or RGBA)`);
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height) throw new Error('PNG has no header');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data is shorter than its header says');
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[dst + x - channels] : 0;            // left
      const b = y > 0 ? data[dst + x - stride] : 0;                      // above
      const c = x >= channels && y > 0 ? data[dst + x - stride - channels] : 0; // above left
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`);
      data[dst + x] = v & 255;
    }
  }
  return { width, height, channels, data };
}

/** How different two decoded pictures are. `tolerance` is the per-channel
 *  difference (0 to 255) above which a pixel counts as changed. */
export function compare(a, b, tolerance = 6) {
  if (a.width !== b.width || a.height !== b.height) {
    return { sameSize: false, sizeA: `${a.width}x${a.height}`, sizeB: `${b.width}x${b.height}` };
  }
  const n = a.width * a.height;
  let sum = 0, max = 0, changed = 0;
  let minX = a.width, minY = a.height, maxX = -1, maxY = -1;
  for (let i = 0; i < n; i++) {
    const pa = i * a.channels, pb = i * b.channels;
    const d = Math.max(Math.abs(a.data[pa] - b.data[pb]), Math.abs(a.data[pa + 1] - b.data[pb + 1]), Math.abs(a.data[pa + 2] - b.data[pb + 2]));
    sum += d;
    if (d > max) max = d;
    if (d > tolerance) {
      changed++;
      const x = i % a.width, y = (i / a.width) | 0;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  const round = (v) => Math.round(v * 1000) / 1000;
  return {
    sameSize: true, width: a.width, height: a.height,
    meanDifference: round(sum / n),              // 0 to 255, averaged over the picture
    maxDifference: max,                          // the worst single pixel
    changedPercent: round((changed / n) * 100),  // pixels that differ by more than `tolerance`
    changedBox: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
  };
}

function main(argv) {
  const files = [], opt = { 'max-mean': 0.5, 'max-changed': 0.5, tolerance: 6 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { files.push(a); continue; }
    const key = a.slice(2);
    if (!(key in opt)) { console.error(`unknown option ${a}`); return 2; }
    opt[key] = Number(argv[++i]);
    if (!Number.isFinite(opt[key])) { console.error(`${a} needs a number`); return 2; }
  }
  if (files.length !== 2) {
    console.error('usage: diff-stills.mjs before.png after.png [--max-mean 0.5] [--max-changed 0.5] [--tolerance 6]');
    return 2;
  }
  let a, b;
  try { a = decodePng(readFileSync(files[0])); b = decodePng(readFileSync(files[1])); } catch (e) {
    console.error(`cannot read the pictures: ${e.message}`);
    return 2;
  }
  const r = compare(a, b, opt.tolerance);
  const match = r.sameSize && r.meanDifference <= opt['max-mean'] && r.changedPercent <= opt['max-changed'];
  console.log(JSON.stringify({ before: files[0], after: files[1], match, limits: opt, ...r }, null, 2));
  return match ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
