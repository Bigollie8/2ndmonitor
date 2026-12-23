// Runs inside the capture frame before the app's own sandbox runtime.
// It replaces time and randomness with controlled versions so every capture is
// repeatable, plays the fixed test song, and lets shoot.mjs step frame by frame.
(function () {
  'use strict';
  var realNow = performance.now.bind(performance);
  var EPOCH = 1767225600000; // a fixed "today" so clocks look the same every run
  var nowMs = 0;
  var lab = (window.__lab = { errors: [], contexts: [], posted: 0 });

  // ── repeatable time and randomness ──────────────────────────────────────
  performance.now = function () { return nowMs; };
  var RealDate = Date;
  function LabDate() {
    if (!(this instanceof LabDate)) return new RealDate(EPOCH + nowMs).toString();
    var a = arguments;
    return a.length ? new (Function.prototype.bind.apply(RealDate, [null].concat([].slice.call(a))))() : new RealDate(EPOCH + nowMs);
  }
  LabDate.prototype = RealDate.prototype;
  LabDate.now = function () { return EPOCH + Math.floor(nowMs); };
  LabDate.parse = RealDate.parse; LabDate.UTC = RealDate.UTC;
  window.Date = LabDate;
  var seed = 0x2f6e2b1;
  Math.random = function () {
    seed = (seed + 0x6d2b79f5) | 0;
    var r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  var nextId = 1, timers = new Map(), rafs = new Map();
  function addTimer(cb, ms, repeat, args) {
    var id = nextId++;
    ms = Math.max(repeat ? 1 : 0, Number(ms) || 0);
    timers.set(id, { cb: cb, at: nowMs + ms, every: repeat ? ms : 0, args: args });
    return id;
  }
  window.setTimeout = function (cb, ms) { return addTimer(cb, ms, false, [].slice.call(arguments, 2)); };
  window.setInterval = function (cb, ms) { return addTimer(cb, ms, true, [].slice.call(arguments, 2)); };
  window.clearTimeout = window.clearInterval = function (id) { timers.delete(id); };
  window.requestAnimationFrame = function (cb) { var id = nextId++; rafs.set(id, cb); return id; };
  window.cancelAnimationFrame = function (id) { rafs.delete(id); };
  function note(e) { lab.errors.push(String((e && e.message) || e)); }
  function runTimers() {
    Array.from(timers.entries()).forEach(function (entry) {
      var id = entry[0], t = entry[1];
      if (!timers.has(id) || t.at > nowMs) return;
      if (t.every) t.at = nowMs + t.every; else timers.delete(id);
      try { if (typeof t.cb === 'function') t.cb.apply(window, t.args); } catch (e) { note(e); }
    });
  }
  function runRafs() {
    var due = Array.from(rafs.values()); rafs.clear();
    due.forEach(function (cb) { try { cb(nowMs); } catch (e) { note(e); } });
  }
  // CSS transitions and animations normally follow the wall clock; walk them by hand.
  function stepAnimations(ms) {
    document.getAnimations().forEach(function (a) {
      try { if (a.playState === 'running') a.pause(); a.currentTime = (Number(a.currentTime) || 0) + ms; } catch (e) { /* finished */ }
    });
  }

  // The app's frame has an opaque origin, so storage throws there. Same here.
  ['localStorage', 'sessionStorage', 'indexedDB'].forEach(function (k) {
    try { Object.defineProperty(window, k, { get: function () { throw new DOMException('storage is blocked in the sandbox', 'SecurityError'); } }); } catch (e) { /* fine */ }
  });

  // ── which graphics contexts the bundle really got ───────────────────────
  function watch(proto) {
    var real = proto.getContext;
    proto.getContext = function (type) {
      // --fallback: behave like a machine with no WebGL, so the bundle draws its 2D fallback.
      if (lab.noWebgl && !lab.quiet && /webgl/i.test(String(type))) return null;
      var c = real.apply(this, arguments);
      if (c && !lab.quiet && !lab.contexts.some(function (x) { return x.ctx === c; })) {
        lab.contexts.push({ type: String(type), ctx: c, canvas: this });
      }
      return c;
    };
  }
  watch(HTMLCanvasElement.prototype);
  if (window.OffscreenCanvas) watch(OffscreenCanvas.prototype);

  // ── the test song ───────────────────────────────────────────────────────
  // 0-1 s silence | 1-3.5 s quiet | 3.5-5 s build | 5 s drop | 5-12 s loud.
  // 120 bpm: a kick every half second, snare on beats 2 and 4.
  var DROP = 5, BEAT = 0.5;
  var BASS = [55, 55, 65.4, 55, 82.4, 73.4, 65.4, 49];
  var LEAD = [440, 523.3, 659.3, 880, 784, 659.3, 523.3, 587.3, 659.3, 987.8, 880, 659.3, 587.3, 523.3, 493.9, 392];
  var PAD = [220, 261.6, 329.6];
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function binOf(hz) { return 63 * Math.log(hz / 30) / Math.log(16000 / 30); }
  function noise(n) { var s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  function song(t) {
    var s = { quiet: 0, build: 0, loud: 0, kick: 0, snare: 0, hat: 0, bass: 0, lead: 0, pad: 0, bassHz: 55, leadHz: 440, kickAge: 9 };
    if (t < 1) return s;
    if (t < 3.5) s.quiet = Math.min(1, (t - 1) / 0.6);
    else if (t < DROP) s.build = (t - 3.5) / 1.5;
    else s.loud = 1;
    var eighth = Math.floor(t / 0.25 + 1e-6), sixteenth = Math.floor(t / 0.125 + 1e-6);
    var ae = t - eighth * 0.25, as = t - sixteenth * 0.125;
    s.bassHz = BASS[((eighth % 8) + 8) % 8];
    s.leadHz = LEAD[sixteenth % 16];
    if (s.loud) {
      var beat = Math.floor((t - DROP) / BEAT + 1e-6), age = (t - DROP) - beat * BEAT;
      s.kickAge = age;
      s.kick = Math.exp(-age * 12);
      s.snare = beat % 2 === 1 ? Math.exp(-age * 13) : 0;
      s.hat = Math.exp(-ae * 18) * (eighth % 2 ? 1 : 0.6);
      s.bass = 0.6 * Math.exp(-ae * 4) * (1 - 0.65 * s.kick); // ducks under the kick, as in a club mix
      s.lead = 0.6 * Math.exp(-as * 5);
      s.pad = 0.36 * (1 - 0.4 * s.kick);
      if (t < DROP + 0.5) { var boom = Math.exp(-(t - DROP) * 5); s.hat = Math.max(s.hat, boom); s.snare = Math.max(s.snare, boom * 0.7); }
    } else if (s.build > 0) {
      var step = s.build < 0.5 ? 0.25 : 0.125, a = t - Math.floor(t / step + 1e-6) * step;
      s.snare = (0.2 + 0.55 * s.build) * Math.exp(-a * 16);
      s.hat = 0.3 * s.build; s.lead = (0.2 + 0.3 * s.build) * Math.exp(-as * 5);
      s.pad = 0.22 + 0.15 * s.build; s.bass = 0.15 * (1 - s.build);
    } else {
      s.pad = 0.22 * s.quiet; s.lead = 0.24 * s.quiet * Math.exp(-ae * 4);
      s.leadHz = LEAD[(eighth * 2) % 16]; s.hat = 0.1 * s.quiet * Math.exp(-ae * 20); s.bass = 0.14 * s.quiet;
    }
    return s;
  }
  function rawSpectrum(t, s, out) {
    var bBass = binOf(s.bassHz), bLead = binOf(s.leadHz), tick = Math.floor(t * 30);
    for (var i = 0; i < 64; i++) {
      var v = 0, d;
      d = (i - 6) / 10; v += s.kick * 1.3 * Math.exp(-d * d);
      d = (i - 32) / 10; v += s.snare * 0.8 * Math.exp(-d * d);
      if (i > 34) v += s.snare * 0.3 * Math.exp(-(i - 34) / 18);
      d = (i - 54) / 8; v += s.hat * 0.95 * Math.exp(-d * d);
      for (var h = 1; h <= 4; h++) { d = (i - bBass - binOf(30 * h)) / 1.5; v += s.bass * Math.exp(-d * d) / Math.pow(h, 1.2); }
      for (h = 1; h <= 4; h++) { d = (i - bLead - binOf(30 * h)) / 1.2; v += s.lead * Math.exp(-d * d) / Math.pow(h, 0.6); }
      for (h = 0; h < 3; h++) { d = (i - binOf(PAD[h])) / 2.2; v += s.pad * (0.85 + 0.15 * Math.sin(t * 2 + h)) * Math.exp(-d * d); }
      if (s.build) v += 0.35 * s.build * Math.exp(-Math.pow((i - 24 - 34 * s.build) / 5, 2)); // riser
      v += s.loud * (0.07 - i * 0.0006);
      v *= 0.86 + 0.28 * noise(i * 7.3 + tick * 1.7);
      out[i] = clamp01(v);
    }
  }
  function rawWaveform(t, s, side) {
    var out = new Uint8Array(1024), tau = Math.PI * 2;
    for (var k = 0; k < 1024; k++) {
      var u = t + k / 48000, v = 0;
      // The kick's pitch falls from 130 Hz to 50 Hz; this is its integrated phase.
      if (s.kick > 0.01) { var a = s.kickAge + k / 48000; v += s.kick * 0.55 * Math.sin(tau * (50 * a + (80 / 28) * (1 - Math.exp(-a * 28)))); }
      v += s.bass * 0.42 * (Math.sin(tau * s.bassHz * u) + 0.35 * Math.sin(tau * s.bassHz * 2 * u));
      v += s.lead * 0.3 * (Math.sin(tau * s.leadHz * u + side * 0.7) + 0.3 * Math.sin(tau * s.leadHz * 2 * u)) * (1 + side * 0.35);
      for (var p = 0; p < 3; p++) v += s.pad * 0.16 * Math.sin(tau * PAD[p] * (1 + side * 0.002) * u + p + side * (p + 1) * 0.6);
      var n = noise(k * 1.37 + Math.floor(t * 60) * 3.1 + side * 17) * 2 - 1;
      v += n * (s.snare * 0.22 + s.hat * 0.1 + s.build * 0.08);
      out[k] = Math.max(0, Math.min(255, Math.round(128 + v * 118)));
    }
    return out;
  }
  // The app's own smoothing and hit detection (makeSpectrumReader in
  // app/src/components/viz.tsx), so the numbers have the live app's feel.
  var raw = new Float32Array(64), smooth = new Float32Array(64);
  var base = [0, 0, 0], env = [0, 0, 0];
  function read(t, s, dt) {
    rawSpectrum(t, s, raw);
    var k = dt / 0.04, sm = Math.pow(0.55, k), out = new Float32Array(64), sum = [0, 0, 0], cnt = [0, 0, 0];
    for (var i = 0; i < 64; i++) {
      smooth[i] = smooth[i] * sm + raw[i] * (1 - sm);
      out[i] = Math.max(0.04, Math.min(1, smooth[i]));
      var b = i < 21 ? 0 : i < 42 ? 1 : 2; sum[b] += out[i]; cnt[b]++;
    }
    for (var j = 0; j < 3; j++) {
      var m = sum[j] / cnt[j]; sum[j] = m;
      base[j] = base[j] * Math.pow(0.92, k) + m * (1 - Math.pow(0.92, k));
      env[j] = Math.max(env[j] * Math.pow(0.82, k), Math.min(1, Math.max(0, m - base[j] * 1.25) * 4));
    }
    return { spectrum: out, bands: { bass: sum[0], mid: sum[1], treble: sum[2] }, onset: { kick: env[0], snare: env[1], hat: env[2] } };
  }
  function syncGrid() {
    var beats = [], bars = [];
    for (var i = 0; i < 400; i++) beats.push({ start: i * 0.5, duration: 0.5, confidence: 0.8 });
    for (i = 0; i < 100; i++) bars.push({ start: i * 2 + 1, duration: 2, confidence: 0.8 });
    return {
      track_id: 'lab', progress_ms: 30000, fetched_at_ms: EPOCH, playing: true, beats: beats, bars: bars,
      sections: [{ start: 0, duration: 35, loudness: -16, tempo: 120 }, { start: 35, duration: 165, loudness: -5, tempo: 120 }],
    };
  }
  async function cover(theme) {
    var c = document.createElement('canvas'); c.width = c.height = 256;
    lab.quiet = true; var x = c.getContext('2d'); lab.quiet = false;
    var g = x.createLinearGradient(0, 0, 256, 256);
    g.addColorStop(0, theme.palette[4]); g.addColorStop(0.55, theme.accent2); g.addColorStop(1, theme.accent);
    x.fillStyle = g; x.fillRect(0, 0, 256, 256);
    x.fillStyle = theme.palette[3]; x.beginPath(); x.arc(170, 92, 44, 0, 7); x.fill();
    x.fillStyle = theme.palette[4]; x.beginPath(); x.moveTo(0, 256); x.lineTo(84, 118); x.lineTo(150, 204); x.lineTo(196, 156); x.lineTo(256, 256); x.fill();
    return createImageBitmap(c);
  }

  // ── stepping ────────────────────────────────────────────────────────────
  var opt = null, seq = 0;
  function deliver(data) { window.dispatchEvent(new MessageEvent('message', { data: data, source: parent })); }
  lab.time = function () { return nowMs / 1000; };
  lab.init = async function (o) {
    opt = o;
    lab.noWebgl = o.fallback === true;
    deliver({ type: 'init', code: o.code, surface: o.manifest.surface, settings: o.settings || {}, theme: o.theme, size: o.size, dpr: o.dpr });
    if (o.manifest.sync === true) deliver({ type: 'sync', grid: syncGrid() });
    if (o.manifest.art === true && !(o.manifest.permissions || []).length) deliver({ type: 'art', bitmap: await cover(o.theme) });
  };
  lab.step = function (dt, animate) {
    nowMs += dt * 1000;
    var t = nowMs / 1000, s = song(t), r = read(t, s, dt), stereo = opt.manifest.stereo === true;
    var wave = rawWaveform(t, s, 0);
    var sq = 0; for (var i = 0; i < 1024; i++) { var q = (wave[i] - 128) / 128; sq += q * q; }
    runTimers();
    var msg = {
      type: 'frame', seq: ++seq, spectrum: r.spectrum, waveform: wave,
      waveformL: stereo ? rawWaveform(t, s, -1) : undefined, waveformR: stereo ? rawWaveform(t, s, 1) : undefined,
      bands: r.bands, onset: r.onset, level: clamp01(Math.sqrt(sq / 1024) * 2.6), gain: 1,
      dt: dt, size: { width: opt.size.width, height: opt.size.height }, dpr: opt.dpr,
      theme: { accent: opt.theme.accent, accent2: opt.theme.accent2, palette: opt.theme.palette.slice() },
      track: { title: 'Night Signal', artist: 'The Test Pattern', album: 'Reference' },
      playback: { playing: true, position: 30 + t, duration: 200 }, reducedMotion: opt.reducedMotion === true,
    };
    var before = realNow();
    deliver(msg);
    runRafs();
    lab.scriptMs = realNow() - before;
    lab.last = msg;
    if (animate) stepAnimations(dt * 1000);
  };

  // ── making the graphics card finish ─────────────────────────────────────
  var px = new Uint8Array(4), aux = null;
  function drain(gl) {
    var two = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    var target = two ? gl.READ_FRAMEBUFFER : gl.FRAMEBUFFER;
    var fb = gl.getParameter(two ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
    var pack = two ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) : null;
    var readBuf = null;
    if (pack) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(target, null);
    if (two) { readBuf = gl.getParameter(gl.READ_BUFFER); if (readBuf !== gl.BACK) gl.readBuffer(gl.BACK); }
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (two && readBuf !== gl.BACK) gl.readBuffer(readBuf);
    gl.bindFramebuffer(target, fb);
    if (pack) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
  }
  // A 2D canvas has no "finish"; copying it into a texture and reading that back
  // waits for its drawing without pushing the canvas off the graphics card.
  function drain2d(canvas) {
    if (!aux) {
      lab.quiet = true; var gl = document.createElement('canvas').getContext('webgl2'); lab.quiet = false;
      if (!gl) return;
      aux = { gl: gl, fb: gl.createFramebuffer() };
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.bindFramebuffer(gl.FRAMEBUFFER, aux.fb);
    }
    var g = aux.gl;
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, canvas);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, g.TEXTURE_BINDING_2D && g.getParameter(g.TEXTURE_BINDING_2D), 0);
    g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
  }
  lab.finish = function () {
    lab.contexts.forEach(function (c) {
      if (/webgl/.test(c.type)) drain(c.ctx);
      // Only canvases on the page: scratch canvases are drained by whoever draws them.
      else if (c.type === '2d' && c.canvas.isConnected && c.canvas.width && !c.canvas.hidden) drain2d(c.canvas);
    });
  };
  // --reset-at: what a graphics driver reset does to the bundle's contexts.
  lab.loseGraphics = function () {
    var n = 0;
    lab.contexts.forEach(function (c) {
      if (!/webgl/.test(c.type)) return;
      var e = c.ctx.getExtension('WEBGL_lose_context');
      if (e) { c.lose = e; e.loseContext(); n++; }
    });
    return n;
  };
  lab.restoreGraphics = function () {
    var n = 0;
    lab.contexts.forEach(function (c) {
      if (!c.lose) return;
      try { c.lose.restoreContext(); n++; } catch (e) { lab.errors.push('restoreContext: ' + e.message); }
      c.lose = null;
    });
    return n;
  };
  lab.report = function () {
    var kinds = {}, renderer = null, glErrors = 0, webgl2 = false, keeps = true;
    lab.contexts.forEach(function (c) {
      kinds[c.type] = (kinds[c.type] || 0) + 1;
      if (!/webgl/.test(c.type)) return;
      var gl = c.ctx;
      if (c.type === 'webgl2' && gl instanceof WebGL2RenderingContext) webgl2 = true;
      if (c.canvas === viz.canvas && !gl.getContextAttributes().preserveDrawingBuffer) keeps = false;
      if (gl.getError() !== gl.NO_ERROR) glErrors++;
      var info = gl.getExtension('WEBGL_debug_renderer_info');
      renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
    return { kinds: kinds, webgl2: webgl2, renderer: renderer, glErrors: glErrors, preserveDrawingBuffer: keeps, errors: lab.errors.slice() };
  };
})();
