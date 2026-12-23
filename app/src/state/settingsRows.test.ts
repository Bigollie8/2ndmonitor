import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SETTINGS_ROWS } from './settingsRows';

test('the palette knows every settings row, by its current name and category', () => {
  const source = readFileSync(new URL('../components/settings.tsx', import.meta.url), 'utf8');
  const real: string[] = [];
  let pane = '';
  for (const m of source.matchAll(/\bid: '([a-z-]+)',\s+(?:icon: '[^']*', title: '|label: '((?:[^'\\]|\\.)+)')/g)) {
    if (m[2] === undefined) pane = m[1]!;
    else real.push(`['${m[1]}', '${pane}', '${m[2]}'],`);
  }
  assert.ok(real.length > 40, `parsed ${real.length} rows`);
  const listed = SETTINGS_ROWS.map((r) => `['${r.join("', '")}'],`);
  assert.deepEqual(real.filter((r) => !listed.includes(r)), [], 'add these lines to state/settingsRows.ts');
  assert.deepEqual(listed.filter((r) => !real.includes(r)), [], 'remove these lines from state/settingsRows.ts');
});
