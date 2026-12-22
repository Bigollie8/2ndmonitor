import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getDensity } from './data';

test('each density step grows every measure, and compact keeps the sizes tiles are written at', () => {
  const steps = [getDensity('compact'), getDensity('regular'), getDensity('spacious')];
  assert.deepEqual(steps[0], { pad: 10, headerPad: 8, fontTitle: 10, zoom: 1 });
  for (const key of ['pad', 'headerPad', 'fontTitle', 'zoom'] as const) {
    assert.ok(steps[0]![key] < steps[1]![key] && steps[1]![key] < steps[2]![key], key);
  }
});

// HFTile owns the margin around a tile's body. A tile that adds its own on top
// lines up with nothing else on the dashboard, and ignores the density setting.
test('no tile pads its own outer body with a fixed size', () => {
  const dir = fileURLToPath(new URL('./components/', import.meta.url));
  const bad = readdirSync(dir).filter((f) => f.endsWith('.tsx')).filter((f) => {
    const src = readFileSync(dir + f, 'utf8');
    return [...src.matchAll(/<HFTile[\s\S]*?\n\s*>?\s*\n?\s*<div style=\{\{([\s\S]*?)\}\}/g)]
      .some((m) => /position: 'absolute', inset: 0,[^\n]*\bpadding: (\d|'\d)/.test(m[1]!));
  });
  assert.deepEqual(bad, []);
});
