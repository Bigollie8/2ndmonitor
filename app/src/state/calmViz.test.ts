import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calmFps, nextVizStyle } from './calmViz';
import { mergeVizStyles, officialBundleFlashing } from './contentRegistry';
import { BUILTIN_VIZ_STYLES } from '../components/viz-styles';

const styles = [{ id: 'a' }, { id: 'b', flashing: true }, { id: 'c' }] as Parameters<typeof nextVizStyle>[0];

test('V goes round every style, and past the flagged ones when asked', () => {
  assert.equal(nextVizStyle(styles, 'a', false), 'b');
  assert.equal(nextVizStyle(styles, 'a', true), 'c');
  assert.equal(nextVizStyle(styles, 'c', true), 'a');
  assert.equal(nextVizStyle(styles, 'b', true), 'c');
});

test('an unknown current style starts from the first', () => {
  assert.equal(nextVizStyle(styles, 'gone', false), 'a');
});

test('with nothing calm to go to, V stays where it is', () => {
  assert.equal(nextVizStyle([], 'a', false), 'a');
  assert.equal(nextVizStyle([styles[1]!], 'b', true), 'b');
});

test('the calm cap never raises a lower one, and caps an uncapped mode', () => {
  assert.equal(calmFps(0), 30);
  assert.equal(calmFps(120), 30);
  assert.equal(calmFps(15), 15);
});

test('the flag reaches the merged catalog from bundles/metadata.json', () => {
  assert.equal(officialBundleFlashing('strings'), true);
  assert.equal(officialBundleFlashing('aurora'), false);
  assert.equal(officialBundleFlashing('somebody-elses'), false);
  const folder = (id: string) => ({ id, name: id, author: null, version: '1', api: 1, manifest_error: null, source: 'marketplace' as const });
  const merged = mergeVizStyles(BUILTIN_VIZ_STYLES, [folder('strings'), folder('aurora')]);
  assert.deepEqual(merged.filter((s) => s.flashing).map((s) => s.id).sort(), ['bundle:strings', 'milkdrop']);
});
