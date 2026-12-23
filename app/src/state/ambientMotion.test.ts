import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMBIENT_FPS, ambientSteps } from './ambientMotion';

test('ambientSteps gives about twenty changes a second, never fewer than two steps', () => {
  assert.equal(AMBIENT_FPS, 20);
  assert.equal(ambientSteps(0.6), 'steps(12, jump-none)');
  assert.equal(ambientSteps(1.8), 'steps(36, jump-none)');
  assert.equal(ambientSteps(0.01), 'steps(2, jump-none)');
  assert.equal(ambientSteps(1, 10), 'steps(10, jump-none)');
});

/** Every source file of the app, tests aside. */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

test('no animation in the app repeats for ever without moving in steps', () => {
  // One smoothly eased endless animation, however small, redraws the whole
  // dashboard on every display refresh: see ambientMotion.ts for the numbers.
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const offenders: string[] = [];
  let endless = 0;
  for (const file of sources(root)) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
      const repeats = /\binfinite\b/.test(code) && /animation/i.test(code) || /iterations\s*:\s*Infinity/.test(code) || /animation-iteration-count\s*:\s*infinite/.test(code);
      if (!repeats) return;
      endless++;
      if (!/steps\(|ambientSteps\(|AMBIENT_/.test(code)) offenders.push(`${path.relative(root, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.ok(endless >= 5, `only ${endless} endless animations found: has the search stopped seeing them?`);
  assert.deepEqual(offenders, [], 'these repeat for ever with a smooth timing function');
});
