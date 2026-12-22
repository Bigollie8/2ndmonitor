import test from 'node:test';
import assert from 'node:assert/strict';
import { animateFrame, createAnimatePace, lowerFpsCap, oweFrames, startIntro, INTRO_MS } from './animatePace';
test('repeated pause/resume accepts immediately without catch-up bursts', () => {
  const state = createAnimatePace(0);
  for (const start of [0, 100, 200, 130_000]) {
    assert.equal(animateFrame(start, state, false, true, 60), true);
    assert.equal(animateFrame(start + 1, state, true, false, 60), false);
    assert.equal(animateFrame(start + 2, state, false, true, 60), true);
    assert.equal(animateFrame(start + 3, state, false, true, 60), false);
  }
});
test('silence downstages; live return and short track gaps run at full rate', () => {
  const state = createAnimatePace(0);
  animateFrame(0, state, false, true, 120);
  for (const [time, fps] of [[9000, 120], [10000, 30], [120000, 12]]) {
    animateFrame(time!, state, false, false, 120);
    assert.equal(state.interval, 1000 / fps!);
  }
  assert.equal(animateFrame(120001, state, false, true, 120), true);
  assert.equal(animateFrame(120002, state, false, true, 120), false);
  animateFrame(120020, state, false, false, 120);
  assert.equal(state.interval, 1000 / 120);
});
test('visibility resumes immediately; previews never downstage', () => {
  const state = createAnimatePace(0);
  animateFrame(0, state, false, undefined, 60);
  animateFrame(1, state, true, undefined, 60);
  assert.equal(animateFrame(2, state, false, undefined, 60), true);
  animateFrame(200000, state, false, undefined, 60);
  assert.equal(state.interval, 1000 / 60);
});

/** A surface already on screen, with the frames owed on its first tick drawn. */
const playing = () => {
  const state = createAnimatePace(0);
  for (const t of [0, 20, 40]) assert.equal(animateFrame(t, state, false, true, 60, true), true);
  return state;
};
test('capped modes hold still in silence and draw on the first live frame', () => {
  const state = playing();
  assert.equal(animateFrame(100, state, false, false, 60, true), false);
  assert.equal(state.parked, true, 'nothing to do until audio or an unpause');
  assert.equal(animateFrame(60_000, state, false, true, 60, true), true);
  assert.equal(state.parked, false);
});
test('a rate-limited tick is not parked', () => {
  const state = playing();
  assert.equal(animateFrame(41, state, false, true, 60, true), false);
  assert.equal(state.parked, false);
});
test('a new style mounted in silence plays its intro, then holds', () => {
  const state = createAnimatePace(0);
  startIntro(state);
  let drawn = 0, t = 0;
  for (; t < INTRO_MS + 1000; t += 16) if (animateFrame(t, state, false, false, 60, true)) drawn++;
  assert.ok(drawn > 200, `drew ${drawn}`);
  assert.equal(state.parked, true);
});
test('an intro started behind a panel is still owed when the panel closes', () => {
  const state = createAnimatePace(0);
  startIntro(state);
  for (let t = 0; t < 20_000; t += 16) animateFrame(t, state, true, false, 60, true);
  assert.equal(state.parked, true);
  animateFrame(20_000, state, false, false, 60, true);
  assert.equal(animateFrame(21_000, state, false, false, 60, true), true);
  assert.equal(state.parked, false);
});
test('owed frames are drawn while paused or silent, never while hidden', () => {
  const state = createAnimatePace(0);
  oweFrames(state, 2);
  assert.equal(animateFrame(0, state, true, false, 60, true, true), false);
  assert.equal(animateFrame(1, state, true, false, 60, true), true);
  assert.equal(animateFrame(2, state, true, false, 60, true), true);
  assert.equal(animateFrame(3, state, true, false, 60, true), false);
  assert.equal(state.parked, true);
});
test('the lower of two frame caps wins, and 0 is no cap', () => {
  for (const [a, b, want] of [[0, 30, 30], [60, 30, 30], [30, 60, 30], [60, 0, 60], [0, 0, 0]]) {
    assert.equal(lowerFpsCap(a!, b!), want);
  }
  assert.equal(lowerFpsCap(60, undefined), 60, 'a surface without its own cap');
  assert.equal(lowerFpsCap(0, undefined), 0);
});
test('one decision holds a preview to its own cap', () => {
  for (const global of [0, 60, 120]) {
    const state = createAnimatePace(0);
    let drawn = 0;
    for (let i = 0; i < 1200; i++) {
      if (animateFrame(i * (1000 / 120), state, false, undefined, lowerFpsCap(global, 30))) drawn++;
    }
    assert.ok(Math.abs(drawn - 300) <= 2, `drew ${drawn} in 10 s under a global cap of ${global}`);
  }
});
test('an owed redraw is spent only on a frame that is drawn, even inside the cap interval', () => {
  const state = createAnimatePace(0);
  const cap = lowerFpsCap(60, 30);
  assert.equal(animateFrame(0, state, false, undefined, cap), true);
  assert.equal(animateFrame(8, state, false, undefined, cap), false, 'too soon');
  oweFrames(state, 2);
  for (const t of [16, 24]) {
    const before = state.owed;
    assert.equal(animateFrame(t, state, false, undefined, cap), true);
    assert.equal(state.owed, before - 1);
  }
  oweFrames(state, 1);
  assert.equal(animateFrame(32, state, false, undefined, cap, false, true), false, 'hidden');
  assert.equal(state.owed, 1, 'a refused frame leaves the debt standing');
});
