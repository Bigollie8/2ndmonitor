// Scope 2 — a dual-trace phosphor instrument. No external assets.
//// KIT:context
// A REAL WebGL2 context, or null. Needs: nothing.
// Put this at the very top of main.js: the context must be taken before the
// first frame, because the host grabs a 2D context lazily on frame one and a
// canvas can only ever have one kind.
//   gl      the context, or null -> draw your Canvas 2D fallback with f.ctx
//   glLost  true while the context is lost (skip drawing)
//   glGen   bumps when a lost context comes back: rebuild every GPU object
//   glCaps  what this GPU can do (hdr = float render targets)
// Traps handled here:
//   - preserveDrawingBuffer:true, or previews and screenshots capture black;
//   - instanceof against the real constructor, because the node test harness
//     hands back a recording stub for ANY context type;
//   - antialias:false and depth:false on the canvas itself: the scene is drawn
//     into an off-screen target (KIT:post) that owns depth and anti-aliasing.
var gl = null;
var glLost = false;
var glGen = 0;
var glW = 0, glH = 0;
var glCaps = { hdr: false, timer: null, maxSamples: 0, renderer: '' };
// Extensions belong to one life of the context: a restored context starts with
// none enabled, so this runs at start-up AND after every restore, before any
// render target or timer query is made again.
function glReadCaps() {
  glCaps.hdr = !!gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('OES_texture_float_linear');
  glCaps.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  glCaps.maxSamples = gl.getParameter(gl.MAX_SAMPLES) | 0;
}
(function () {
  var c = viz.canvas, g = null;
  try {
    g = c.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: true
    });
  } catch (e) { g = null; }
  if (typeof WebGL2RenderingContext === 'undefined' || !(g instanceof WebGL2RenderingContext)) g = null;
  if (!g) return;
  gl = g;
  glReadCaps();
  if (typeof c.addEventListener === 'function') {
    c.addEventListener('webglcontextlost', function (ev) { ev.preventDefault(); glLost = true; });
    c.addEventListener('webglcontextrestored', function () { glReadCaps(); glLost = false; glGen++; });
  }
})();

// Call first thing in every WebGL frame. The host has already resized the
// canvas (size * dpr), so the drawing buffer is the truth: use glW/glH for
// viewports, never f.size (CSS pixels when the manifest says hidpi).
// Returns false when there is nothing to draw (0x0 tile, lost context).
function glFrame() {
  if (!gl || glLost || gl.isContextLost()) return false;   // the event arrives later than the loss
  glW = gl.drawingBufferWidth | 0;
  glH = gl.drawingBufferHeight | 0;
  return glW > 0 && glH > 0;
}
//// /KIT:context
//// KIT:program
// Compile and link with readable errors. Needs: context.
// glProgram(vs, fs, label, tfVaryings?) -> { prog, u }
//   u.<name> is the location of every active uniform (arrays without "[0]").
//   A uniform the compiler optimised away is simply undefined, and
//   gl.uniform*(undefined, ...) is a silent no-op, so no guards are needed.
// Attributes are bound with "layout(location = N)" in the shader, so one
// vertex array works with any program. The kit convention:
//   0 position   1 normal   2 uv   3 bary/extra   4..7 per-instance data
// Wrap your whole GL set-up in try/catch: a shader that fails on some odd
// driver should drop you to the 2D fallback (see KIT:fallback2d), not to black.
function glShader(type, src, label) {
  var s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    var log = String(gl.getShaderInfoLog(s) || 'unknown error');
    gl.deleteShader(s);
    // Quote the offending source line: "ERROR: 0:37: ..." -> line 37.
    var m = /ERROR:\s*\d+:(\d+)/.exec(log), ctxLine = '';
    if (m) {
      var lines = src.split('\n'), n = parseInt(m[1], 10);
      if (lines[n - 1] !== undefined) ctxLine = '\n  line ' + n + ': ' + lines[n - 1].trim();
    }
    throw new Error((label || 'shader') + (type === gl.VERTEX_SHADER ? ' (vertex)' : ' (fragment)') + ': ' + log.trim() + ctxLine);
  }
  return s;
}

function glProgram(vsSrc, fsSrc, label, tfVaryings) {
  var vs = glShader(gl.VERTEX_SHADER, vsSrc, label);
  var fs = glShader(gl.FRAGMENT_SHADER, fsSrc, label);
  var p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  if (tfVaryings) gl.transformFeedbackVaryings(p, tfVaryings, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    var log = String(gl.getProgramInfoLog(p) || 'unknown error');
    gl.deleteProgram(p);
    throw new Error((label || 'program') + ' (link): ' + log.trim());
  }
  var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (var i = 0; i < n; i++) {
    var info = gl.getActiveUniform(p, i);
    if (!info) continue;
    var name = info.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, info.name);
  }
  return { prog: p, u: u };
}

// A full-screen triangle with no buffers at all: bind glEmptyVao() and call
// gl.drawArrays(gl.TRIANGLES, 0, 3). vUv runs 0..1 across the target.
var GLSL_FULLSCREEN_VS = [
  '#version 300 es',
  'out vec2 vUv;',
  'void main(){',
  '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));',
  '  vUv = p;',
  '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);',
  '}'
].join('\n');
var glEmptyVaoObj = null, glEmptyVaoGen = -1;
function glEmptyVao() {
  if (!glEmptyVaoObj || glEmptyVaoGen !== glGen) { glEmptyVaoObj = gl.createVertexArray(); glEmptyVaoGen = glGen; }
  return glEmptyVaoObj;
}
function glDrawFullscreen() {
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
//// /KIT:program
//// KIT:colour
// Theme colours as LINEAR rgb, with safe derived shades. Needs: nothing
// (colRamp needs context + buffers).
// Call colTheme(f.theme) once per frame, then read colT.*: Float32Array(3)
// each, linear, ready for gl.uniform3fv. The theme follows the album cover and
// cross-fades for about a second on a song change, so never cache the strings
// yourself: colTheme() re-parses only when one changed (colT.changed).
//   colT.accent, colT.accent2     the two main colours, lifted if too dark to see
//   colT.main .. colT.highlight   the palette's four colours (derived if absent)
//   colT.bg                       near-black background, capped so it stays dark
//   colT.hot                      a near-white tint of the accent for the hottest pixels
// Rules: never hard-code a hue. Build everything from these with colMix,
// colScale and colSat. Dark and near-grey palettes are real: tell things apart
// by BRIGHTNESS as well as hue, and give emissive things an HDR multiplier
// instead of assuming the colour itself is bright.
function colLin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function colHexDigit(code) {
  return code >= 48 && code <= 57 ? code - 48 : code >= 97 && code <= 102 ? code - 87 : code >= 65 && code <= 70 ? code - 55 : -1;
}
// '#rgb', '#rrggbb' or '#rrggbbaa' -> linear rgb in out[0..2]. Leaves `out`
// untouched (and returns false) for anything else.
function colHex(hex, out) {
  if (typeof hex !== 'string' || hex.charCodeAt(0) !== 35) return false;
  var n = hex.length, r, g, b;
  if (n === 4) {
    r = colHexDigit(hex.charCodeAt(1)) * 17; g = colHexDigit(hex.charCodeAt(2)) * 17; b = colHexDigit(hex.charCodeAt(3)) * 17;
  } else if (n === 7 || n === 9) {
    r = colHexDigit(hex.charCodeAt(1)) * 16 + colHexDigit(hex.charCodeAt(2));
    g = colHexDigit(hex.charCodeAt(3)) * 16 + colHexDigit(hex.charCodeAt(4));
    b = colHexDigit(hex.charCodeAt(5)) * 16 + colHexDigit(hex.charCodeAt(6));
  } else return false;
  if (r < 0 || g < 0 || b < 0) return false;
  out[0] = colLin(r / 255); out[1] = colLin(g / 255); out[2] = colLin(b / 255);
  return true;
}
function colLuma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function colMix(o, a, b, t) { o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t; return o; }
function colScale(o, a, k) { o[0] = a[0] * k; o[1] = a[1] * k; o[2] = a[2] * k; return o; }
// s = 0 grey, 1 unchanged, > 1 more vivid.
function colSat(o, a, s) {
  var l = colLuma(a);
  o[0] = Math.max(0, l + (a[0] - l) * s); o[1] = Math.max(0, l + (a[1] - l) * s); o[2] = Math.max(0, l + (a[2] - l) * s);
  return o;
}
// Raise a colour to at least `minLuma` (linear) keeping its hue: for colours
// that must be VISIBLE on a dark tile. A pure black input becomes grey.
function colLift(c, minLuma) {
  var l = colLuma(c);
  if (l >= minLuma) return c;
  if (l < 1e-4) { c[0] = c[1] = c[2] = minLuma; return c; }
  var k = minLuma / l;
  c[0] *= k; c[1] *= k; c[2] *= k;
  // A saturated dark blue cannot reach the target by scaling alone: add grey.
  var m = Math.max(c[0], c[1], c[2]);
  if (m > 1) { var t = (m - 1) / (m - minLuma + 1e-6); c[0] += (minLuma - c[0]) * t; c[1] += (minLuma - c[1]) * t; c[2] += (minLuma - c[2]) * t; }
  return c;
}
// Lower a colour to at most `maxLuma`: for backgrounds that must stay dark.
function colCap(c, maxLuma) {
  var l = colLuma(c);
  if (l > maxLuma) { var k = maxLuma / l; c[0] *= k; c[1] *= k; c[2] *= k; }
  return c;
}
var colWhite = [1, 1, 1];
var colT = {
  accent: new Float32Array(3), accent2: new Float32Array(3),
  main: new Float32Array(3), contrast: new Float32Array(3), support: new Float32Array(3), highlight: new Float32Array(3),
  bg: new Float32Array(3), hot: new Float32Array(3),
  changed: true, k0: '', k1: '', k2: '', k3: '', k4: '', k5: '', k6: ''
};
function colTheme(theme) {
  var t = theme || {}, p = t.palette, has = p && p.length >= 5;
  var a = t.accent || '#7c8cdc', b = t.accent2 || '#dc7c8c';
  var p0 = has ? p[0] : '', p1 = has ? p[1] : '', p2 = has ? p[2] : '', p3 = has ? p[3] : '', p4 = has ? p[4] : '';
  colT.changed = !(a === colT.k0 && b === colT.k1 && p0 === colT.k2 && p1 === colT.k3 && p2 === colT.k4 && p3 === colT.k5 && p4 === colT.k6);
  if (!colT.changed) return colT;
  colT.k0 = a; colT.k1 = b; colT.k2 = p0; colT.k3 = p1; colT.k4 = p2; colT.k5 = p3; colT.k6 = p4;
  if (!colHex(a, colT.accent)) colHex('#7c8cdc', colT.accent);
  if (!colHex(b, colT.accent2)) colHex('#dc7c8c', colT.accent2);
  colLift(colT.accent, 0.1); colLift(colT.accent2, 0.1);
  if (!has || !colHex(p0, colT.main)) colT.main.set(colT.accent);
  if (!has || !colHex(p1, colT.contrast)) colT.contrast.set(colT.accent2);
  if (!has || !colHex(p2, colT.support)) colMix(colT.support, colT.accent, colT.accent2, 0.5);
  if (!has || !colHex(p3, colT.highlight)) { colMix(colT.highlight, colT.accent, colT.accent2, 0.25); colMix(colT.highlight, colT.highlight, colWhite, 0.45); }
  if (!has || !colHex(p4, colT.bg)) colScale(colT.bg, colT.accent, 0.05);
  colLift(colT.main, 0.08); colLift(colT.contrast, 0.08); colLift(colT.support, 0.05); colLift(colT.highlight, 0.2);
  colCap(colT.bg, 0.012);
  colMix(colT.hot, colT.accent, colWhite, 0.7);
  return colT;
}
// A 256-wide gradient texture from a list of linear colours, sampled in GLSL
// with texture(uRamp, vec2(t, 0.5)).rgb (comes back linear). Rebuild it only
// on frames where colT.changed is true.
var colRampBytes = new Uint8Array(256 * 4);
function colRamp(tex, stops) {
  if (!tex) tex = glDataTex(256, 1, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
  var n = stops.length - 1;
  for (var i = 0; i < 256; i++) {
    var x = i / 255 * n, k = Math.min(n - 1, x | 0), f = x - k, a = stops[k], b = stops[k + 1];
    for (var c = 0; c < 3; c++) {
      var v = a[c] + (b[c] - a[c]) * f;
      v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
      colRampBytes[i * 4 + c] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
    }
    colRampBytes[i * 4 + 3] = 255;
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, colRampBytes);
  return tex;
}
//// /KIT:colour
//// KIT:governor
// Watches what a frame really costs and lowers quality before it stutters.
// Needs: context.
//   var gov = govNew({ budgetMs: 9 });
//   each frame:  govBegin(gov);  ...draw everything...  govEnd(gov, dt);
//   read:  gov.scale  internal resolution factor (1 -> 0.5): pass
//                     glW * gov.scale to postResize()
//          gov.level  0 (full) .. 4: pick particle counts, MSAA and ray-march
//                     steps from it, e.g. COUNTS[gov.level]
// With the GPU timer extension it measures true GPU time, so a host that caps
// the frame rate on purpose (Battery mode, 30 fps) is not mistaken for a slow
// GPU. Without it, it falls back to frame-time probing: lower one step, and
// if that did not make frames arrive any sooner, put it back and stop trying
// for a while. It drops quality fast and restores it slowly, so it never
// "pumps". budgetMs is GPU time for YOUR drawing: 9 ms leaves room in a 16.7 ms
// frame for the rest of the dashboard.
// host hint v1: the host may set viz.perf = { budgetMs, minLevel }. budgetMs > 0
// tightens the budget (it never loosens yours); minLevel is the best quality
// step allowed. The governor answers in viz.stats = { gpuMs, level, scale }.
function govNew(o) {
  o = o || {};
  return {
    budget: o.budgetMs || 9, steps: o.steps || [1, 0.85, 0.72, 0.6, 0.5], step: 0, scale: 1, level: 0,
    ms: 0, n: 0, q: null, gen: -1, state: 0,
    over: 0, under: 0, dtMs: 16.7, probe: 0, probeMs: 0, lock: 0, backoff: 20, upWait: 20, sinceUp: 1e9,
    cap: 0, floor: 0, stats: { gpuMs: 0, level: 0, scale: 1 }      // host hint: budget in force, best step allowed, report
  };
}
function govHost(g) {
  // Read what the host allows. No hint, or a nonsense one, changes nothing.
  var p = typeof viz !== 'undefined' && viz && viz.perf;
  var b = p ? p.budgetMs : 0, f = p ? p.minLevel : 0, last = g.steps.length - 1;
  g.cap = typeof b === 'number' && isFinite(b) && b > 0 ? Math.min(g.budget, b) : g.budget;
  g.floor = typeof f === 'number' && isFinite(f) && f > 0 ? Math.min(Math.ceil(f), last) : 0;
  if (g.step < g.floor) {
    var s = g.scale;
    govSet(g, g.floor);
    g.ms *= (g.scale * g.scale) / (s * s);
    g.probe = 0;                               // the step moved under the probe: its answer means nothing now
  }
}
function govReport(g) {
  var s = g.stats;
  s.gpuMs = glCaps.timer && g.n && isFinite(g.ms) ? g.ms : 0;
  s.level = g.level;
  s.scale = g.scale;
  if (typeof viz === 'undefined' || !viz) return;
  try { if (viz.stats !== s) viz.stats = s; } catch (e) { /* an older host: viz is frozen */ }
}
function govSet(g, step) {
  g.step = step < 0 ? 0 : step > g.steps.length - 1 ? g.steps.length - 1 : step;
  g.scale = g.steps[g.step];
  g.level = g.step;
  g.over = g.under = 0;
}
function govBegin(g) {
  var ext = glCaps.timer;
  if (g.gen !== glGen) {
    // First frame, or a new context: the old query died with the old one, and
    // so did its timings. Keep the quality step, measure again from nothing.
    g.gen = glGen; g.q = null; g.state = 0; g.ms = 0; g.n = 0;
    g.over = g.under = 0; g.probe = 0; g.dtMs = 16.7;
  }
  if (!ext || g.state !== 0) return;
  if (!g.q) g.q = gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT, g.q);
  g.state = 1;
}
function govEnd(g, dt) {
  govTick(g, dt);
  if (g.floor > 0 && g.step <= g.floor) g.under = 0;               // held by the host: time served here does not count towards a step up
  govReport(g);
}
function govTick(g, dt) {
  var ext = glCaps.timer;
  if (ext && g.state === 1) { gl.endQuery(ext.TIME_ELAPSED_EXT); g.state = 2; }
  else if (ext && g.state === 2) {
    if (gl.getQueryParameter(g.q, gl.QUERY_RESULT_AVAILABLE)) {
      var disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      if (!disjoint) {
        var ms = gl.getQueryParameter(g.q, gl.QUERY_RESULT) / 1e6;
        g.ms = g.n ? g.ms + (ms - g.ms) * 0.25 : ms;
        g.n++;
      }
      g.state = 0;
    }
  }
  govHost(g);
  if (dt > 0.2) return;                        // a stall (tab switch), not a slow frame
  g.sinceUp += dt;
  if (ext && g.n > 3) {
    // Measured GPU time.
    if (g.ms > g.cap) { g.over += dt; g.under = 0; } else if (g.ms < g.cap * 0.5) { g.under += dt; g.over = 0; } else { g.over = g.under = 0; }
    if (g.over > 0.5 && g.step < g.steps.length - 1) {
      var s0 = g.scale;
      if (g.sinceUp < 10) g.upWait = Math.min(g.upWait * 2, 320);   // we raised it too eagerly: wait longer next time
      govSet(g, g.step + 1);
      g.ms *= (g.scale * g.scale) / (s0 * s0);                       // expected saving, so one spike does not cascade
    } else if (g.under > g.upWait / 4 && g.step > g.floor) {
      var s1 = g.scale;
      govSet(g, g.step - 1);
      g.ms *= (g.scale * g.scale) / (s1 * s1);
      g.sinceUp = 0;
    }
    return;
  }
  // No timer: probe with frame time.
  g.dtMs += (dt * 1000 - g.dtMs) * 0.08;
  if (g.lock > 0) { g.lock -= dt; return; }
  if (g.probe > 0) {
    g.probe -= dt;
    if (g.probe <= 0) {
      if (g.dtMs > g.probeMs * 0.9) {          // lowering did not help: the host is pacing us
        govSet(g, Math.max(g.step - 1, g.floor));
        g.lock = g.backoff; g.backoff = Math.min(g.backoff * 2, 300);
      } else g.backoff = 20;
    }
    return;
  }
  if (g.dtMs > 21) { g.over += dt; g.under = 0; } else if (g.dtMs < 18) { g.under += dt; g.over = 0; }
  if (g.over > 1 && g.step < g.steps.length - 1) {
    if (g.sinceUp < 10) g.upWait = Math.min(g.upWait * 2, 320);
    g.probeMs = g.dtMs; g.probe = 1.5;
    govSet(g, g.step + 1);
  } else if (g.under > g.upWait && g.step > g.floor) {
    govSet(g, g.step - 1);
    g.sinceUp = 0;
  }
}
//// /KIT:governor
//// KIT:fallback2d
// A 2D context for the fallback path, whatever happened. Needs: nothing.
// Normally f.ctx is the answer. But once main.js has taken a WebGL context,
// f.ctx is null forever, so if GL set-up then FAILS (a shader that will not
// compile on some driver) there is nothing to draw on. fallbackCtx(f) covers
// that case with a canvas laid over the tile. Use it like this:
//   var ctx = fallbackCtx(f); if (!ctx) return;   // then draw with f.size
// Always write the fallback so it is correct on its own: the node tests run
// ONLY this path, with a recording stub for ctx, a theme that has no palette,
// and frames that carry no pixelSize, dpr or reducedMotion.
var fb2 = { canvas: null, ctx: null };
function fallbackCtx(f) {
  if (f.ctx) return f.ctx;
  if (typeof document === 'undefined' || !document.body || !document.createElement) return null;
  var dpr = f.dpr || 1, w = Math.round(f.size.width * dpr), h = Math.round(f.size.height * dpr);
  if (!fb2.canvas) {
    var c = document.createElement('canvas');
    if (!c || !c.getContext || !c.style) return null;
    c.style.position = 'fixed'; c.style.left = '0'; c.style.top = '0';
    c.style.width = '100%'; c.style.height = '100%'; c.style.pointerEvents = 'none';
    document.body.appendChild(c);
    fb2.canvas = c;
    fb2.ctx = c.getContext('2d');
  }
  if (!fb2.ctx) return null;
  if (fb2.canvas.width !== w) fb2.canvas.width = w;
  if (fb2.canvas.height !== h) fb2.canvas.height = h;
  fb2.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return fb2.ctx;
}
//// /KIT:fallback2d


// Two channels share a fixed, honest display gain. CH1 is never normalised:
// the height of the line is the actual byte amplitude, with a subtle kick lift.
var S = { time: 0, carrier: 0, bass: 0, mid: 0, treble: 0, level: 0,
  kick: 0, snare: 0, hat: 0, trigger: 0, locked: false, small: false, reduced: false,
  snarePrevious: 0, flyback: 1, flybackPower: 0, reference: false };
var local = { bass: 0, mid: 0, treble: 0 };
var points = new Float32Array(1024 * 4); // 512 live + 512 interpolated carrier segments
var ch1 = new Float32Array(513), ch2 = new Float32Array(129);
var carrierCurve = new Float32Array(513);
var triggerLow = new Float32Array(1024), triggerTemp = new Float32Array(1024);
var triggerPrefix = new Float32Array(1025), triggerReference = new Float32Array(64);
var G = null, builtGen = -1, failed = false;
var gov = govNew({ budgetMs: 7 });
var phosphor = new Float32Array(3), secondary = new Float32Array(3);
function smooth(v, target, dt, attack, release) {
  return v + (target - v) * (1 - Math.exp(-dt / (target > v ? attack : release)));
}
function localBands(bins) {
  var a = 0, b = 0, c = 0;
  for (var i = 0; i < 128; i++) {
    var v = bins[i] || 0;
    if (i < 43) a += v; else if (i < 85) b += v; else c += v;
  }
  local.bass = a / 43; local.mid = b / 42; local.treble = c / 43;
}
function findTrigger(wave) {
  if (!wave || wave.length < 1024) { S.reference = false; return -1; }
  // Two symmetric 25-sample box filters form a zero-phase triangular filter.
  // Only the trigger sees this copy: the beam always draws the raw samples.
  for (var pass = 0; pass < 2; pass++) {
    triggerPrefix[0] = 0;
    for (var i = 0; i < 1024; i++) triggerPrefix[i + 1] = triggerPrefix[i] + (pass ? triggerTemp[i] : wave[i] - 128);
    for (var j = 0; j < 1024; j++) {
      var lo = Math.max(0, j - 12), hi = Math.min(1024, j + 13);
      var value = (triggerPrefix[hi] - triggerPrefix[lo]) / (hi - lo);
      if (pass) triggerLow[j] = value; else triggerTemp[j] = value;
    }
  }
  var peak = 0;
  for (var k = 0; k < 1024; k++) peak = Math.max(peak, Math.abs(triggerLow[k]));
  var hysteresis = Math.max(2.5, peak * .28), armed = false, best = -1, bestScore = -Infinity;
  for (var n = 0; n < 511; n++) {
    if (triggerLow[n] < -hysteresis) armed = true;
    if (!armed || triggerLow[n] > 0 || triggerLow[n + 1] <= 0) continue;
    armed = false;
    var crossing = n - triggerLow[n] / (triggerLow[n + 1] - triggerLow[n]);
    // Reject a zero crossing that immediately turns back before reaching
    // the positive hysteresis rail. A small ripple cannot assert a lock.
    var confirmed = false;
    for (var ahead = n + 1; ahead < Math.min(1024, n + 129); ahead++) {
      if (triggerLow[ahead] >= hysteresis) { confirmed = true; break; }
      if (triggerLow[ahead] < 0) break;
    }
    if (!confirmed) continue;
    var dot = 0, power = 0, referencePower = 0;
    for (var s = 0; s < 64; s++) {
      var pos = crossing + s * 8, index = pos | 0, f = pos - index;
      var v = triggerLow[index] * (1 - f) + triggerLow[index + 1] * f;
      dot += v * triggerReference[s]; power += v * v;
      referencePower += triggerReference[s] * triggerReference[s];
    }
    var score = S.reference ? dot / Math.sqrt(Math.max(1, power * referencePower)) : -crossing / 1024;
    if (score > bestScore) { bestScore = score; best = crossing; }
  }
  if (best >= 0) {
    for (var r = 0; r < 64; r++) {
      var x = best + r * 8, ix = x | 0, fraction = x - ix;
      triggerReference[r] = triggerLow[ix] * (1 - fraction) + triggerLow[ix + 1] * fraction;
    }
    S.reference = true;
  } else if (peak < hysteresis) S.reference = false;
  return best;
}
function step(f, dt) {
  var b = f.bands, o = f.onset;
  S.reduced = !!f.reducedMotion;
  S.small = f.size.height < 160;
  S.time += dt; S.carrier += 3.6 * dt * (S.reduced ? 0.5 : 1);
  S.bass = smooth(S.bass, b ? b.bass : 0, dt, .04, .3);
  S.mid = smooth(S.mid, b ? b.mid : 0, dt, .06, .3);
  S.treble = smooth(S.treble, b ? b.treble : 0, dt, .03, .22);
  S.level = smooth(S.level, f.level || 0, dt, .07, .3);
  S.kick = smooth(S.kick, S.reduced ? 0 : (o ? o.kick : 0), dt, .015, .16);
  S.snare = smooth(S.snare, S.reduced ? 0 : (o ? o.snare : 0), dt, .02, .18);
  S.hat = smooth(S.hat, S.reduced ? 0 : (o ? o.hat : 0), dt, .02, .13);
  var snare = o ? o.snare : 0;
  S.flyback = Math.min(1, S.flyback + dt / .48);
  if (!S.reduced && snare > .12 && snare - S.snarePrevious > .06 && S.flyback > .55) {
    S.flyback = 0; S.flybackPower = Math.min(1, snare * 1.6);
  }
  S.snarePrevious = snare;
  if (S.reduced) { S.flyback = 1; S.flybackPower = 0; S.hat = 0; S.kick = 0; S.snare = 0; }
  var wave = f.waveform, trigger = findTrigger(wave);
  S.locked = trigger >= 0;
  if (S.locked) S.trigger = trigger;
  var bins = viz.bins(128); localBands(bins);
  var overall = (local.bass + local.mid + local.treble) / 3;
  // .44 centre and .42 gain leave headroom even for full-scale input + kick.
  var base = S.small ? .5 : .44;
  for (var j = 0; j <= 512; j++) {
    var pos = j + S.trigger, n = pos | 0, frac = pos - n;
    var sample = wave && wave.length >= 1024 ? (wave[n] * (1 - frac) + wave[Math.min(1023, n + 1)] * frac - 128) / 128 : 0;
    ch1[j] = base - sample * (S.small ? .46 : .42) * (1 + .04 * S.kick);
    if (j) {
      var p = (j - 1) * 4;
      points[p] = (j - 1) / 512; points[p + 1] = ch1[j - 1];
      points[p + 2] = j / 512; points[p + 3] = ch1[j];
    }
  }
  for (var k = 0; k <= 128; k++) {
    var u = k / 128;
    // Original N=128 local bands and carrier math, scaled into a second lane.
    var legacy = ((bins[Math.min(127, k)] || 0) - .5) * (.18 + overall * .28) * 1.4
      + Math.sin(u * Math.PI * 8 + S.carrier) * .05
      + Math.sin(u * Math.PI * 24 + S.carrier * 2.3) * .025;
    ch2[k] = .82 + legacy * .56;
  }
  // Catmull-Rom passes through the original 128-bin values without changing
  // their carrier maths; four subdivisions remove the visible polygon bends.
  for (var m = 0; m <= 512; m++) {
    var at = m * .25, a = Math.min(127, at | 0), t = at - a;
    var p0 = ch2[Math.max(0, a - 1)], p1 = ch2[a], p2 = ch2[a + 1], p3 = ch2[Math.min(128, a + 2)];
    carrierCurve[m] = .5 * ((2*p1) + (-p0+p2)*t + (2*p0-5*p1+4*p2-p3)*t*t + (-p0+3*p1-3*p2+p3)*t*t*t);
    if (m) {
      var q = (512 + m - 1) * 4;
      points[q] = (m - 1) / 512; points[q + 1] = carrierCurve[m - 1];
      points[q + 2] = m / 512; points[q + 3] = carrierCurve[m];
    }
  }
}

// Quads are generated in the vertex shader from preallocated segment endpoints.
// The fragment shader integrates an antialiased beam footprint in pixel space.
var VS_BEAM = `#version 300 es
precision highp float;
layout(location=0) in vec4 aSegment;
uniform vec2 uSize;
uniform float uSpot;
out vec2 vPixel;
flat out vec2 vA;
flat out vec2 vB;
flat out float vChannel;
void main(){
  vec2 a=aSegment.xy*uSize, b=aSegment.zw*uSize;
  vec2 dir=normalize(b-a+vec2(.0001,0)), norm=vec2(-dir.y,dir.x);
  int k=gl_VertexID;
  float endp=(k==1||k==2||k==4)?1.:0.;
  float side=(k==2||k==4||k==5)?1.:-1.;
  vec2 p=mix(a,b,endp)+dir*(endp*2.-1.)*uSpot*3.+norm*side*uSpot*3.;
  vPixel=p; vA=a; vB=b; vChannel=gl_InstanceID<512?0.:1.;
  vec2 uv=p/uSize;
  gl_Position=vec4(uv.x*2.-1.,1.-uv.y*2.,0,1);
}`;
var FS_BEAM = `#version 300 es
precision highp float;
in vec2 vPixel;
flat in vec2 vA;
flat in vec2 vB;
flat in float vChannel;
uniform float uSpot;
uniform float uPower;
out vec4 outColor;
void main(){
 vec2 ab=vB-vA;
 float t=clamp(dot(vPixel-vA,ab)/max(dot(ab,ab),.001),0.,1.);
 float d=length(vPixel-(vA+t*ab));
 float speed=length(ab)/max(abs(ab.x),.01);
 float power=mix(1.,.35,vChannel)*mix(.5,1.,1./sqrt(speed));
 float beam=exp(-d*d/(uSpot*uSpot))*.95*power*uPower;
 outColor=vec4(beam*(1.-vChannel),beam*vChannel,0,0);
}`;
var FS_DECAY = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uBeam;
uniform sampler2D uPrevious;
uniform vec2 uDecay;
out vec4 outColor;
void main(){
 vec2 beam=texture(uBeam,vUv).rg;
 vec4 previous=texture(uPrevious,vUv);
 outColor=vec4(previous.rg*uDecay.x+beam*(1.-uDecay.x),
               previous.ba*uDecay.y+beam*(1.-uDecay.y));
}`;
var FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uInput;
uniform vec2 uStep;
out vec4 outColor;
void main(){
 outColor=texture(uInput,vUv)*.227027;
 outColor+=(texture(uInput,vUv+uStep*1.384615)+texture(uInput,vUv-uStep*1.384615))*.316216;
 outColor+=(texture(uInput,vUv+uStep*3.230769)+texture(uInput,vUv-uStep*3.230769))*.070270;
}`;
var FS_GLASS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uBeam;
uniform sampler2D uHistory;
uniform sampler2D uBloom;
uniform sampler2D uLabels;
uniform vec2 uSize;
uniform vec3 uPhosphor;
uniform vec3 uSecondary;
uniform vec3 uBg;
uniform vec4 uAudio;
uniform vec4 uState;
uniform vec2 uFlyback;
uniform float uTime;
out vec4 outColor;
float roundBox(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return min(max(q.x,q.y),0.)+length(max(q,0.))-r;}
float line(float p,float width){return 1.-smoothstep(width,width+1.,abs(p));}
float gridLine(float p,float cells,float px){float v=p*cells;return 1.-smoothstep(.35,1.15,abs(v-floor(v+.5))*px/cells);}
void main(){
 vec2 uv=vec2(vUv.x,1.-vUv.y), pixel=uv*uSize;
 float unit=min(uSize.x,uSize.y);
 vec2 margin=vec2(max(12.,unit*.043),max(19.,unit*.09));
 vec2 halfSize=uSize*.5-margin;
 float radius=unit*.045;
 vec2 centered=pixel-uSize*.5;
 float sd=roundBox(centered,halfSize,radius);
 float glass=1.-smoothstep(-.8,1.,sd);
 vec2 q=centered/halfSize;
 vec2 curved=q*(1.+.025*vec2(q.y*q.y,q.x*q.x));
 vec2 p=curved*.5+.5;
 vec2 t=vec2(p.x,1.-p.y);
 // Deep graphite frame, a fine machined lip, then the dark inner seal.
 float metal=.002+.003*(1.-uv.y);
 vec3 c=vec3(metal)+uBg*.22;
 float lipLight=mix(.035,.006,smoothstep(-.65,.65,q.y));
 c+=vec3(lipLight)*exp(-pow((sd-5.)/1.4,2.));
 c+=uPhosphor*.006*exp(-pow((sd-3.)/4.,2.));
 c*=1.-.55*exp(-pow((sd-1.5)/1.4,2.));
 vec2 b=texture(uBeam,t).rg;
 vec4 history=texture(uHistory,t);
 vec4 bloom=texture(uBloom,t);
 c+=(uPhosphor*(bloom.r+bloom.b)+uSecondary*(bloom.g+bloom.a))*.5*exp(-pow((sd-3.)/7.,2.));
 float vignette=pow(max(0.,1.-dot(q*.55,q*.55)),.7);
 float edge=1.-exp(-max(-sd,0.)/13.);
 vec3 tint=mix(uPhosphor,uSecondary,.22);
 vec3 screen=(vec3(.00045)+uBg*.09+uPhosphor*(.001+.002*vignette));
 // Ten major divisions, five tick marks per division, and etched dots.
 vec2 divisions=uSize.x<uSize.y?vec2(8,10):vec2(10,8);
 vec2 inner=halfSize*2.;
 float major=max(gridLine(p.x,divisions.x,inner.x),gridLine(p.y,divisions.y,inner.y));
 vec2 dots=abs(fract(p*divisions*5.+.5)-.5)*inner/(divisions*5.);
 float dotGrid=1.-smoothstep(.35,.95,length(dots));
 float centerX=line((p.x-.5)*inner.x,.5), centerY=line((p.y-.5)*inner.y,.5);
 float ticksX=gridLine(p.x,divisions.x*5.,inner.x)*line((p.y-.5)*inner.y,3.);
 float ticksY=gridLine(p.y,divisions.y*5.,inner.y)*line((p.x-.5)*inner.x,3.);
 float graticule=major*.022+dotGrid*.006+(centerX+centerY)*.024+(ticksX+ticksY)*.05;
 float nearby=min(1.,(bloom.r+bloom.g+bloom.b+bloom.a)*3.);
 float sweep=exp(-pow((p.x-uFlyback.x)/.035,2.))*sin(uFlyback.x*3.141593)*uFlyback.y;
 screen+=mix(uPhosphor,vec3(.4),.35)*graticule*(.85+uAudio.w*.9+nearby*2.+sweep*5.);
 screen+=uPhosphor*sweep*.008;
 // Two physically timed phosphors. Current beam stays white-hot and focused;
 // older deposits shift toward the second theme colour and diffuse in glass.
 vec2 fast=history.rg, slow=history.ba;
 vec3 energy=uPhosphor*(b.r*2.5+fast.r*1.0)+uSecondary*(b.g*2.2+fast.g*.9);
 energy+=tint*slow.r*1.8+uSecondary*slow.g*2.1;
 energy+=mix(uPhosphor,vec3(1),.64)*pow(b.r,2.)*1.2;
 energy+=(uPhosphor*bloom.r+uSecondary*bloom.g)*(1.4+uAudio.x*2.5);
 energy+=(tint*bloom.b+uSecondary*bloom.a)*3.5;
 screen+=energy;
 // A restrained window edge, without a broad grey patch over the phosphor.
 vec2 window=vec2(q.x+.54,(q.y+.78)+q.x*.12);
 float reflection=(1.-smoothstep(.19,.195,abs(window.x)))*(1.-smoothstep(.065,.071,abs(window.y)));
 screen+=vec3(.0012)*reflection;
 screen*=mix(.25,1.,vignette)*edge;
 c=mix(c,screen,glass);
 // Engraved channel pointers, source indicators and a tiny trigger lamp.
 float ch1=uState.w>.5?.5:.44;
 float pointerX=p.x*inner.x;
 float arrow1=(1.-smoothstep(-.5,.5,abs((p.y-ch1)*inner.y)-(2.-pointerX)*.65))*step(-7.,pointerX)*step(pointerX,2.);
 float arrow2=(1.-smoothstep(-.5,.5,abs((p.y-.82)*inner.y)-(2.-pointerX)*.65))*step(-7.,pointerX)*step(pointerX,2.)*(1.-uState.w);
 c+=uPhosphor*arrow1*.35+uSecondary*arrow2*.26;
 vec2 lamp=(uv-vec2(.945,.045))*uSize;
 float lampLight=exp(-dot(lamp,lamp)/8.);
 c+=uPhosphor*lampLight*(.018+uState.x*(.5+uState.y*.2));
 vec4 label=texture(uLabels,uv);
 c+=label.rgb*label.a*.32;
 float noise=fract(sin(dot(floor(pixel),vec2(12.9898,78.233))+floor(uTime*24.)) * 43758.5453)-.5;
 float lit=min(1.,b.r+b.g+history.r+history.g+history.b+history.a);
 float sparkle=pow(max(0.,noise*2.),8.)*uState.z*lit;
 c+=noise*.0004*glass;
 c+=mix(uPhosphor,vec3(1),.6)*sparkle*.6*glass;
 c=vec3(1.)-exp(-max(c,vec3(0))*1.5);
 c=pow(c,vec3(1./2.2));
 outColor=vec4(c,1);
}`;

function target() { return { tex: null, fbo: null, w: 0, h: 0 }; }
function resizeTarget(rt,w,h) {
  if(rt.w===w && rt.h===h) return;
  if(rt.tex) gl.deleteTexture(rt.tex);
  if(rt.fbo) gl.deleteFramebuffer(rt.fbo);
  rt.w=w;rt.h=h;
  rt.tex=gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,rt.tex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,glCaps.hdr?gl.RGBA16F:gl.RGBA8,w,h,0,gl.RGBA,glCaps.hdr?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null);
  rt.fbo=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,rt.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,rt.tex,0);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw new Error('Scope phosphor target incomplete');
  gl.viewport(0,0,w,h);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
}
function bindTarget(rt) {
  gl.bindFramebuffer(gl.FRAMEBUFFER,rt?rt.fbo:null);
  gl.viewport(0,0,rt?rt.w:glW,rt?rt.h:glH);
}
function textureAt(p,name,tex,unit) {
  gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,tex);gl.uniform1i(p.u[name],unit);
}
function labels(g,w,h,dpr) {
  if(g.labelW===w && g.labelH===h && g.labelSmall===S.small && g.labelDpr===dpr) return;
  g.labelW=w;g.labelH=h;g.labelSmall=S.small;g.labelDpr=dpr;
  var canvas=g.labelCanvas; canvas.width=w;canvas.height=h;
  var c=canvas.getContext('2d');
  c.setTransform(dpr,0,0,dpr,0,0);w/=dpr;h/=dpr;
  var unit=Math.min(w,h), fs=Math.max(9,Math.min(15,unit*.022));
  c.clearRect(0,0,w,h);c.fillStyle='#b6c2c0';
  c.font='500 '+fs+'px Consolas, monospace';c.textBaseline='middle';
  c.fillText('OSCILLOSCOPE',w*.052,h*.045);
  if(w>h*1.15) { c.fillStyle='#63706f';c.fillText('/  DUAL PHOSPHOR',w*.052+fs*8.1,h*.045); }
  c.textAlign='right';c.fillStyle='#8a9c98';
  if(w>450) c.fillText('TRIGGER',w*.923,h*.045);
  c.textAlign='left';c.fillStyle='#819b92';
  if(!S.small){
    c.font='500 '+Math.max(9,fs*.8)+'px Consolas, monospace';
    c.fillText('01  LIVE WAVEFORM',w*.075,h*.15);
    c.fillStyle='#727b8c';c.fillText('02  SPECTRAL CARRIER',w*.075,h*.875);
    c.fillStyle='#76817e';c.fillText('AUDIO IN',w*.052,h*.955);
    c.textAlign='right';c.fillText('PERSISTENCE  /  350 ms',w*.95,h*.955);
  }
  gl.bindTexture(gl.TEXTURE_2D,g.labelTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
}
function buildGL() {
  var g={ beam:target(), history:[target(),target()], bloom:[target(),target()], current:0,
    pBeam:glProgram(VS_BEAM,FS_BEAM,'scope beam'), pDecay:glProgram(GLSL_FULLSCREEN_VS,FS_DECAY,'scope persistence'),
    pBlur:glProgram(GLSL_FULLSCREEN_VS,FS_BLUR,'scope halation'), pGlass:glProgram(GLSL_FULLSCREEN_VS,FS_GLASS,'scope glass'),
    vao:gl.createVertexArray(),buffer:gl.createBuffer(),labelCanvas:document.createElement('canvas'),labelTex:gl.createTexture(),labelW:0,labelH:0 };
  gl.bindVertexArray(g.vao);gl.bindBuffer(gl.ARRAY_BUFFER,g.buffer);
  gl.bufferData(gl.ARRAY_BUFFER,points.byteLength,gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,0);gl.vertexAttribDivisor(0,1);
  gl.bindVertexArray(null);
  gl.bindTexture(gl.TEXTURE_2D,g.labelTex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  return g;
}
function drawGL(f,dt) {
  if(builtGen!==glGen){G=buildGL();builtGen=glGen;}
  var g=G;
  govBegin(gov);
  var scale=Math.min(1,1440/glH,2560/glW)*gov.scale;
  var w=Math.max(2,Math.round(glW*scale)),h=Math.max(2,Math.round(glH*scale));
  resizeTarget(g.beam,w,h);resizeTarget(g.history[0],w,h);resizeTarget(g.history[1],w,h);
  resizeTarget(g.bloom[0],Math.max(2,w>>2),Math.max(2,h>>2));resizeTarget(g.bloom[1],Math.max(2,w>>2),Math.max(2,h>>2));
  labels(g,glW,glH,f.dpr||1);
  colTheme(f.theme);phosphor.set(colT.accent);secondary.set(colT.accent2);
  colLift(phosphor,.32);colLift(secondary,.26);
  gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
  bindTarget(g.beam);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  // MAX composes overlapping capsule ends without brighter segment seams.
  gl.enable(gl.BLEND);gl.blendEquation(gl.MAX);gl.blendFunc(gl.ONE,gl.ONE);
  var p=g.pBeam;gl.useProgram(p.prog);
  gl.uniform2f(p.u.uSize,w,h);gl.uniform1f(p.u.uSpot,Math.max(.7,Math.min(w,h)/720)*(1.15+S.bass*.65-S.treble*.3));
  gl.uniform1f(p.u.uPower,.68+S.level*.65+S.kick*.22+.025*Math.sin(S.time*.8));
  gl.bindVertexArray(g.vao);gl.bindBuffer(gl.ARRAY_BUFFER,g.buffer);gl.bufferSubData(gl.ARRAY_BUFFER,0,points);
  gl.drawArraysInstanced(gl.TRIANGLES,0,6,S.small?512:1024);
  gl.disable(gl.BLEND);
  var next=1-g.current;
  bindTarget(g.history[next]);p=g.pDecay;gl.useProgram(p.prog);
  textureAt(p,'uBeam',g.beam.tex,0);textureAt(p,'uPrevious',g.history[g.current].tex,1);
  gl.uniform2f(p.u.uDecay,Math.exp(-dt/.04),Math.exp(-dt/.35));glDrawFullscreen();g.current=next;
  p=g.pBlur;gl.useProgram(p.prog);bindTarget(g.bloom[0]);
  textureAt(p,'uInput',g.history[next].tex,0);gl.uniform2f(p.u.uStep,4/w,0);glDrawFullscreen();
  bindTarget(g.bloom[1]);textureAt(p,'uInput',g.bloom[0].tex,0);gl.uniform2f(p.u.uStep,0,4/h);glDrawFullscreen();
  bindTarget(null);p=g.pGlass;gl.useProgram(p.prog);
  textureAt(p,'uBeam',g.beam.tex,0);textureAt(p,'uHistory',g.history[next].tex,1);
  textureAt(p,'uBloom',g.bloom[1].tex,2);textureAt(p,'uLabels',g.labelTex,3);
  gl.uniform2f(p.u.uSize,glW,glH);gl.uniform3fv(p.u.uPhosphor,phosphor);gl.uniform3fv(p.u.uSecondary,secondary);gl.uniform3fv(p.u.uBg,colT.bg);
  gl.uniform4f(p.u.uAudio,S.bass,S.mid,S.treble,S.level);
  gl.uniform4f(p.u.uState,S.locked?1:0,S.snare,S.hat,S.small?1:0);gl.uniform1f(p.u.uTime,S.reduced?0:S.time);
  gl.uniform2f(p.u.uFlyback,S.flyback,S.flybackPower);
  glDrawFullscreen();govEnd(gov,dt);
}

// Canvas fallback: preserve the carrier's exact dt-driven phase and N=128
// band boundaries, while showing the same real-waveform / spectral pairing.
var fallbackAccent='#bbbbbb',fallbackSecondary='#999999',fallbackBackground='#080b0c';
function toCSS(v) {
  var r=Math.round(255*Math.pow(Math.min(1,v[0]),1/2.2));
  var g=Math.round(255*Math.pow(Math.min(1,v[1]),1/2.2));
  var b=Math.round(255*Math.pow(Math.min(1,v[2]),1/2.2));
  return 'rgb('+r+','+g+','+b+')';
}
function draw2d(f,dt) {
  var c=fallbackCtx(f);if(!c)return;
  colTheme(f.theme);
  if(colT.changed){
    phosphor.set(colT.accent);secondary.set(colT.accent2);
    colLift(phosphor,.32);colLift(secondary,.26);
    fallbackAccent=toCSS(phosphor);fallbackSecondary=toCSS(secondary);
    colScale(phosphor,colT.bg,.3);fallbackBackground=toCSS(phosphor);
  }
  var w=f.size.width,h=f.size.height,accent=fallbackAccent,accent2=fallbackSecondary;
  var x=w*.045,y=h*.09,iw=w*.91,ih=h*.82;
  var fade=1-Math.exp(-dt/.13);
  c.globalAlpha=fade;c.fillStyle=fallbackBackground;c.fillRect(0,0,w,h);c.globalAlpha=1;
  c.strokeStyle=accent;c.globalAlpha=fade*(.22+S.level*.15);c.lineWidth=.6;
  for(var i=0;i<=10;i++){c.beginPath();c.moveTo(x+i*iw/10,y);c.lineTo(x+i*iw/10,y+ih);c.stroke();}
  for(var j=0;j<=8;j++){c.beginPath();c.moveTo(x,y+j*ih/8);c.lineTo(x+iw,y+j*ih/8);c.stroke();}
  c.globalAlpha=fade*.4;c.strokeRect(x,y,iw,ih);
  c.globalAlpha=fade*.48;c.lineWidth=.8;
  c.beginPath();c.moveTo(x,y+ih*.5);c.lineTo(x+iw,y+ih*.5);c.moveTo(x+iw*.5,y);c.lineTo(x+iw*.5,y+ih);c.stroke();
  for(var tick=0;tick<=50;tick++){c.beginPath();c.moveTo(x+iw*tick/50,y+ih*.5-3);c.lineTo(x+iw*tick/50,y+ih*.5+3);c.stroke();}
  if(!S.reduced&&S.flyback<1){
    c.globalAlpha=Math.sin(S.flyback*Math.PI)*S.flybackPower*.14;c.lineWidth=5;
    c.beginPath();c.moveTo(x+iw*S.flyback,y);c.lineTo(x+iw*S.flyback,y+ih);c.stroke();
  }
  c.lineJoin='round';c.lineCap='round';
  for(var ch=0;ch<(S.small?1:2);ch++){
    var data=ch?carrierCurve:ch1,n=512;
    c.strokeStyle=ch?accent2:accent;c.shadowColor=c.strokeStyle;
    for(var pass=0;pass<2;pass++){
      c.globalAlpha=(ch?.4:1)*(pass?.9:.15);c.shadowBlur=(pass?9:18)*(f.dpr||1);c.lineWidth=pass?1.3:5;
      c.beginPath();for(var k=0;k<=n;k++){var px=x+k/n*iw,py=y+data[k]*ih;if(k)c.lineTo(px,py);else c.moveTo(px,py);}c.stroke();
    }
  }
  c.shadowBlur=0;c.globalAlpha=.6;c.fillStyle=accent;c.font='10px monospace';
  if(h>=160){c.fillText('OSCILLOSCOPE / DUAL PHOSPHOR',w*.05,h*.045);c.fillText('01  LIVE WAVEFORM',w*.075,h*.15);c.fillStyle=accent2;c.fillText('02  SPECTRAL CARRIER',w*.075,h*.875);}
  c.globalAlpha=1;
}
viz.on('frame',function(f){
  if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
  var dt=f.dt>0?Math.min(.25,f.dt):1/60;
  step(f,dt);
  if(gl&&!failed){
    if(!glFrame())return;
    try{drawGL(f,dt);return;}catch(e){if(gl.isContextLost())return;failed=true;console.error('Scope: '+e.message);}
  }
  draw2d(f,dt);
});
