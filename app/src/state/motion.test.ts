import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DUR, EASE, exitMs, isReduced, playedMs, reduceKeyframes, resolveMotionSetting, setMotionPace } from './motion';

test('the explicit setting beats the operating system, both ways', () => {
  assert.equal(isReduced('system', true), true);
  assert.equal(isReduced('system', false), false);
  assert.equal(isReduced('full', true), false);
  assert.equal(isReduced('reduced', false), true);
});

test('an unknown saved value follows the system', () => {
  assert.equal(resolveMotionSetting('reduced'), 'reduced');
  assert.equal(resolveMotionSetting('off'), 'system');
  assert.equal(resolveMotionSetting(undefined), 'system');
});

test('reducing keeps the fade and drops the movement', () => {
  assert.deepEqual(
    reduceKeyframes([{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: 'none' }]),
    [{ opacity: 0 }, { opacity: 1 }],
  );
  assert.equal(reduceKeyframes([{ transform: 'scale(.9)' }, { transform: 'none' }]), null);
});

test('styles.css declares the same tokens', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  for (const [name, ms] of Object.entries(DUR)) {
    assert.ok(css.includes(`--dur-${name}: calc(${ms}ms * var(--motion-scale, 1));`), `--dur-${name}`);
  }
  for (const [name, curve] of Object.entries(EASE)) {
    assert.ok(css.includes(`--ease-${name}: ${curve};`), `--ease-${name}`);
  }
});

test('nothing outside styles.css and the pet types its own transition timing', () => {
  // Every inline transition reads a token, so themes and reduced motion reach it.
  for (const file of ['App.tsx', 'components/settings.tsx', 'components/tiles.tsx', 'components/viz-gallery.tsx',
    'components/discord-tile.tsx', 'components/TileFrame.tsx', 'components/Slider.tsx']) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /transition: [^\n]*['"`][^'"`\n]*\d(ms|s)\b/, file);
  }
});

test('an exit is unmounted after its animation, at every theme pace', () => {
  for (const pace of [0.7, 1, 1.25]) {
    setMotionPace(pace);
    assert.equal(playedMs(120), 120 * pace);
    assert.ok(exitMs(120) > playedMs(120));
  }
  setMotionPace(1);
});
