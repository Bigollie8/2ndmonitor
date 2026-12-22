import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { decodePng, compare } from './diff-stills.mjs';

/** A minimal PNG writer for the tests: every row uses the given filter type. */
function encodePng(width, height, channels, pixels, filter = 0) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const v = pixels[y * stride + x];
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let out = v;
      if (filter === 1) out = v - a;
      else if (filter === 2) out = v - b;
      else if (filter === 3) out = v - ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        out = v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      raw[y * (stride + 1) + 1 + x] = out & 255;
    }
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function gradient(width, height, channels) {
  const px = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * channels;
    px[i] = (x * 37 + y * 11) & 255; px[i + 1] = (x * 5 + y * 71) & 255; px[i + 2] = (x * y) & 255;
    if (channels === 4) px[i + 3] = 255;
  }
  return px;
}

test('decodePng reads back every filter type, RGB and RGBA', () => {
  for (const channels of [3, 4]) {
    const px = gradient(13, 7, channels);
    for (const filter of [0, 1, 2, 3, 4]) {
      const got = decodePng(encodePng(13, 7, channels, px, filter));
      assert.equal(got.width, 13); assert.equal(got.height, 7); assert.equal(got.channels, channels);
      assert.deepEqual([...got.data], [...px], `filter ${filter}, ${channels} channels`);
    }
  }
});

test('decodePng refuses what it cannot read', () => {
  assert.throws(() => decodePng(Buffer.from('not a picture')), /not a PNG/);
});

test('identical pictures compare as identical, across RGB and RGBA', () => {
  const a = decodePng(encodePng(16, 9, 3, gradient(16, 9, 3)));
  const b = decodePng(encodePng(16, 9, 4, gradient(16, 9, 4), 4));
  const r = compare(a, b);
  assert.equal(r.sameSize, true);
  assert.equal(r.meanDifference, 0); assert.equal(r.maxDifference, 0);
  assert.equal(r.changedPercent, 0); assert.equal(r.changedBox, null);
});

test('a changed patch is measured and located', () => {
  const base = gradient(20, 10, 3), other = Buffer.from(base);
  for (let y = 2; y < 5; y++) for (let x = 6; x < 10; x++) {
    const i = (y * 20 + x) * 3;
    other[i] = (base[i] + 100) & 255;
  }
  const r = compare(decodePng(encodePng(20, 10, 3, base)), decodePng(encodePng(20, 10, 3, other)));
  assert.equal(r.changedPercent, 6); // 12 of 200 pixels
  assert.deepEqual(r.changedBox, { x: 6, y: 2, width: 4, height: 3 });
  assert.ok(r.maxDifference >= 100);
});

test('differences inside the tolerance do not count as changed', () => {
  const base = gradient(8, 8, 3), other = Buffer.from(base);
  for (let i = 0; i < other.length; i++) other[i] = Math.min(255, base[i] + 2);
  const r = compare(decodePng(encodePng(8, 8, 3, base)), decodePng(encodePng(8, 8, 3, other)), 6);
  assert.equal(r.changedPercent, 0);
  assert.ok(r.meanDifference > 0 && r.meanDifference <= 2);
});

test('a size mismatch is reported, not compared', () => {
  const r = compare(decodePng(encodePng(4, 4, 3, gradient(4, 4, 3))), decodePng(encodePng(5, 4, 3, gradient(5, 4, 3))));
  assert.equal(r.sameSize, false);
});
