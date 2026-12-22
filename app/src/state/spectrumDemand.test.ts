import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpectrumDemand } from './spectrumDemand';

test('the spectrum runs from the first holder to the last', () => {
  const pushed: boolean[] = [];
  const demand = createSpectrumDemand((w) => pushed.push(w), () => false);
  demand.sync();
  assert.deepEqual(pushed, [false], 'says so even when nobody wants it');
  const a = demand.acquire();
  const b = demand.acquire();
  a();
  a(); // a second release must not take b's hold away
  assert.deepEqual(pushed, [false, true]);
  b();
  assert.deepEqual(pushed, [false, true, false]);
});

test('a hidden window stops it for everyone and brings it back', () => {
  const pushed: boolean[] = [];
  let hidden = false;
  const demand = createSpectrumDemand((w) => pushed.push(w), () => hidden);
  demand.acquire();
  hidden = true; demand.sync();
  demand.acquire(); // mounted while hidden
  hidden = false; demand.sync();
  assert.deepEqual(pushed, [true, false, true]);
});
