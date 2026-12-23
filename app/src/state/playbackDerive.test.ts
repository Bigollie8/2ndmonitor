import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveNextPlayback, nextArt, settleSeek, tickSignature } from './playbackDerive';
import type { Playback } from './tauri';

const pb = (over: Partial<Playback> = {}): Playback => ({
  positionAtSync: 100, duration: 300, playing: true, syncedAt: 1000, ...over,
});
const tick = (over: Partial<{ has_session: boolean; playing: boolean; position: number; duration: number }> = {}) => ({
  has_session: true, playing: true, position: 100, duration: 300, ...over,
});

// ── the YouTube flicker (transient zeros) ────────────────────────────────────

test('a transient duration=0 for the same track keeps the known duration', () => {
  const out = deriveNextPlayback(pb(), tick({ duration: 0, position: 104 }), false, 5000);
  assert.ok(out);
  assert.equal(out.duration, 300, 'known duration held, timeline stays visible');
});

test('duration=0 AND position=0 mid-track holds the whole anchor (no phantom seek)', () => {
  const prev = pb({ positionAtSync: 150 });
  const out = deriveNextPlayback(prev, tick({ duration: 0, position: 0 }), false, 5000);
  assert.ok(out);
  assert.equal(out.positionAtSync, 150, 'position not yanked to 0:00');
  assert.equal(out.duration, 300);
});

test('pause/resume with a zeroed poll does not blank the timeline', () => {
  // Play-state change forces a re-anchor; the unreliable zeros must still
  // not survive into it.
  const prev = pb({ playing: true, positionAtSync: 150 });
  const out = deriveNextPlayback(prev, tick({ playing: false, duration: 0, position: 0 }), false, 5000);
  assert.ok(out);
  assert.equal(out.playing, false);
  assert.equal(out.duration, 300, 're-anchor keeps known duration over a zero');
  assert.equal(out.positionAtSync, 150, 're-anchor keeps known position over a zero');
});

test('a genuine track change takes new values verbatim, zeros included', () => {
  const out = deriveNextPlayback(pb(), tick({ duration: 0, position: 0 }), true, 5000);
  assert.ok(out);
  assert.equal(out.duration, 0, 'track change resets — no stale carry-over');
  assert.equal(out.positionAtSync, 0);
});

// ── existing anchor semantics preserved ──────────────────────────────────────

test('no session clears playback', () => {
  assert.equal(deriveNextPlayback(pb(), tick({ has_session: false }), false, 5000), null);
});

test('steady playback holds the anchor by identity', () => {
  const prev = pb({ syncedAt: 1000, positionAtSync: 100 });
  // 2s later GSMTC reports 101.5 — within jitter of interpolated 102.
  const out = deriveNextPlayback(prev, tick({ position: 101.5 }), false, 3000);
  assert.equal(out, prev, 'anchor object unchanged — React bails');
});

test('forward drift beyond 1s re-anchors', () => {
  const prev = pb({ syncedAt: 1000, positionAtSync: 100 });
  const out = deriveNextPlayback(prev, tick({ position: 110 }), false, 3000);
  assert.ok(out && out !== prev);
  assert.equal(out.positionAtSync, 110);
});

test('small backward drift is ignored; >15s backward seek re-anchors', () => {
  const prev = pb({ syncedAt: 1000, positionAtSync: 100 });
  assert.equal(deriveNextPlayback(prev, tick({ position: 97 }), false, 3000), prev);
  const seek = deriveNextPlayback(prev, tick({ position: 20 }), false, 3000);
  assert.ok(seek && seek.positionAtSync === 20);
});

// ── the leak guard: unchanged ticks produce identical signatures ─────────────

test('tickSignature is stable across identical ticks and sees art arrive', () => {
  const p = {
    has_session: true, title: 'A', artist: 'B', album: 'C',
    playing: false, position: 42, duration: 300,
    source_app_id: 'msedge', art_id: null, art_pending: true,
  };
  const sig = tickSignature(p);
  assert.equal(sig, tickSignature({ ...p }), 'identical paused ticks match — setState is skipped');
  assert.notEqual(sig, tickSignature({ ...p, position: 43 }), 'progress still gets through');
  assert.notEqual(sig, tickSignature({ ...p, art_pending: false }), 'settled without a cover');
  assert.notEqual(sig, tickSignature({ ...p, art_pending: false, art_id: 'a1' }), 'cover arrived');
});

test('nextArt holds the old cover only while the new one is on its way', () => {
  const held = { id: 'a1', url: 'data:a' };
  const s = { has_session: true };
  assert.deepEqual(nextArt(held, { ...s, art_id: 'a1' }), { held, fetchId: null }, 'same cover: no fetch');
  assert.deepEqual(nextArt(held, { ...s, art_id: null, art_pending: true }), { held, fetchId: null });
  assert.deepEqual(nextArt(held, { ...s, art_id: 'b2' }), { held, fetchId: 'b2' });
  assert.deepEqual(nextArt(held, { ...s, art_id: null, art_pending: false }), { held: null, fetchId: null },
    'a track without a cover does not keep the previous one');
  assert.deepEqual(nextArt(held, { has_session: false }), { held: null, fetchId: null });
});

// ── seeking ──────────────────────────────────────────────────────────────────

test('whether the player can seek follows the tick without moving the anchor', () => {
  const prev = pb();
  const on = deriveNextPlayback(prev, { ...tick({ position: 104 }), can_seek: true }, false, 5000);
  assert.deepEqual(on, { ...prev, canSeek: true });
  assert.equal(deriveNextPlayback(on, { ...tick({ position: 106 }), can_seek: true }, false, 7000), on, 'nothing new: same object');
  assert.equal(deriveNextPlayback(on, tick({ position: 106 }), false, 7000)?.canSeek, false, 'an older PC side never says so');
  assert.notEqual(tickSignature({ ...tick(), can_seek: true }), tickSignature(tick()));
});

test('after a seek, the old position is ignored until the player catches up', () => {
  const hold = { position: 50, at: 1000 };
  const stale = settleSeek(tick({ position: 180 }), hold, 3000);
  assert.equal(stale.tick.position, 52, 'the bar runs on from where it was dropped');
  assert.equal(stale.hold, hold);
  const caughtUp = settleSeek(tick({ position: 52.5 }), hold, 3500);
  assert.equal(caughtUp.tick.position, 52.5);
  assert.equal(caughtUp.hold, null);
  const refused = settleSeek(tick({ position: 186 }), hold, 9000);
  assert.equal(refused.tick.position, 186, 'the player never moved: believe it');
  assert.equal(refused.hold, null);
});

test('a short seek the player never made is taken back', () => {
  for (const playing of [true, false]) {
    // Moved from 100 to 105 at 1000 ms; the player went on from 100.
    const moved = pb({ positionAtSync: 105, playing });
    const real = tick({ position: playing ? 106 : 100, playing });
    const { tick: seen, hold, resync } = settleSeek(real, { position: 105, at: 1000 }, 7000);
    assert.equal(hold, null);
    assert.equal(deriveNextPlayback(moved, seen, false, 7000, resync)?.positionAtSync, real.position);
  }
});

test('a poll without a timeline does not decide a seek', () => {
  const hold = { position: 105, at: 1000 };
  const moved = pb({ positionAtSync: 105 });
  const gap = settleSeek(tick({ position: 0, duration: 0 }), hold, 7000);
  assert.equal(gap.hold, hold);
  assert.equal(deriveNextPlayback(moved, gap.tick, false, 7000, gap.resync), moved);
  assert.equal(settleSeek(tick({ position: 107 }), gap.hold, 8000).resync, true);
});

test('a held seek does not advance while paused', () => {
  assert.equal(settleSeek(tick({ position: 180, playing: false }), { position: 50, at: 1000 }, 3000).tick.position, 50);
});
