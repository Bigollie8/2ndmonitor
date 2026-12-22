import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Small on purpose. */
const ALLOWED = [
  // Legal small print that would otherwise cover a corner of a small map.
  { file: 'components/map/MapView.tsx', size: 9 },
  // Drawn inside a picture of a layout, which is scaled to fit its card.
  { file: 'state/layoutWireframe.ts', size: 9 },
];

/** Font sizes in px set by one line of source: inline styles, CSS text, SVG
 *  attributes and canvas fonts. Computed sizes are not seen. */
export function fontSizes(line: string): number[] {
  const out: number[] = [];
  // The value only: a literal, or either side of a condition.
  for (const [, value] of line.matchAll(/fontSize: ([^,}]+)/g)) {
    for (const part of value!.includes('?') ? value!.split('?')[1]!.split(':') : [value!]) {
      const size = /^\s*['"`]?(\d+(?:\.\d+)?)(?:px)?['"`]?\s*$/.exec(part);
      if (size) out.push(Number(size[1]));
    }
  }
  for (const [, size] of line.matchAll(/font-size(?::\s*|=")(\d+(?:\.\d+)?)(?:px|")/g)) out.push(Number(size));
  // The font shorthand, in CSS (`font: 700 11px`) or on a canvas (`ctx.font = '11px'`).
  for (const [, size] of line.matchAll(/\bfont(?::|\s*=)\s*['"`]?(?:[\w-]+ )*?(\d+(?:\.\d+)?)px/g)) out.push(Number(size));
  return out;
}

test('every way of writing a font size is read', () => {
  assert.deepEqual(fontSizes("style={{ fontSize: 9, color: 'red' }}"), [9]);
  assert.deepEqual(fontSizes('fontSize: small ? 9 : 12,'), [9, 12]);
  assert.deepEqual(fontSizes("fontSize: '9px', lineHeight: 1.4"), [9]);
  assert.deepEqual(fontSizes('.a span { font-size: 8px; }'), [8]);
  assert.deepEqual(fontSizes('<text font-size="9" fill="red">'), [9]);
  assert.deepEqual(fontSizes('.a { font: 700 10px mono; }'), [10]);
  assert.deepEqual(fontSizes("ctx.font = '9px mono';"), [9]);
  assert.deepEqual(fontSizes("ctx.font = 'italic 700 9.5px mono';"), [9.5]);
  assert.deepEqual(fontSizes("fontSize: 'inherit', width: '9px'"), []);
});

// A second monitor is read from further away than a main one, so interface
// text stops at 11 px. Sizes in use: 11 labels, 12 captions, 13 body, then
// 16, 20, 28, 40, 56.
test('no interface text is set smaller than 11 px', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const small: string[] = [];
  for (const path of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    const file = path.replaceAll('\\', '/');
    if (!/\.(tsx?|css)$/.test(file) || file.endsWith('.test.ts')) continue;
    readFileSync(`${src}/${file}`, 'utf8').split('\n').forEach((line, i) => {
      for (const size of fontSizes(line)) {
        if (size < 11 && !ALLOWED.some((a) => a.file === file && a.size === size)) small.push(`${file}:${i + 1} ${size}px`);
      }
    });
  }
  assert.deepEqual(small, []);
});
