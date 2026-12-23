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
    return [...src.matchAll(/<HFTile\b/g)].some((m) => padsBody(src.slice(m.index)));
  });
  assert.deepEqual(bad, []);
});

/** Whether the first element inside the HFTile that `src` starts with has a
 *  fixed padding of its own. */
function padsBody(src: string): boolean {
  let depth = 0;
  let end = 0;
  for (; end < src.length; end++) {
    if (src[end] === '{') depth++;
    else if (src[end] === '}') depth--;
    else if (src[end] === '>' && depth === 0) break;
  }
  const body = /^>\s*(?:(?:\{\/\*[\s\S]*?\*\/\}|<style>[\s\S]*?<\/style>)\s*)*<\w+[^<>]*?style=\{\{([\s\S]*?)\}\}/.exec(src.slice(end));
  return !!body && /\bpadding(Top|Right|Bottom|Left)?: '?[1-9]/.test(body[1]!);
}

test('the check above sees a padded body however it is written', () => {
  const tile = (style: string) => `<HFTile title={f(() => 1)} headRight={<b>x</b>}\n>\n  {/* note */}\n  <div ref={r} style={{${style}}}>`;
  assert.ok(padsBody(tile(" position: 'absolute', inset: 0, padding: 10 ")));
  assert.ok(padsBody(tile("\n  width: '100%', height: '100%',\n  padding: '8px 12px',\n")));
  assert.ok(!padsBody(tile(" position: 'absolute', inset: 0, padding: 0 ")));
  assert.ok(!padsBody(tile(" padding: 'var(--tile-pad)' ")));
});
