import test from 'node:test';
import assert from 'node:assert/strict';
import { easeFps, keepResumed, resolvePower, type PowerFacts, type PowerSettings } from './powerMode';

const settings: PowerSettings = { gameMode: 'ease', gameModeIgnore: '', savePower: true };
const facts = (over: Partial<PowerFacts> = {}): PowerFacts => ({ game: null, battery: false, away: false, ...over });
const playing = (app: string, covers_hub = false) => facts({ game: { app, covers_hub } });

test('a game on another monitor eases off, or pauses when asked to', () => {
  assert.deepEqual(resolvePower(playing('eldenring'), settings, null), { level: 'ease', chip: { kind: 'game', app: 'eldenring' } });
  assert.equal(resolvePower(playing('eldenring'), { ...settings, gameMode: 'pause' }, null).level, 'pause');
  assert.deepEqual(resolvePower(playing('eldenring'), { ...settings, gameMode: 'off' }, null), { level: 'full', chip: null });
});

test('fullscreen video is left alone, unless it covers the dashboard', () => {
  assert.equal(resolvePower(playing('chrome'), settings, null).level, 'full');
  assert.equal(resolvePower(playing('chrome', true), settings, null).level, 'pause');
  assert.equal(resolvePower(playing('eldenring', true), settings, null).level, 'pause');
});

test('apps the person listed never count, however they were typed', () => {
  const ignoring = { ...settings, gameModeIgnore: ' Photoshop.EXE, my viewer ,' };
  assert.equal(resolvePower(playing('photoshop'), ignoring, null).level, 'full');
  assert.equal(resolvePower(playing('my viewer', true), ignoring, null).level, 'full');
  assert.equal(resolvePower(playing('eldenring'), ignoring, null).level, 'ease');
});

test('turning it off for one game keeps the way back and does not reach the next game', () => {
  assert.deepEqual(resolvePower(playing('eldenring'), settings, 'eldenring'), { level: 'full', chip: { kind: 'resumed', app: 'eldenring' } });
  assert.equal(resolvePower(playing('hades'), settings, 'eldenring').level, 'ease');
  assert.equal(resolvePower({ ...playing('eldenring'), battery: true }, settings, 'eldenring').level, 'ease', 'still on battery');
});

test('turning it off for one game ends with that game', () => {
  assert.equal(keepResumed('eldenring', playing('eldenring')), 'eldenring');
  assert.equal(keepResumed('eldenring', facts({ battery: true })), null);
});

test('battery eases off only while the switch is on', () => {
  assert.deepEqual(resolvePower(facts({ battery: true }), settings, null), { level: 'ease', chip: { kind: 'battery' } });
  assert.equal(resolvePower(facts({ battery: true }), { ...settings, savePower: false }, null).level, 'full');
});

test('easing never raises a frame cap', () => {
  assert.equal(easeFps(0), 30, 'uncapped');
  assert.equal(easeFps(120), 30);
  assert.equal(easeFps(20), 20, 'a lower custom cap stays');
});

test('a terminal or editor that fills a monitor is not a game', () => {
  // A borderless terminal on the other screen is how some people work all day.
  for (const app of ['wezterm-gui', 'windowsterminal', 'alacritty', 'kitty', 'code', 'cursor', 'zed', 'devenv', 'idea64', 'sublime_text']) {
    assert.deepEqual(resolvePower(playing(app), settings, null), { level: 'full', chip: null }, app);
  }
  // Like a fullscreen video, it still hides a dashboard it sits on top of.
  assert.equal(resolvePower(playing('wezterm-gui', true), settings, null).level, 'pause');
});
