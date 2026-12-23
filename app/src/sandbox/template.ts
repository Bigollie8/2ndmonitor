// Starter files for "New visualizer". The code doubles as living API docs —
// it exercises spectrum, bands, onset, theme, and dt.

export function newVizManifest(id: string): string {
  return JSON.stringify(
    { id, name: 'My Visualizer', version: '0.1.0', api: 1, permissions: [] },
    null,
    2,
  );
}

export const NEW_VIZ_CODE = `// Second-Monitor Hub scripted visualizer (API v1).
//
// viz.on('frame', cb)  — the app calls cb when it wants a new picture. That is
// not every animation frame: the rate is capped (30 a second is normal), and
// calls stop while nothing is playing, while the tile is hidden and while a game
// has the computer. Draw only in here; never start a loop of your own. cb gets:
//   ctx       CanvasRenderingContext2D (or use viz.canvas.getContext('webgl2') yourself)
//   spectrum  Float32Array(64), 0..1, log-spaced 30Hz-16kHz
//   waveform  Uint8Array(1024), raw time-domain, 128 = silence
//   bands     { bass, mid, treble }          0..1
//   onset     { kick, snare, hat }           transient envelopes, 0..1
//   level     overall loudness 0..1
//   dt        seconds since last frame
//   size      { width, height } to draw in. These are the canvas's pixels, which
//             can be fewer than the tile's. With "hidpi": true in manifest.json
//             they are CSS pixels, and the canvas holds pixelSize real ones, dpr
//             for each of them
//   theme     { accent, accent2, palette } current colors (hex strings); palette
//             is five: main, contrast, support, highlight, near-black background
//   track     { title, artist, album, art } or null; art is the album cover as an
//             ImageBitmap when manifest.json has "art": true, otherwise null
//   playback  { playing, position, duration } or null (null when nothing is playing)
//
// viz.settings.get(key) / viz.settings.set(key, value) — persisted per-visualizer.
// viz.perf — { budgetMs, minLevel } while the app asks for cheaper frames, else null.
// viz.bins(n) — resample the 64 host spectrum bins to n bins (nearest-neighbour).
//   Use this instead of rolling your own resample when you want a bin count
//   other than 64 — it's the same formula every built-in style uses, so your
//   output matches theirs instead of silently drifting.

viz.on('frame', ({ ctx, spectrum, bands, onset, dt, size, theme }) => {
  if (!ctx) return;
  const { width: w, height: h } = size;

  // Frames arrive at anything up to 240 per second depending on the display and the
  // performance mode, so scale anything that moves or fades. k is 1 at 60 fps:
  //   position += speed * k;    value *= Math.pow(decay, k);
  const k = dt * 60;

  // Trails: translucent black instead of clearRect.
  ctx.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(0.78, k)) + ')';
  ctx.fillRect(0, 0, w, h);

  // Spectrum bars.
  const n = spectrum.length;
  const bw = w / n;
  for (let i = 0; i < n; i++) {
    const v = spectrum[i];
    ctx.fillStyle = i % 2 ? theme.accent : theme.accent2;
    ctx.fillRect(i * bw, h - v * h * 0.9, bw * 0.8, v * h * 0.9);
  }

  // Kick flash ring.
  if (onset.kick > 0.05) {
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2 + onset.kick * 10;
    ctx.globalAlpha = onset.kick;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, (0.2 + bands.bass * 0.3) * Math.min(w, h), 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
});
`;
