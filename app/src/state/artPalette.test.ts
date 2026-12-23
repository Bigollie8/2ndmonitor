import test from 'node:test';
import assert from 'node:assert/strict';
import { hexToOklch, paletteFromAccents, paletteFromPixels, trackColors } from './artPalette';

/** RGBA pixels: each entry is a colour and how many pixels of it. */
function pixels(...parts: [string, number][]): Uint8ClampedArray {
  const out: number[] = [];
  for (const [hex, n] of parts) {
    const v = parseInt(hex.slice(1), 16);
    for (let i = 0; i < n; i++) out.push(v >> 16, (v >> 8) & 255, v & 255, 255);
  }
  return new Uint8ClampedArray(out);
}
const hue = (hex: string) => hexToOklch(hex)![2];
const hueGap = (a: string, b: string) => {
  const d = Math.abs(hue(a) - hue(b)) % 360;
  return Math.min(d, 360 - d);
};
/** WCAG contrast against black. */
function onBlack(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  const lin = [v >> 16, (v >> 8) & 255, v & 255].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]! + 0.05) / 0.05;
}

test('the accent is the cover\'s main colour and accent2 its second one', () => {
  const p = paletteFromPixels(pixels(['#c81e1e', 1200], ['#1e50c8', 700], ['#0a0a0a', 400]))!;
  assert.ok(hueGap(p.accent, '#c81e1e') < 12, p.accent);
  assert.ok(hueGap(p.accent2, '#1e50c8') < 12, p.accent2);
});

test('a small vivid logo beats a large black, white or grey background', () => {
  const p = paletteFromPixels(pixels(['#000000', 900], ['#ffffff', 700], ['#808080', 500], ['#18a058', 200]))!;
  assert.ok(hueGap(p.accent, '#18a058') < 12, p.accent);
});

test('a one-colour cover still gets two different accents', () => {
  const p = paletteFromPixels(pixels(['#1e50c8', 2304]))!;
  assert.ok(hueGap(p.accent, p.accent2) >= 30, `${p.accent} ${p.accent2}`);
});

test('a greyscale cover gives silver, not a colour the cover does not have', () => {
  const p = paletteFromPixels(pixels(['#101010', 1000], ['#8a8a8a', 800], ['#f0f0f0', 504]))!;
  assert.ok(hexToOklch(p.accent)![1] < 0.03, p.accent);
  assert.notEqual(p.accent, p.accent2);
});

test('nothing visible gives no palette', () => {
  assert.equal(paletteFromPixels(new Uint8ClampedArray(48 * 48 * 4)), null);
});

test('every accent is a #rrggbb string that reads on dark tiles and under black text', () => {
  for (const src of ['#000080', '#3b0000', '#ffff00', '#00ff00', '#ff00ff', '#402008', '#fff0f0', '#0000ff']) {
    const p = paletteFromPixels(pixels([src, 2304]))!;
    for (const c of [p.accent, p.accent2, ...p.palette]) assert.match(c, /^#[0-9a-f]{6}$/);
    for (const c of [p.accent, p.accent2]) assert.ok(onBlack(c) >= 6, `${src} -> ${c} ${onBlack(c)}`);
    assert.equal(p.palette.length, 5);
    assert.ok(onBlack(p.palette[4]!) < 1.4, 'the last entry is a background');
  }
});

test('a fixed theme gets the same five-colour shape', () => {
  const p = paletteFromAccents('#7cf5d4', '#a78bfa');
  assert.deepEqual(p.slice(0, 2), ['#7cf5d4', '#a78bfa']);
  assert.equal(p.length, 5);
});

test('trackColors: the old colours stay until the new cover has been read', () => {
  const red = paletteFromPixels(pixels(['#c81e1e', 2304]))!;
  const hash = { accent: '#7cf5d4', accent2: '#a78bfa' };
  assert.equal(trackColors(red, false, hash, hash), red);
  assert.equal(trackColors(null, true, red, hash), red, 'cover on its way');
  assert.equal(trackColors(null, false, red, hash), hash, 'a song without a cover');
});
