import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A second monitor is read from further away than a main one, so interface
// text stops at 11 px. Sizes in use: 11 labels, 12 captions, 13 body, then
// 16, 20, 28, 40, 56.
test('no interface text is set smaller than 11 px', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const small: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.tsx')) continue;
    readFileSync(`${src}/${file}`, 'utf8').split('\n').forEach((line, i) => {
      // The value only: a literal, or either side of a condition.
      for (const [, value] of line.matchAll(/fontSize: ([^,}]+)/g)) {
        const sizes = value!.includes('?') ? value!.split('?')[1]!.split(':') : [value!];
        if (sizes.some((s) => /^\s*\d+(\.\d+)?\s*$/.test(s) && Number(s) < 11)) small.push(`${file}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(small, []);
});
