// The faint-text tokens in styles.css have to stay readable on every surface
// the app can put them on: WCAG AA, 4.5:1 for small text. The token values are
// read from the stylesheet itself, so editing them there is what this checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SURFACE_THEMES } from './appTheme';
import { DEFAULT_GLASS_STRENGTH, computeSurfaces, glassTintAlpha } from './theme';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const css = readFileSync(`${SRC}styles.css`, 'utf8');

type Rgba = [number, number, number, number];

function parse(color: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)).concat(1) as Rgba;
  const rgb = /^rgba?\(([^)]+)\)$/.exec(color.trim());
  assert.ok(rgb, `unreadable color ${color}`);
  const [r, g, b, a = 1] = rgb[1]!.split(',').map(Number);
  return [r!, g!, b!, a];
}
const over = (top: Rgba, under: Rgba): Rgba =>
  [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as Rgba;
const luminance = (c: Rgba) => {
  const [r, g, b] = c.slice(0, 3).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (text: Rgba, bg: Rgba) => {
  const [a, b] = [luminance(over(text, bg)), luminance(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
/** A surface is a flat color or a gradient; every stop has to pass. */
const stops = (surface: string) =>
  (surface.includes('gradient') ? surface.match(/rgba?\([^)]+\)|#[0-9a-f]{6}/gi)! : [surface]).map(parse);

function token(name: string, block: string): Rgba {
  const body = css.split(block)[1]?.split('}')[0] ?? '';
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
  assert.ok(value, `${name} is not set in ${block}`);
  return parse(value);
}

// The Hub theme stamps nothing, so its surfaces are the per-site fallbacks.
const HUB = {
  canvas: '#06070a', tile: 'rgba(22,24,30,0.78)', overlay: 'rgba(20,22,28,0.98)', chrome: 'rgba(8,9,12,0.85)',
};
/** The strongest inset panel text commonly sits on inside a tile. */
const INSET: Rgba = [255, 255, 255, 0.06];

test('muted text is at least 4.5:1 on every surface of every theme', () => {
  const muted = token('--text-muted', ':root {');
  for (const [id, { tokens }] of Object.entries(SURFACE_THEMES)) {
    const s = tokens ?? HUB;
    const canvas = parse(s.canvas);
    for (const key of ['canvas', 'tile', 'overlay', 'chrome'] as const) {
      for (const stop of stops(s[key])) {
        const bg = over(stop, canvas);
        for (const [where, surface] of [['plain', bg], ['inset', over(INSET, bg)]] as const) {
          const ratio = contrast(muted, surface);
          assert.ok(ratio >= 4.5, `${id} ${key} ${where}: ${ratio.toFixed(2)}:1`);
        }
      }
    }
  }
});

test('muted text survives default glass over a white desktop', () => {
  const muted = token('--text-muted', "html[data-glass='1'] {");
  const s = computeSurfaces(true, DEFAULT_GLASS_STRENGTH)!;
  const acrylic = over([10, 11, 14, glassTintAlpha(DEFAULT_GLASS_STRENGTH)], [255, 255, 255, 1]);
  const bg = over(parse(s.tile), over(parse(s.canvas), acrylic));
  const ratio = contrast(muted, bg);
  assert.ok(ratio >= 4.5, `${ratio.toFixed(2)}:1`);
});

test('no text color is a white fainter than the muted token', () => {
  /** Faint on purpose: the todo tile's written-at fineprint. */
  const ALLOWED = ["fontSize: 8, color: 'rgba(255,255,255,0.22)', flexShrink: 0, lineHeight: 1,"];
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
  const bad: string[] = [];
  for (const f of files) {
    readFileSync(SRC + f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (ALLOWED.includes(line.trim()) || line.includes('aria-hidden')) return;
      const m = /(?<![\w-])color: [^,]*?'rgba\(255, ?255, ?255, ?(0?\.\d+)\)'/.exec(line);
      if (m && Number(m[1]) < 0.55) bad.push(`${f}:${i + 1} ${m[1]}`);
    });
  }
  assert.deepEqual(bad, []);
});
