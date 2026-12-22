import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFrameMessage, clampDt, frameResolution, MIN_LIMITED_RATIO, toVizPlayback } from './frame';

const base = {
  spectrum: new Float32Array(64).fill(0.5),
  waveform: new Uint8Array(1024).fill(128),
  bands: { bass: 0.3, mid: 0.2, treble: 0.1 },
  onset: { kick: 1, snare: 0, hat: 0 },
  level: 0.42,
  dtMs: 16,
  size: { width: 800, height: 600 },
  theme: { accent: '#7c8cdc', accent2: '#dc7c8c' },
  track: null,
  playback: null,
};

test('clampDt: converts ms to seconds', () => {
  assert.equal(clampDt(16), 0.016);
});

test('clampDt: caps a long stall at 0.25s so physics do not explode', () => {
  assert.equal(clampDt(5000), 0.25);
});

test('clampDt: negative or NaN input yields 0', () => {
  assert.equal(clampDt(-5), 0);
  assert.equal(clampDt(Number.NaN), 0);
});

test('buildFrameMessage: carries playback through untouched', () => {
  const msg = buildFrameMessage({ ...base, playback: { playing: true, position: 12.5, duration: 200 } });
  assert.deepEqual(msg.playback, { playing: true, position: 12.5, duration: 200 });
});

test('buildFrameMessage: playback defaults to null, never undefined', () => {
  assert.equal(buildFrameMessage(base).playback, null);
});

test('buildFrameMessage: is a frame message with the dt already in seconds', () => {
  const msg = buildFrameMessage({ ...base, dtMs: 32 });
  assert.equal(msg.type, 'frame');
  assert.equal(msg.dt, 0.032);
  assert.equal(msg.level, 0.42);
  assert.equal(msg.size.width, 800);
});

test('toVizPlayback: null playback stays null', () => {
  assert.equal(toVizPlayback(null, 1000), null);
});

test('toVizPlayback: paused reports the synced position verbatim', () => {
  const pb = { positionAtSync: 30, duration: 200, playing: false, syncedAt: 500 };
  assert.deepEqual(toVizPlayback(pb, 10_000), { playing: false, position: 30, duration: 200 });
});

test('toVizPlayback: playing projects position from elapsed wall time', () => {
  const pb = { positionAtSync: 30, duration: 200, playing: true, syncedAt: 1_000 };
  assert.deepEqual(toVizPlayback(pb, 3_500), { playing: true, position: 32.5, duration: 200 });
});

test('toVizPlayback: projection is clamped to duration', () => {
  const pb = { positionAtSync: 195, duration: 200, playing: true, syncedAt: 0 };
  assert.equal(toVizPlayback(pb, 60_000)?.position, 200);
});

test('toVizPlayback: unknown duration (0) does not clamp to zero', () => {
  const pb = { positionAtSync: 10, duration: 0, playing: true, syncedAt: 0 };
  assert.equal(toVizPlayback(pb, 5_000)?.position, 15);
});

test('frameResolution: only surfaces that opted in go above 1x', () => {
  const css = { width: 1000, height: 501 };
  const canvas = { hidpi: false, dom: false };
  assert.deepEqual(frameResolution(css, 1.5, { hidpi: true, dom: false }), { size: css, dpr: 1.5 });
  assert.deepEqual(frameResolution(css, 1.5, canvas), { size: css, dpr: 1 });
  assert.deepEqual(frameResolution(css, 0.5, canvas), { size: { width: 500, height: 251 }, dpr: 1 });
  assert.deepEqual(frameResolution(css, 0.5, { hidpi: true, dom: false }), { size: css, dpr: 0.5 });
  assert.deepEqual(frameResolution(css, 0.5, { hidpi: false, dom: true }), { size: css, dpr: 1 });
});

const HIDPI = { hidpi: true, dom: false };
const PLAIN = { hidpi: false, dom: false };
/** The canvas the runtime's applySize makes of it. */
const canvasOf = (r: { size: { width: number; height: number }; dpr: number }) =>
  ({ w: Math.round(r.size.width * r.dpr), h: Math.round(r.size.height * r.dpr) });

test('frameResolution: no limit, or one that is not reached, changes nothing', () => {
  for (const css of [{ width: 0, height: 0 }, { width: 333, height: 777 }, { width: 3840, height: 2160 }]) {
    for (const ratio of [0, 0.1, 0.5, 1, 1.25, 1.5, 2]) {
      for (const opts of [HIDPI, PLAIN, { hidpi: false, dom: true }]) {
        const today = frameResolution(css, ratio, opts);
        assert.deepEqual(frameResolution(css, ratio, { ...opts, maxPixels: 0 }), today);
        assert.deepEqual(frameResolution(css, ratio, { ...opts, maxPixels: 1e9 }), today);
        const { w, h } = canvasOf(today);
        assert.deepEqual(frameResolution(css, ratio, { ...opts, maxPixels: w * h }), today, 'exactly at the limit');
      }
    }
  }
});

test('frameResolution: a 4K canvas at 100% scaling is brought down to the limit', () => {
  const css = { width: 3840, height: 2160 };
  const max = 1920 * 1080;
  const sharp = frameResolution(css, 1, { ...HIDPI, maxPixels: max });
  assert.equal(sharp.size, css, 'a hidpi bundle keeps its CSS size');
  assert.ok(sharp.dpr < 0.5 && sharp.dpr > 0.499, String(sharp.dpr));
  const plain = frameResolution(css, 1, { ...PLAIN, maxPixels: max });
  assert.equal(plain.dpr, 1);
  assert.deepEqual({ w: plain.size.width, h: plain.size.height }, canvasOf(sharp), 'both kinds get the same canvas');
});

test('frameResolution: the limit is never exceeded, wastes little and keeps the shape', () => {
  for (const [width, height] of [[3840, 2160], [2560, 1440], [1081, 1919], [5120, 401], [997, 991], [640, 360]] as const) {
    for (const ratio of [0.75, 1, 1.5, 2]) {
      for (const maxPixels of [600_000, 921_600, 2_073_600]) {
        for (const opts of [HIDPI, PLAIN]) {
          const free = canvasOf(frameResolution({ width, height }, ratio, opts));
          const { w, h } = canvasOf(frameResolution({ width, height }, ratio, { ...opts, maxPixels }));
          const at = `${width}x${height} @${ratio} max ${maxPixels}: ${w}x${h}`;
          assert.ok(w * h <= maxPixels, at);
          assert.ok(w * h >= Math.min(maxPixels, free.w * free.h) * 0.985, at);
          assert.ok(Math.abs(w / h - width / height) < 0.02 * (width / height), at);
        }
      }
    }
  }
});

test('frameResolution: a canvas never collapses, and the floor never raises a lower ratio', () => {
  const css = { width: 2000, height: 1000 };
  assert.equal(frameResolution(css, 1, { ...HIDPI, maxPixels: 1 }).dpr, MIN_LIMITED_RATIO);
  assert.deepEqual(frameResolution(css, 1, { ...PLAIN, maxPixels: 1 }).size, { width: 500, height: 250 });
  assert.equal(frameResolution(css, 0.1, { ...HIDPI, maxPixels: 1 }).dpr, 0.1);
});

test('frameResolution: a DOM surface ignores the limit', () => {
  const css = { width: 3840, height: 2160 };
  assert.deepEqual(frameResolution(css, 1, { hidpi: false, dom: true, maxPixels: 1000 }), { size: css, dpr: 1 });
});

test('buildFrameMessage: without a hint the message is what it always was', () => {
  const keys = ['type', 'spectrum', 'waveform', 'waveformL', 'waveformR', 'bands', 'onset', 'level', 'gain', 'dt',
    'size', 'dpr', 'theme', 'track', 'playback', 'reducedMotion'];
  assert.deepEqual(Object.keys(buildFrameMessage(base)), keys);
  assert.deepEqual(Object.keys(buildFrameMessage({ ...base, perf: { budgetMs: 0, minLevel: 0 } })), keys);
});

test('buildFrameMessage: carries a hint when either half says something', () => {
  assert.deepEqual(buildFrameMessage({ ...base, perf: { budgetMs: 4, minLevel: 0 } }).perf, { budgetMs: 4, minLevel: 0 });
  assert.deepEqual(buildFrameMessage({ ...base, perf: { budgetMs: 0, minLevel: 2 } }).perf, { budgetMs: 0, minLevel: 2 });
});
