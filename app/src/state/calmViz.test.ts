import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calmFps, createCalmWave, nextVizStyle } from './calmViz';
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

test('an installed bundle keeps the flashing tag its author gave it', () => {
  const folder = (id: string, flashing: boolean) => ({ id, name: id, author: null, version: '1', api: 1, manifest_error: null, source: 'marketplace' as const, flashing });
  const merged = mergeVizStyles([], [folder('somebody-elses', true), folder('quiet', false), folder('strings', false)]);
  assert.deepEqual(merged.filter((s) => s.flashing).map((s) => s.id), ['bundle:somebody-elses', 'bundle:strings']);
  assert.equal(nextVizStyle(merged, 'bundle:quiet', true), 'bundle:quiet');
});

const tone = (amp: number) => Uint8Array.from({ length: 1024 }, (_, i) => 128 + Math.round(amp * Math.sin(i / 8)));
const size = (w: Uint8Array) => Math.max(...w) - 128;

test('the calm waveform is smaller, centred, and leaves its input alone', () => {
  const calm = createCalmWave();
  const input = tone(100);
  const before = input.slice();
  calm.step(input, 0.033);
  const out = calm.apply(input, 0);
  assert.ok(Math.abs(size(out) - 60) <= 1);
  assert.deepEqual(input, before);
  assert.equal(calm.apply(input, 0), out, 'the buffer is reused');
  assert.notEqual(calm.apply(input, 1), out, 'but not across channels');
  assert.deepEqual(calm.apply(tone(0), 0), tone(0));
});

test('a beat stands out less from its average, not just less loudly', () => {
  // MilkDrop reacts to loudness relative to its long average, so scaling alone
  // would leave this ratio unchanged.
  const calm = createCalmWave();
  let quiet = 0, beat = 0;
  for (let i = 0; i < 300; i++) {
    const onBeat = i % 15 === 0;
    const input = tone(onBeat ? 100 : 20);
    calm.step(input, 1 / 30);
    const s = size(calm.apply(input, 0));
    if (onBeat) beat = s; else quiet = s;
  }
  assert.ok(beat > quiet, 'the beat still shows');
  assert.ok(beat / quiet < 2.5, `${beat} / ${quiet} should be well under the original 5`);
});
