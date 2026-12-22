import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Slider } from './Slider';

async function sliderProps(value: number, dimmed: boolean) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(Slider, {
      label: 'Spotify volume', value, dimmed, disabled: false, accent: '#fff', accent2: '#fff', onCommit() {},
    }));
  });
  const { props } = tree.root.findByProps({ role: 'slider' });
  await act(async () => tree.unmount());
  return props;
}

test('the slider announces its name and a percentage, not a raw fraction', async () => {
  const props = await sliderProps(0.6249, false);
  assert.equal(props['aria-label'], 'Spotify volume');
  assert.equal(props['aria-valuenow'], 62);
  assert.equal(props['aria-valuemax'], 100);
  assert.equal(props['aria-valuetext'], '62%');
});

test('a muted slider says so', async () => {
  assert.equal((await sliderProps(0.5, true))['aria-valuetext'], '50%, muted');
});
