// Inkdrop: ink falling into a shallow tray of dark water, seen from above.
//
// The bath is a small fluid simulation. Every drop is laid down with the exact
// marbling map (new ink pushes the old ink outward without losing any of it),
// so it lands as fine concentric rings; an incompressible flow then shears and
// rolls those rings into ribbons. The picture is that ink lit as a wet, glossy
// layer floating over a ceramic tray.
//
//   kick    a drop of accent ink near the middle, a ripple, a shove
//   snare   a sharper accent2 splash anywhere
//   hat     a flick of tiny palette droplets, and the mica dust glints
//   bass    how hard the bath rolls      mid  how fast the eddies wander
//   treble  fine turbulence that frays the ribbon edges
//   level   the pale trickle, how lit the ink is, how long it lasts
//   wave    a faint comb drawn through the middle of the tray
//
// Layout: kit blocks (copied from docs/viz-kit/kit.js), then audio and drops,
// the simulation, the picture, and the Canvas 2D fallback.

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

//// KIT:buffers
// Vertex arrays, instancing, small textures. Needs: context.
// glMesh(mesh) uploads a mesh from KIT:mesh and returns { vao, count, type }.
// glInstances(m, data, layout) adds per-instance attributes to that vertex
// array: layout is a list of [location, componentCount] read from one
// interleaved Float32Array. Draw with glDraw(m, instanceCount).
function glMesh(mesh) {
  var vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  function attr(loc, data, size) {
    if (!data) return;
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }
  attr(0, mesh.pos, 3);
  attr(1, mesh.nrm, 3);
  attr(2, mesh.uv, 2);
  attr(3, mesh.bary, 3);
  var count = mesh.pos.length / 3, type = 0;
  if (mesh.idx) {
    var ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    count = mesh.idx.length;
    type = mesh.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  }
  gl.bindVertexArray(null);
  return { vao: vao, count: count, type: type, inst: null };
}

// data: Float32Array, `stride` floats per instance. `first` skips instances,
// so several meshes can share one instance buffer (pass the same glBuffer).
function glInstances(m, bufferOrData, layout, stride, first) {
  var buf = bufferOrData;
  if (bufferOrData instanceof Float32Array) {
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, bufferOrData, gl.STATIC_DRAW);
  }
  gl.bindVertexArray(m.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  var off = (first || 0) * stride * 4, at = 0;
  for (var i = 0; i < layout.length; i++) {
    var loc = layout[i][0], size = layout[i][1];
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off + at * 4);
    gl.vertexAttribDivisor(loc, 1);
    at += size;
  }
  gl.bindVertexArray(null);
  m.inst = buf;
  return buf;
}

function glDraw(m, instances) {
  gl.bindVertexArray(m.vao);
  if (instances === undefined) {
    if (m.type) gl.drawElements(gl.TRIANGLES, m.count, m.type, 0);
    else gl.drawArrays(gl.TRIANGLES, 0, m.count);
  } else if (instances > 0) {
    if (m.type) gl.drawElementsInstanced(gl.TRIANGLES, m.count, m.type, 0, instances);
    else gl.drawArraysInstanced(gl.TRIANGLES, 0, m.count, instances);
  }
}

// A small data texture (audio rows, colour ramps, lookup tables).
// internal/format/type e.g. (gl.R8, gl.RED, gl.UNSIGNED_BYTE) or
// (gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE) for colours you want linear.
function glDataTex(w, h, internal, format, type, filter) {
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter || gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function glBindTex(unit, tex) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
}
//// /KIT:buffers

//// KIT:glsl-noise
// GLSL noise, as a string to concatenate into a shader. Needs: nothing.
//   hash11/21/22/31/33   cheap repeatable randomness (no sin(), stable on all GPUs)
//   vnoise2 / vnoise3    value noise, 0..1, the cheapest smooth noise
//   gnoise3              gradient noise, -1..1, smoother and less grid-like
//   fbm2 / fbm3          layered noise ("clouds"); `oct` is a constant 1..6
//   curl3                divergence-free flow field: particles that swirl, never clump
// Cost guide for a full-screen pass at 1080p on integrated graphics:
// vnoise is nearly free, fbm with 4 octaves is fine once per pixel, gnoise3
// inside a ray-march loop is NOT fine: keep noise out of inner loops.
var GLSL_NOISE = [
  'float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'float hash21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'vec2 hash22(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }',
  'float hash31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }',
  'vec3 hash33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }',
  'float vnoise2(vec2 p){',
  '  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);',
  '}',
  'float vnoise3(vec3 p){',
  '  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),',
  '             mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);',
  '}',
  'float gnoise3(vec3 p){',
  '  vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
  '  #define KG(o) dot(hash33(i + o) * 2.0 - 1.0, f - o)',
  '  float r = mix(mix(mix(KG(vec3(0.0, 0.0, 0.0)), KG(vec3(1.0, 0.0, 0.0)), u.x), mix(KG(vec3(0.0, 1.0, 0.0)), KG(vec3(1.0, 1.0, 0.0)), u.x), u.y),',
  '                mix(mix(KG(vec3(0.0, 0.0, 1.0)), KG(vec3(1.0, 0.0, 1.0)), u.x), mix(KG(vec3(0.0, 1.0, 1.0)), KG(vec3(1.0, 1.0, 1.0)), u.x), u.y), u.z);',
  '  #undef KG',
  '  return r * 1.15;',
  '}',
  'float fbm2(vec2 p, const int oct){',
  '  float a = 0.5, s = 0.0;',
  '  for (int i = 0; i < 6; i++){ if (i >= oct) break; s += a * vnoise2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; }',
  '  return s;',
  '}',
  'float fbm3(vec3 p, const int oct){',
  '  float a = 0.5, s = 0.0;',
  '  for (int i = 0; i < 6; i++){ if (i >= oct) break; s += a * vnoise3(p); p = p * 2.02 + vec3(13.1, 7.7, 3.3); a *= 0.5; }',
  '  return s;',
  '}',
  // Curl of a smooth vector potential (3 value-noise fields), by finite differences.
  'vec3 kitPot(vec3 p){ return vec3(vnoise3(p), vnoise3(p + vec3(31.4, 15.9, 26.5)), vnoise3(p + vec3(58.9, 79.3, 23.8))); }',
  'vec3 curl3(vec3 p){',
  '  const float e = 0.12;',
  '  vec3 dx = kitPot(p + vec3(e, 0.0, 0.0)) - kitPot(p - vec3(e, 0.0, 0.0));',
  '  vec3 dy = kitPot(p + vec3(0.0, e, 0.0)) - kitPot(p - vec3(0.0, e, 0.0));',
  '  vec3 dz = kitPot(p + vec3(0.0, 0.0, e)) - kitPot(p - vec3(0.0, 0.0, e));',
  '  return vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / (2.0 * e);',
  '}',
  ''
].join('\n');
//// /KIT:glsl-noise

//// KIT:post
// An HDR scene target with anti-aliasing, a bloom chain, and one final pass
// that does exposure, tone mapping, vignette, grain and sRGB. Needs: context,
// program.
//   postInit({ samples: 4, levels: 5, depth: true });      // once, inside your try/catch
//   each frame:
//     postResize(w, h);     // INTERNAL size: glW/glH times the governor's scale
//     postBegin();          // scene target bound, viewport set: clear and draw your scene
//     postEnd(POST);        // bloom + final pass to the screen at glW x glH
//   var POST = { exposure: 1, bloom: 0.7, threshold: 1, knee: 0.6, radius: 1,
//                vignette: 0.3, grain: 0.03, aberration: 0, saturation: 1, time: 0 };
// The scene target is RGBA16F when the GPU allows it (post.scene.hdr), 8-bit
// otherwise; bloom then starts at a lower threshold automatically. MSAA
// (samples) is what keeps thin geometry and edges from crawling: use 4, and
// let the governor drop it to 0 on weak GPUs via postSamples().
// For the half-resolution option, pass half the size to postResize(): the
// final pass upscales with linear filtering and the grain hides the softness.
function rtNew(o) {
  o = o || {};
  return {
    w: 0, h: 0, fbo: null, tex: null, depth: null, msFbo: null, msColor: null,
    hdr: o.hdr !== false && glCaps.hdr, small: !!o.small, wantDepth: !!o.depth,
    samples: Math.min(o.samples | 0, glCaps.maxSamples), gen: -1
  };
}
function rtFree(rt) {
  if (rt.tex) gl.deleteTexture(rt.tex);
  if (rt.fbo) gl.deleteFramebuffer(rt.fbo);
  if (rt.msFbo) gl.deleteFramebuffer(rt.msFbo);
  if (rt.msColor) gl.deleteRenderbuffer(rt.msColor);
  if (rt.depth) gl.deleteRenderbuffer(rt.depth);
  rt.tex = rt.fbo = rt.msFbo = rt.msColor = rt.depth = null;
}
// Returns true when the target was (re)built.
function rtResize(rt, w, h) {
  w = Math.max(1, w | 0); h = Math.max(1, h | 0);
  if (rt.fbo && rt.w === w && rt.h === h && rt.gen === glGen) return false;
  if (rt.gen === glGen) rtFree(rt); else rt.tex = rt.fbo = rt.msFbo = rt.msColor = rt.depth = null;
  rt.w = w; rt.h = h; rt.gen = glGen;
  var fmt = !rt.hdr ? gl.RGBA8 : (rt.small ? gl.R11F_G11F_B10F : gl.RGBA16F), ok;
  rt.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, rt.tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  rt.fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.tex, 0);
  if (rt.samples > 1) {
    ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    rt.msFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.msFbo);
    rt.msColor = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rt.msColor);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, rt.samples, fmt, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rt.msColor);
    if (rt.wantDepth) {
      rt.depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rt.depth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, rt.samples, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rt.depth);
    }
    ok = ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } else {
    if (rt.wantDepth) {
      rt.depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rt.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rt.depth);
    }
    ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!ok) {
    // Step down once per failure: float -> 8-bit first, then drop MSAA.
    if (rt.hdr) rt.hdr = false; else if (rt.samples > 1) rt.samples = 0; else throw new Error('render target incomplete');
    rt.w = 0;
    return rtResize(rt, w, h);
  }
  return true;
}
function rtBind(rt) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.msFbo || rt.fbo);
  gl.viewport(0, 0, rt.w, rt.h);
}
// After drawing into a multisampled target, copy it into its texture.
function rtResolve(rt) {
  if (!rt.msFbo) return;
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rt.msFbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, rt.fbo);
  gl.blitFramebuffer(0, 0, rt.w, rt.h, 0, 0, rt.w, rt.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

var GLSL_POST_DOWN = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uTex;',
  'uniform vec2 uTexel;',
  'uniform vec4 uPre;',      // threshold, knee, 1 on the first pass, unused
  'in vec2 vUv;',
  'out vec4 o;',
  'float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }',
  '#define T(x, y) min(texture(uTex, vUv + uTexel * vec2(x, y)).rgb, vec3(64.0))',
  'void main(){',
  '  vec3 a = T(-2.0, 2.0), b = T(0.0, 2.0), c = T(2.0, 2.0);',
  '  vec3 d = T(-2.0, 0.0), e = T(0.0, 0.0), f = T(2.0, 0.0);',
  '  vec3 g = T(-2.0, -2.0), h = T(0.0, -2.0), i = T(2.0, -2.0);',
  '  vec3 j = T(-1.0, 1.0), k = T(1.0, 1.0), l = T(-1.0, -1.0), m = T(1.0, -1.0);',
  '  vec3 col;',
  '  if (uPre.z > 0.5) {',
  // First pass: weight each 2x2 group by 1/(1+luma) so one white-hot pixel
  // cannot flicker the whole bloom ("fireflies"), then apply a soft threshold.
  '    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;',
  '    float w0 = 0.125 / (1.0 + luma(g0)), w1 = 0.125 / (1.0 + luma(g1)), w2 = 0.125 / (1.0 + luma(g2)), w3 = 0.125 / (1.0 + luma(g3)), w4 = 0.5 / (1.0 + luma(g4));',
  '    col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);',
  '    float br = max(col.r, max(col.g, col.b));',
  '    float soft = clamp(br - uPre.x + uPre.y, 0.0, 2.0 * uPre.y);',
  '    soft = soft * soft / (4.0 * uPre.y + 1e-4);',
  '    col *= max(soft, br - uPre.x) / max(br, 1e-4);',
  '  } else {',
  '    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;',
  '  }',
  '  o = vec4(max(col, 0.0), 1.0);',
  '}'
].join('\n');

var GLSL_POST_UP = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uTex;',
  'uniform vec2 uTexel;',
  'uniform vec2 uUp;',       // radius in texels, weight
  'in vec2 vUv;',
  'out vec4 o;',
  'void main(){',
  '  vec2 d = uTexel * uUp.x;',
  '  vec3 c = texture(uTex, vUv).rgb * 4.0;',
  '  c += (texture(uTex, vUv + vec2(d.x, 0.0)).rgb + texture(uTex, vUv - vec2(d.x, 0.0)).rgb + texture(uTex, vUv + vec2(0.0, d.y)).rgb + texture(uTex, vUv - vec2(0.0, d.y)).rgb) * 2.0;',
  '  c += texture(uTex, vUv + d).rgb + texture(uTex, vUv - d).rgb + texture(uTex, vUv + vec2(d.x, -d.y)).rgb + texture(uTex, vUv + vec2(-d.x, d.y)).rgb;',
  '  o = vec4(c * (uUp.y / 16.0), 1.0);',
  '}'
].join('\n');

var GLSL_POST_FINAL = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uScene;',
  'uniform sampler2D uBloom;',
  'uniform vec4 uA;',        // exposure, bloom strength, vignette, grain
  'uniform vec4 uB;',        // time, chromatic aberration, saturation, unused
  'in vec2 vUv;',
  'out vec4 o;',
  // Filmic curve (the Narkowicz fit of ACES): bright things roll off to white
  // instead of clipping. Swap for `c / (1.0 + c)` if you want a flatter look.
  'vec3 tonemap(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }',
  'float grainHash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'void main(){',
  '  vec2 q = vUv - 0.5;',
  '  vec3 c;',
  '  if (uB.y > 0.0) {',
  '    vec2 off = q * dot(q, q) * uB.y;',
  '    c = vec3(texture(uScene, vUv + off).r, texture(uScene, vUv).g, texture(uScene, vUv - off).b);',
  '  } else {',
  '    c = texture(uScene, vUv).rgb;',
  '  }',
  '  c += texture(uBloom, vUv).rgb * uA.y;',
  '  c *= uA.x;',
  '  c *= 1.0 - uA.z * smoothstep(0.1, 1.0, dot(q, q) * 2.0);',   // elliptical: the same at any tile shape
  '  c = tonemap(c);',
  '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  c = mix(vec3(l), c, uB.z);',
  '  c = pow(max(c, 0.0), vec3(1.0 / 2.2));',
  // Grain doubles as dither: it is what stops dark gradients from banding.
  '  float n = grainHash(gl_FragCoord.xy + fract(uB.x * 7.31) * vec2(113.0, 71.0)) - 0.5;',
  '  c += n * (uA.w * (1.0 - 0.6 * l) + 1.5 / 255.0);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var post = { scene: null, mips: [], used: 0, down: null, up: null, fin: null };
function postInit(o) {
  o = o || {};
  post.scene = rtNew({ hdr: true, depth: o.depth !== false, samples: o.samples === undefined ? 4 : o.samples });
  post.mips = [];
  for (var i = 0; i < (o.levels || 5); i++) post.mips.push(rtNew({ hdr: true, small: true }));
  post.down = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_DOWN, 'bloom down');
  post.up = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_UP, 'bloom up');
  post.fin = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_FINAL, 'final');
}
// Change the MSAA sample count on the fly (the governor's cheapest big win).
function postSamples(n) {
  n = Math.min(n | 0, glCaps.maxSamples);
  if (post.scene.samples !== n) { post.scene.samples = n; post.scene.w = 0; }
}
function postResize(w, h) {
  rtResize(post.scene, w, h);
  var mw = post.scene.w, mh = post.scene.h;
  post.used = 0;
  for (var i = 0; i < post.mips.length; i++) {
    mw >>= 1; mh >>= 1;
    if (mw < 4 || mh < 4) break;
    post.mips[i].hdr = post.scene.hdr && post.mips[i].hdr;
    rtResize(post.mips[i], mw, mh);
    post.used++;
  }
}
function postBegin() { rtBind(post.scene); }
function postEnd(P) {
  var i, n = post.used, src = post.scene, hdr = post.scene.hdr;
  rtResolve(post.scene);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  gl.depthMask(false);
  gl.activeTexture(gl.TEXTURE0);
  gl.useProgram(post.down.prog);
  gl.uniform1i(post.down.u.uTex, 0);
  for (i = 0; i < n; i++) {
    rtBind(post.mips[i]);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform2f(post.down.u.uTexel, 1 / src.w, 1 / src.h);
    gl.uniform4f(post.down.u.uPre, hdr ? P.threshold : Math.min(P.threshold, 0.72), P.knee, i === 0 ? 1 : 0, 0);
    glDrawFullscreen();
    src = post.mips[i];
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(post.up.prog);
  gl.uniform1i(post.up.u.uTex, 0);
  for (i = n - 1; i > 0; i--) {
    rtBind(post.mips[i - 1]);
    gl.bindTexture(gl.TEXTURE_2D, post.mips[i].tex);
    gl.uniform2f(post.up.u.uTexel, 1 / post.mips[i].w, 1 / post.mips[i].h);
    gl.uniform2f(post.up.u.uUp, P.radius || 1, 0.85);
    glDrawFullscreen();
  }
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, glW, glH);
  gl.useProgram(post.fin.prog);
  gl.uniform1i(post.fin.u.uScene, 0);
  gl.uniform1i(post.fin.u.uBloom, 1);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, n > 0 ? post.mips[0].tex : post.scene.tex);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, post.scene.tex);
  // The up chain sums `n` levels; divide so `bloom` means the same at any size.
  gl.uniform4f(post.fin.u.uA, P.exposure, n > 0 ? P.bloom / (1 + 0.6 * (n - 1)) : 0, P.vignette, P.grain);
  gl.uniform4f(post.fin.u.uB, P.time || 0, P.aberration || 0, P.saturation === undefined ? 1 : P.saturation, 0);
  glDrawFullscreen();
  gl.depthMask(true);
}
//// /KIT:post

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

//// KIT:audio
// Turning the frame's audio into motion that breathes. Needs: nothing
// (audTexUpdate needs context + buffers).
// The golden rule: NEVER use f.bands / f.onset / f.spectrum raw. Run them
// through an envelope (fast attack, slow release) so things swell and settle,
// and through dt so they behave the same at 15 and 144 fps.
//   expK(dt, tau)        fraction to move toward a target this frame, for a
//                        time constant tau in seconds:  x += (target - x) * expK(dt, 0.2)
//   envNew(attack, release) / envStep(env, value, dt)   attack/release follower
//   springNew(hz, damping) / springStep / springKick    overshoot and settle: a kick "lands"
//   beatNew(threshold) / beatStep(b, f.onset.kick, dt)  one clean trigger per hit + a decaying pulse
//   idleNew() / idleStep(idle, f.level, dt)             0 while music plays -> 1 in silence,
//                        to cross-fade into a calm idle animation
//   audSpectrum(f, dt, attack, release) -> audSpec      64 smoothed bins
//   audTexUpdate(f)      audSpec and the waveform as textures for shaders
// Typical time constants: bass body 0.04 / 0.30, mids 0.06 / 0.40, treble
// shimmer 0.02 / 0.18, overall level 0.15 / 0.8, spectrum bars 0.02 / 0.16.
function expK(dt, tau) { return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau); }
function envNew(attack, release, v0) { return { v: v0 || 0, a: attack, r: release }; }
function envStep(e, x, dt) {
  if (!(x === x)) x = 0;                     // NaN guard
  e.v += (x - e.v) * expK(dt, x > e.v ? e.a : e.r);
  return e.v;
}
// A damped spring: damping 1 = no overshoot, 0.3 = bouncy. Stable at any dt.
function springNew(hz, damping, x0) { return { x: x0 || 0, v: 0, w: hz * Math.PI * 2, z: damping }; }
function springStep(s, target, dt) {
  var n = Math.ceil(dt * 240), h;
  if (n < 1) n = 1; else if (n > 60) n = 60;
  h = dt / n;
  for (var i = 0; i < n; i++) {
    s.v += (-2 * s.z * s.w * s.v - s.w * s.w * (s.x - target)) * h;
    s.x += s.v * h;
  }
  return s.x;
}
function springKick(s, impulse) { s.v += impulse * s.w; }
// The host's onset values are envelopes that jump on a hit and decay over
// about 150 ms. beatStep() turns one into: b.hit (true for exactly one frame
// per hit), b.strength (how hard), and b.pulse (jumps to the strength, then
// decays with `decay` seconds). Real kicks often peak near 0.5, so keep the
// threshold low; the rising-edge test is what stops double triggers.
function beatNew(threshold, minGap) {
  return { thr: threshold === undefined ? 0.28 : threshold, gap: minGap || 0.11, prev: 0, cool: 0, pulse: 0, strength: 0, hit: false, count: 0 };
}
function beatStep(b, x, dt, decay) {
  if (!(x === x)) x = 0;
  b.cool -= dt;
  b.hit = false;
  b.pulse *= Math.exp(-dt / (decay || 0.25));
  if (x >= b.thr && x > b.prev + 0.06 && b.cool <= 0) {
    b.hit = true; b.strength = x; b.cool = b.gap; b.count++;
    if (x > b.pulse) b.pulse = x;
  }
  b.prev = x;
  return b.hit;
}
function idleNew() { return { quiet: 0, v: 0 }; }
function idleStep(s, level, dt) {
  s.quiet = level > 0.025 ? 0 : s.quiet + dt;
  s.v += ((s.quiet > 1.2 ? 1 : 0) - s.v) * expK(dt, s.quiet > 1.2 ? 1.5 : 0.25);
  return s.v;
}
var audSpec = new Float32Array(64);
function audSpectrum(f, dt, attack, release) {
  var s = f.spectrum, n = s ? s.length : 0, ka = expK(dt, attack), kr = expK(dt, release);
  for (var i = 0; i < 64; i++) {
    var x = n === 64 ? s[i] : n > 0 ? s[Math.min(n - 1, (i * n / 64) | 0)] : 0;
    if (!(x === x)) x = 0;
    audSpec[i] += (x - audSpec[i]) * (x > audSpec[i] ? ka : kr);
  }
  return audSpec;
}
// Shader side: add GLSL_AUDIO to a vertex or fragment shader, bind audTex.spec
// and audTex.wave to two texture units and point uSpec / uWave at them.
//   spec(x)  smoothed spectrum at x in 0..1 (0 = bass)   wave(x)  waveform -1..1
var GLSL_AUDIO = [
  'uniform sampler2D uSpec;',
  'uniform sampler2D uWave;',
  'float spec(float x){ return texture(uSpec, vec2(x, 0.5)).r; }',
  'float wave(float x){ return texture(uWave, vec2(x, 0.5)).r * 2.0 - 1.0; }',
  ''
].join('\n');
var audTex = { spec: null, wave: null, gen: -1, bytes: new Uint8Array(64), flat: new Uint8Array(1024).fill(128) };
function audTexUpdate(f) {
  if (audTex.gen !== glGen) {
    audTex.spec = glDataTex(64, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    audTex.wave = glDataTex(1024, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    audTex.gen = glGen;
  }
  for (var i = 0; i < 64; i++) { var v = audSpec[i]; audTex.bytes[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0; }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindTexture(gl.TEXTURE_2D, audTex.spec);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.RED, gl.UNSIGNED_BYTE, audTex.bytes);
  var w = f.waveform;
  gl.bindTexture(gl.TEXTURE_2D, audTex.wave);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, 1, gl.RED, gl.UNSIGNED_BYTE, (w && w.length === 1024 && (w instanceof Uint8Array || w instanceof Uint8ClampedArray)) ? w : audTex.flat);
}
//// /KIT:audio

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


// ── Audio and drops (shared by both renderers) ──────────────────────────────
// Lengths are in "short sides": the tile is DW x DH with the shorter one 1.
var T = 0, DW = 1.78, DH = 1, calm = false;
var envBass = envNew(0.06, 0.45), envMid = envNew(0.08, 0.5), envTreb = envNew(0.03, 0.25), envLevel = envNew(0.15, 0.9);
var kick = beatNew(0.3), snare = beatNew(0.36), hat = beatNew(0.2, 0.16), idle = idleNew();
var swirl = 0, trickle = 0.2, coverage = 0, hatGlow = 0, inkGlow = 0;
var stirAmp = 0, fineAmp = 0;

var MAXD = 14;                       // drops still spreading
var drops = [], dropNext = 0;
var MAXR = 8;                        // ripples still travelling
var ripples = [], ripNext = 0;
(function () {
  for (var i = 0; i < MAXD; i++) drops.push({ on: false, x: 0, y: 0, area: 0, tau: 0.2, e: 0, de: 0, rings: 3, ink: 0, seed: 0, dx: 0, dy: 0, rough: 0, r: 0 });
  for (var j = 0; j < MAXR; j++) ripples.push({ x: 0, y: 0, age: 99, amp: 0 });
})();

// Fallback blobs live much longer than drops: they ARE the ink there.
var BLOBS = 48, blobs = [], blobNext = 0;
(function () { for (var i = 0; i < BLOBS; i++) blobs.push({ life: 0, span: 1, x: 0, y: 0, r: 0, to: 1, ink: 0, seed: 0, rot: 0, str: 1 }); })();

// ink: 0 accent, 1 accent2, 2 palette colour, 3 pale
function drop(x, y, r, ink, rings, tau, shove, rough) {
  var d = drops[dropNext]; dropNext = (dropNext + 1) % MAXD;
  var a = Math.random() * 6.2832;
  d.on = true; d.x = x; d.y = y; d.r = r; d.area = r * r; d.tau = tau; d.e = 0; d.de = 0;
  d.ink = ink; d.rings = rings; d.seed = Math.random() * 60; d.rough = rough;
  d.dx = Math.cos(a) * shove; d.dy = Math.sin(a) * shove;
  coverage += 3.14 * r * r * 0.7 / (DW * DH);
  var b = blobs[blobNext]; blobNext = (blobNext + 1) % BLOBS;
  b.life = b.span = 5 + r * 45; b.x = x; b.y = y; b.r = r * 0.12; b.to = r * 1.25; b.ink = ink; b.seed = d.seed; b.rot = a; b.str = 1;
  lastBlob = b;
  return d;
}
var lastRipple = null, lastBlob = null, kickBlob = null;
function ripple(x, y, amp) {
  var r = ripples[ripNext]; ripNext = (ripNext + 1) % MAXR;
  r.x = x; r.y = y; r.age = 0; r.amp = calm ? amp * 0.4 : amp; lastRipple = r;
}
// A place along the long axis, weighted by which quarter of the spectrum is
// busiest, kept away from the drops before it. Result in PX, PY.
var PX = 0, PY = 0, lastX = [0.5, 0.5, 0.5], lastY = [0.5, 0.5, 0.5], lastN = 0;
function place(spanLong, spanShort) {
  var e0 = 0.15, e1 = 0.15, e2 = 0.15, e3 = 0.15, i;
  for (i = 0; i < 16; i++) { e0 += audSpec[i] / 16; e1 += audSpec[i + 16] / 16; e2 += audSpec[i + 32] / 16; e3 += audSpec[i + 48] / 16; }
  var sum = e0 + e1 + e2 + e3, best = -1, bl = 0.5, bs = 0.5;
  for (var n = 0; n < 5; n++) {
    var q = Math.random() * sum, band = q < e0 ? 0 : q < e0 + e1 ? 1 : q < e0 + e1 + e2 ? 2 : 3;
    var l = 0.5 + ((band + Math.random()) / 4 - 0.5) * spanLong, s = 0.5 + (Math.random() - 0.5) * spanShort, far = 9;
    for (i = 0; i < 3; i++) far = Math.min(far, Math.abs(l - lastX[i]) + Math.abs(s - lastY[i]) * 0.5);
    if (far > best) { best = far; bl = l; bs = s; }
  }
  lastX[lastN] = bl; lastY[lastN] = bs; lastN = (lastN + 1) % 3;
  if (DW >= DH) { PX = bl * DW; PY = bs * DH; } else { PX = bs * DW; PY = bl * DH; }
}

var kickD = null, kickRip = null, kickX = 0, kickY = 0, kickK = 0, kickAge = 9;
function kickR(k) { return 0.065 + k * 0.125 + (k > 0.8 ? 0.05 : 0); }
function grow(d, r, push) {
  if (!d.on || r <= d.r) return;
  d.e *= d.area / (r * r); d.r = r; d.area = r * r; d.dx *= push; d.dy *= push;
  if (kickBlob) kickBlob.to = r * 1.25;
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, k, a;
  calm = !!f.reducedMotion;
  envStep(envBass, b.bass || 0, dt); envStep(envMid, b.mid || 0, dt); envStep(envTreb, b.treble || 0, dt); envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.025, 0.2);
  T += dt;
  swirl += dt * (0.2 + envMid.v * 0.8) * (calm ? 0.5 : 1);
  stirAmp = 0.075 + envBass.v * 0.48;
  fineAmp = calm ? 0 : envTreb.v * 0.28;
  hatGlow += (0 - hatGlow) * expK(dt, 0.22);
  inkGlow += (0 - inkGlow) * expK(dt, 0.3);
  coverage *= Math.exp(-dt / 12);

  var soft = calm ? 0.4 : 1;
  if (beatStep(kick, o.kick || 0, dt, 0.25)) {
    k = Math.min(1, kick.strength);
    place(0.62, 0.56);
    kickX = PX; kickY = PY;
    kickD = drop(PX, PY, kickR(k), 0, 6 + ((Math.random() * 5) | 0), 0.15, 1.0 * k * soft, 0.5 * soft);
    ripple(PX, PY, 0.5 + k * 0.8);
    kickRip = lastRipple; kickBlob = lastBlob; kickK = k; kickAge = 0;
    inkGlow = Math.max(inkGlow, k * soft);
  }
  // The trigger fires as a kick starts to rise. While it is still rising the
  // drop keeps gaining size, so the ink matches the kick's real weight.
  kickAge += dt;
  if (kickD && kickAge < 0.09 && (o.kick || 0) > kickK + 0.01) {
    var was = kickK;
    kickK = k = Math.min(1, o.kick);
    grow(kickD, kickR(k), k / was);
    kickRip.amp *= (0.5 + k * 0.8) / (0.5 + was * 0.8);
    inkGlow = Math.max(inkGlow, k * soft);
  }
  // The song's big moments bring splashes with them.
  if (kickD && kickK > 0.8) {
    for (i = 0; i < 4; i++) {
      a = i * 1.57 + Math.random() * 0.8;
      drop(kickX + Math.cos(a) * 0.36, kickY + Math.sin(a) * 0.30, 0.06 + 0.02 * i, i === 1 ? 2 : i === 3 ? 0 : 1, 4, 0.07 + 0.02 * i, 0.8 * soft, 0.4);
    }
    ripple(kickX, kickY, 1.3);
    kickD = null;
  }
  if (kickAge > 0.09) kickD = null;
  if (beatStep(snare, o.snare || 0, dt, 0.2)) {
    k = Math.min(1, snare.strength);
    place(0.94, 0.84);
    drop(PX, PY, 0.055 + k * 0.095, 1, 4 + ((Math.random() * 4) | 0), 0.09, 2.0 * k * soft, 0.9 * soft);
    ripple(PX, PY, 0.3 + k * 0.6);
  }
  if (beatStep(hat, o.hat || 0, dt, 0.15)) {
    hatGlow = Math.max(hatGlow, Math.min(1, 0.45 + hat.strength));
    // Every second hat flicks the brush: tiny droplets along a short arc.
    if ((hat.count & 1) === 1) {
      place(0.96, 0.9);
      var n = 2 + ((Math.random() * 2) | 0), a0 = Math.random() * 6.28, arc = 0.10 + Math.random() * 0.08, hx = PX, hy = PY;
      for (i = 0; i < n; i++) {
        a = a0 + i * 0.55;
        drop(hx + Math.cos(a) * arc, hy + Math.sin(a) * arc, 0.013 + Math.random() * 0.02, 2, 1, 0.06, 0.25, 0.3);
      }
    }
  }
  // The trickle: a pale thread every so often, more often when it is loud.
  trickle -= dt * (0.42 + envLevel.v * 1.1);
  if (trickle <= 0) {
    trickle = 0.7 + Math.random() * 0.6;
    place(0.9, 0.8);
    var quiet = envLevel.v < 0.12;
    drop(PX, PY, 0.035 + Math.random() * (quiet ? 0.05 : 0.025), Math.random() < (quiet ? 0.4 : 0.6) ? 3 : (Math.random() < 0.5 ? 0 : 2), quiet ? 4 : 3, quiet ? 0.5 : 0.25, 0.35 * soft, 0.35);
    ripple(PX, PY, 0.22);
  }
  for (i = 0; i < MAXR; i++) ripples[i].age += dt;
}

// ── GPU: simulation buffers ─────────────────────────────────────────────────
var NOISE = GLSL_NOISE;
var FS_HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nin vec2 vUv;\nout vec4 o;\nuniform vec2 uDim;\n';
// uA: centre, area/pi added this step, share of the drop out so far
// uB: total area/pi, rings, ink, seed     uC: shove xy, radius, roughness
var DROPS = [
  '#define MAXD ' + MAXD,
  'uniform int uN;',
  'uniform vec4 uA[MAXD]; uniform vec4 uB[MAXD]; uniform vec4 uC[MAXD];',
  // The outline of a drop is a wobbly star shape, not a circle: this is how far
  // it reaches (as an area factor) in direction u.
  'float lobe(vec2 u, float s){',
  '  float a = sin(dot(u, vec2(1.1, 0.7)) + s) * 1.2 + sin(dot(u, vec2(-1.5, 1.9)) + s * 1.7) + sin(dot(u, vec2(3.3, -2.7)) + s * 2.3) * 0.45;',
  '  return 1.0 + 0.20 * a;',
  '}',
  ''
].join('\n');

var FS_COPY = FS_HEAD + 'uniform sampler2D uTex; void main(){ o = texture(uTex, vUv); }';

// First light: faint threads already in the bath, so silence is not empty.
var FS_SEED = [FS_HEAD, NOISE,
  'uniform float uSeed;',
  'void main(){',
  '  vec2 p = vUv * uDim * 1.1 + uSeed;',
  '  vec2 q = vec2(fbm2(p, 4), fbm2(p + 7.7, 4)) - 0.5;',
  '  vec2 r = vec2(fbm2(p + q * 3.2 + 2.1, 4), fbm2(p + q * 3.2 + 9.4, 4)) - 0.5;',
  '  float n = fbm2(p * 0.8 + r * 3.4, 4);',
  '  float bands = abs(fract(n * 8.0) - 0.5) * 2.0;',
  '  float where = smoothstep(0.26, 0.56, fbm2(p * 1.7 + 21.0 + q * 1.5, 3));',
  '  float t = smoothstep(0.45, 0.95, bands) * where;',
  '  float w = smoothstep(0.35, 0.65, vnoise2(p * 0.9 + r * 2.0));',
  '  o = vec4(t * w * 0.55, t * (1.0 - w) * 0.5, t * where * smoothstep(0.55, 0.7, vnoise2(p * 1.3 + 50.0)) * 0.35, smoothstep(0.90, 1.0, bands) * where * 0.22);',
  '}'].join('\n');

var FS_CURL = [FS_HEAD, 'uniform sampler2D uVel; uniform vec2 uTx; uniform float uRes;',
  'void main(){',
  '  float l = texture(uVel, vUv - vec2(uTx.x, 0.0)).y, r = texture(uVel, vUv + vec2(uTx.x, 0.0)).y;',
  '  float b = texture(uVel, vUv - vec2(0.0, uTx.y)).x, t = texture(uVel, vUv + vec2(0.0, uTx.y)).x;',
  '  o = vec4((r - l - t + b) * 0.5 * uRes, 0.0, 0.0, 1.0);',
  '}'].join('\n');

var FS_VEL = [FS_HEAD, NOISE, DROPS, GLSL_AUDIO,
  'uniform sampler2D uVel, uCurl; uniform vec2 uTx; uniform float uH, uRes;',
  'uniform vec4 uStir;',    // big amplitude, wander clock, fine amplitude, comb strength
  // Divergence-free push from a moving noise potential.
  'vec2 stir(vec2 p, float t){',
  '  const float e = 0.09;',
  '  float a = vnoise3(vec3(p.x, p.y + e, t)), b = vnoise3(vec3(p.x, p.y - e, t));',
  '  float c = vnoise3(vec3(p.x + e, p.y, t)), d = vnoise3(vec3(p.x - e, p.y, t));',
  '  return vec2(a - b, d - c) / (2.0 * e);',
  '}',
  'void main(){',
  '  vec2 P = vUv * uDim, p = P, f = vec2(0.0);',
  '  for (int i = 0; i < MAXD; i++) {',
  '    if (i >= uN) break;',
  '    vec2 d = P - uA[i].xy; float r2 = dot(d, d), R = uC[i].z;',
  '    float g = exp(-r2 / (R * R * 1.1)), de = uA[i].z / uB[i].x;',
  '    f += uC[i].xy * g * de;',
  '    float rim = exp(-pow((sqrt(r2) - R * 0.8) / (R * 0.6), 2.0));',
  '    f += stir(P / R * 1.15 + uB[i].w, uB[i].w) * rim * uC[i].w * 0.18 * de;',
  '    vec2 q = p - uA[i].xy; float q2 = max(dot(q, q), 1e-8);',
  '    p = uA[i].xy + q * sqrt(max(0.0, 1.0 - uA[i].z / q2));',
  '  }',
  '  vec2 v0 = texture(uVel, p / uDim).xy;',
  '  vec2 v = texture(uVel, (p - v0 * uH) / uDim).xy;',
  '  v *= exp(-uH * 0.55);',
  // Vorticity confinement: hands back the small curls the grid smears out.
  '  float w = texture(uCurl, vUv).x;',
  '  float l = abs(texture(uCurl, vUv - vec2(uTx.x, 0.0)).x), r = abs(texture(uCurl, vUv + vec2(uTx.x, 0.0)).x);',
  '  float b = abs(texture(uCurl, vUv - vec2(0.0, uTx.y)).x), t = abs(texture(uCurl, vUv + vec2(0.0, uTx.y)).x);',
  '  vec2 N = vec2(r - l, t - b); N /= length(N) + 1e-3;',
  '  v += vec2(N.y, -N.x) * clamp(w, -14.0, 14.0) * 0.012 * uH;',
  '  v += f;',
  '  vec2 big = stir(P * 1.15 + 3.0, uStir.y * 0.4) + 0.45 * stir(P * 2.5 + 11.0, uStir.y * 0.7);',
  '  v += (big * uStir.x - v) * (1.0 - exp(-uH * 1.1));',
  '  v += stir(P * 6.5 + 40.0, uStir.y * 2.6) * uStir.z * uH;',
  // The comb: the waveform pushes a line of water across the long axis.
  '  bool wide = uDim.x >= uDim.y;',
  '  float along = wide ? vUv.x : vUv.y, across = (wide ? P.y - uDim.y * 0.5 : P.x - uDim.x * 0.5) / 0.09;',
  '  float wv = 0.0; for (int i = -4; i <= 4; i++) wv += wave(along + float(i) * 0.011); wv /= 9.0;',
  '  float c = wv * exp(-across * across) * uStir.w * uH;',
  '  v += wide ? vec2(0.0, c) : vec2(c, 0.0);',
  // Walls.
  '  v.x *= smoothstep(0.0, 0.05, min(P.x, uDim.x - P.x)); v.y *= smoothstep(0.0, 0.05, min(P.y, uDim.y - P.y));',
  '  o = vec4(clamp(v, -4.0, 4.0), 0.0, 1.0);',
  '}'].join('\n');

var FS_DIV = [FS_HEAD, 'uniform sampler2D uVel; uniform vec2 uTx;',
  'void main(){',
  '  float l = texture(uVel, vUv - vec2(uTx.x, 0.0)).x, r = texture(uVel, vUv + vec2(uTx.x, 0.0)).x;',
  '  float b = texture(uVel, vUv - vec2(0.0, uTx.y)).y, t = texture(uVel, vUv + vec2(0.0, uTx.y)).y;',
  '  o = vec4((r - l + t - b) * 0.5, 0.0, 0.0, 1.0);',
  '}'].join('\n');
var FS_JACOBI = [FS_HEAD, 'uniform sampler2D uPrs, uDiv; uniform vec2 uTx;',
  'void main(){',
  '  float s = texture(uPrs, vUv - vec2(uTx.x, 0.0)).x + texture(uPrs, vUv + vec2(uTx.x, 0.0)).x + texture(uPrs, vUv - vec2(0.0, uTx.y)).x + texture(uPrs, vUv + vec2(0.0, uTx.y)).x;',
  '  o = vec4((s - texture(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0);',
  '}'].join('\n');
var FS_PROJECT = [FS_HEAD, 'uniform sampler2D uPrs, uVel; uniform vec2 uTx; uniform float uH;',
  'void main(){',
  '  vec2 g = vec2(texture(uPrs, vUv + vec2(uTx.x, 0.0)).x - texture(uPrs, vUv - vec2(uTx.x, 0.0)).x, texture(uPrs, vUv + vec2(0.0, uTx.y)).x - texture(uPrs, vUv - vec2(0.0, uTx.y)).x);',
  // A breath of viscosity: this grid layout cannot see a one-cell zigzag in the
  // flow, so it has to be smoothed away or it beads the ink.
  '  vec2 v = texture(uVel, vUv).xy, m = (texture(uVel, vUv + uTx * vec2(1.0, 0.0)).xy + texture(uVel, vUv - uTx * vec2(1.0, 0.0)).xy + texture(uVel, vUv + uTx * vec2(0.0, 1.0)).xy + texture(uVel, vUv - uTx * vec2(0.0, 1.0)).xy) * 0.25;',
  '  o = vec4(mix(v, m, 1.0 - exp(-uH * 14.0)) - g * 0.5, 0.0, 1.0);',
  '}'].join('\n');

var FS_DYE = [FS_HEAD, NOISE, DROPS,
  'uniform sampler2D uDye, uVel; uniform vec2 uTx; uniform float uH, uKeep;',
  // Catmull-Rom in five bilinear taps: carries hairlines for half a minute
  // where plain bilinear would blur them away in two seconds.
  'vec4 crisp(vec2 uv){',
  '  vec2 s = uv / uTx, c = floor(s - 0.5) + 0.5, f = s - c;',
  '  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);',
  '  vec2 w12 = w1 + w2, a = (c - 1.0) * uTx, b = (c + w2 / w12) * uTx, d = (c + 2.0) * uTx;',
  '  vec4 m = texture(uDye, b);',
  '  float k0 = w12.x * w0.y, k1 = w0.x * w12.y, k2 = w12.x * w12.y, k3 = w3.x * w12.y, k4 = w12.x * w3.y;',
  '  vec4 r = texture(uDye, vec2(b.x, a.y)) * k0 + texture(uDye, vec2(a.x, b.y)) * k1 + m * k2 + texture(uDye, vec2(d.x, b.y)) * k3 + texture(uDye, vec2(b.x, d.y)) * k4;',
  '  r /= k0 + k1 + k2 + k3 + k4;',
  '  return clamp(r, m * 0.6, m * 1.25 + 0.01);',
  '}',
  'void main(){',
  '  vec2 p = vUv * uDim; vec4 ink = vec4(0.0); float got = 0.0;',
  '  float px = uTx.y * uDim.y;',
  '  for (int i = 0; i < MAXD; i++) {',
  '    if (i >= uN) break;',
  '    vec2 d = p - uA[i].xy; float r2 = max(dot(d, d), 1e-9), r = sqrt(r2);',
  '    if (r > uC[i].z * 4.0 + 0.5) continue;',
  '    float k = lobe(d / r, uB[i].w), a = uA[i].z * k;',
  '    float in1 = 1.0 - smoothstep(-px, px, r - sqrt(a));',
  '    if (in1 > 0.0) {',
  // Inside the water this drop added during this step: work out WHICH part of
  // the drop it is, so the rings are exact whatever the frame rate.
  '      float e = clamp(uA[i].w - r2 / (uB[i].x * k), 0.0, 1.0), s = sqrt(1.0 - e), n = uB[i].y, z = uB[i].w;',
  '      float q = s * n + 0.35 * sin(s * 9.0 + z) , fr = fract(q), id = floor(q);',
  '      float h1 = hash11(id + z * 3.1), h2 = hash11(id * 1.7 + z);',
  '      float body = smoothstep(0.0, 0.14, fr) * (1.0 - smoothstep(0.40 + 0.42 * h1, 0.55 + 0.42 * h1, fr));',
  '      if (n < 1.5) body = 1.0;',
  '      float line = smoothstep(0.80, 0.86, fr) * (1.0 - smoothstep(0.90, 0.96, fr));',
  '      float c = body * mix(0.30, 1.15, h2 * h2) * mix(0.8, 1.05, fr);',
  '      float gr = sin(q * 25.13 + 2.0 * sin(q * 5.0 + z)); c *= 1.0 - 0.34 * smoothstep(0.1, 0.95, gr) * step(1.5, n);',
  '      line *= step(0.35, h1); float other = step(0.62, fract(h2 * 7.3 + h1)), wash = step(0.8, fract(h1 * 5.1)) * c;',
  '      vec4 kind = uB[i].z < 0.5 ? vec4(c - wash, line * other, wash, line * (1.0 - other) * 0.7) : uB[i].z < 1.5 ? vec4(line * other, c, 0.0, line * (1.0 - other) * 0.7) : uB[i].z < 2.5 ? vec4(0.0, 0.0, c, 0.0) : vec4(0.0, 0.0, 0.0, c * 0.6);',
  '      ink = mix(ink, kind, in1); got = max(got, in1);',
  '    }',
  '    p = uA[i].xy + d * sqrt(max(0.0, 1.0 - a / r2));',
  '  }',
  '  vec2 v = texture(uVel, p / uDim).xy;',
  '  v = texture(uVel, (p - v * uH * 0.5) / uDim).xy;',
  '  vec4 old = crisp((p - v * uH) / uDim) * uKeep;',
  // Ink that has run up against the wall dissolves, so it never draws a frame.
  '  vec2 P = vUv * uDim, w = min(P, uDim - P); old *= exp(-uH * 2.2 * (1.0 - smoothstep(0.0, 0.05, min(w.x, w.y))));',
  '  o = max(mix(old, ink, got), 0.0);',
  '}'].join('\n');

// Quarter-size blurred copy of the ink, for shadows and broad relief.
var FS_LOW = [FS_HEAD, 'uniform sampler2D uTex; uniform vec2 uTx;',
  'void main(){',
  '  vec4 s = texture(uTex, vUv) * 4.0;',
  '  s += (texture(uTex, vUv + vec2(uTx.x, 0.0)) + texture(uTex, vUv - vec2(uTx.x, 0.0)) + texture(uTex, vUv + vec2(0.0, uTx.y)) + texture(uTex, vUv - vec2(0.0, uTx.y))) * 2.0;',
  '  s += texture(uTex, vUv + uTx) + texture(uTex, vUv - uTx) + texture(uTex, vUv + vec2(uTx.x, -uTx.y)) + texture(uTex, vUv + vec2(-uTx.x, uTx.y));',
  '  o = s / 16.0;',
  '}'].join('\n');

// The water surface: slope (xy) and height (z). Expanding rings from each drop
// over a slow swell.
var FS_WATER = [FS_HEAD, NOISE, 'uniform vec4 uR[' + MAXR + ']; uniform float uT, uSwell;',
  'float sw(vec2 p){ return vnoise3(vec3(p * 2.3, uT * 0.22)) + 0.45 * vnoise3(vec3(p * 5.1 + 9.0, uT * 0.4)); }',
  'void main(){',
  '  vec2 p = vUv * uDim; vec3 s = vec3(0.0);',
  '  for (int i = 0; i < ' + MAXR + '; i++) {',
  '    float age = uR[i].z, amp = uR[i].w * exp(-age * 1.35);',
  '    if (amp < 0.004) continue;',
  '    vec2 d = p - uR[i].xy; float r = length(d) + 1e-4, x = r - age * 0.62, w = 0.05 + age * 0.05;',
  '    float g = exp(-x * x / (w * w)) * amp / (1.0 + r * 1.6), k = 62.0 / (1.0 + age * 0.7), ph = x * k;',
  '    s.xy += d / r * g * cos(ph); s.z += g * sin(ph);',
  '  }',
  '  const float e = 0.03;',
  '  float c = sw(p);',
  '  s.xy += vec2(sw(p + vec2(e, 0.0)) - c, sw(p + vec2(0.0, e)) - c) / e * uSwell;',
  '  o = vec4(s, 1.0);',
  '}'].join('\n');

var FS_PICTURE = [FS_HEAD, NOISE,
  'uniform sampler2D uDye, uLow, uWater; uniform vec2 uTx, uLx; uniform float uT, uLit, uPunch, uCaus;',
  'uniform vec3 uInk0, uInk1, uInk2, uInk3, uFloor, uKey;',
  'float sum(vec4 d){ return d.x + d.y + d.z + d.w; }',
  'vec3 mixInk(vec4 d){ d = d * d + 1e-6; return (uInk0 * d.x + uInk1 * d.y + uInk2 * d.z + uInk3 * d.w) / sum(d); }',
  'void main(){',
  '  vec2 p = vUv * uDim; vec3 wt = texture(uWater, vUv).xyz;',
  '  vec2 uv = vUv + wt.xy * 0.012 / uDim;',
  '  vec4 d = texture(uDye, uv); float D = sum(d);',
  '  float l = sum(texture(uDye, uv - vec2(uTx.x, 0.0))), r = sum(texture(uDye, uv + vec2(uTx.x, 0.0)));',
  '  float b = sum(texture(uDye, uv - vec2(0.0, uTx.y))), t = sum(texture(uDye, uv + vec2(0.0, uTx.y)));',
  '  float ll = sum(texture(uLow, uv - vec2(uLx.x, 0.0))), lr = sum(texture(uLow, uv + vec2(uLx.x, 0.0)));',
  '  float lb = sum(texture(uLow, uv - vec2(0.0, uLx.y))), lt = sum(texture(uLow, uv + vec2(0.0, uLx.y)));',
  // The tray: dark glazed ceramic, with the ink's soft shadow and tinted light.
  '  float grain = fbm2(p * 26.0, 3) - 0.45, speck = 0.0;',
  '  vec3 col = uFloor * (1.0 + grain * 0.55 + speck * 0.9);',
  '  vec2 cq = p * 3.2 + wt.xy * 0.35; float n1 = vnoise3(vec3(cq + vec2(uT * 0.11, 0.0), uT * 0.17)), n2 = vnoise3(vec3(cq * 1.7 - vec2(0.0, uT * 0.13) + n1 * 1.4, uT * 0.21));',
  '  float ca = 1.0 - abs(n1 + n2 - 1.0) * 2.4; ca = max(ca, 0.0); ca *= ca;',
  '  col += uFloor * ca * uCaus * (0.6 + 5.0 * abs(wt.z));',
  '  vec4 sh = texture(uLow, vUv + vec2(-0.022, 0.030) / uDim);',
  '  col *= exp(-1.7 * sum(sh));',
  '  vec4 gl2 = texture(uLow, vUv); col += mixInk(gl2) * (1.0 - exp(-sum(gl2) * 0.7)) * 0.055 * uLit;',
  // Ink body. The curve pulls soft edges tight, as surface tension does, but a
  // thin wash still tints.
  '  float cover = mix(1.0 - exp(-D * 1.9), smoothstep(0.06, 0.40, D), 0.5);',
  '  vec3 base = mixInk(d); float lum = dot(base, vec3(0.2126, 0.7152, 0.0722));',
  '  vec3 deep = base * base / (max(base.r, max(base.g, base.b)) + 1e-3) * 0.30;',
  '  float dens = smoothstep(0.10, 0.98, D); dens = max(dens, 0.75 * d.w / (D + 1e-3) * smoothstep(0.0, 0.3, D));',
  '  vec3 body = mix(deep, base, dens);',
  '  body = mix(body, mix(base, vec3(lum), -0.15) * 1.35, smoothstep(0.8, 1.25, D) * 0.6);',
  '  vec2 fine = vec2(r - l, t - b), broad = vec2(lr - ll, lt - lb);',
  '  vec3 N = normalize(vec3(-(fine * 0.42 + broad * 1.7) - wt.xy * 0.34, 1.0));',
  '  vec3 L = normalize(vec3(-0.50, 0.62, 0.62));',
  '  float dif = clamp(dot(N, L) * 1.5 - 0.02, 0.0, 2.0);',
  '  col = mix(col, max(body, 0.0) * (0.30 + 0.74 * dif) * uLit, cover);',
  // Wet highlights: a tight sun glint and a long soft window, plus a thin lit
  // rim where the film ends.
  '  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0)); float nh = max(dot(N, H), 0.0);',
  '  float gloss = mix(0.35, 1.0, cover);',
  '  vec3 Rf = reflect(vec3(0.0, 0.0, -1.0), N);',
  '  float win = smoothstep(0.30, 0.46, Rf.y - Rf.x * 0.35) * (1.0 - smoothstep(0.62, 0.95, Rf.y - Rf.x * 0.35));',
  '  col += uKey * (pow(nh, 220.0) * 2.2 + win * 0.13) * gloss * (0.55 + 0.45 * uLit);',
  '  float edge = clamp(length(fine) * 1.8, 0.0, 1.0) * (1.0 - smoothstep(0.3, 0.9, D)) * smoothstep(0.03, 0.14, D);',
  '  col += base * edge * dif * 0.45 * uLit;',
  // Fresh wet ink carries the kick.
  '  col += base * dens * cover * uPunch * 0.35;',
  '  o = vec4(max(col, 0.0), 1.0);',
  '}'].join('\n');

// Mica dust: points on the water, carried by the same flow.
var VS_DUSTSTEP = ['#version 300 es', 'precision highp float; precision highp sampler2D;',
  'layout(location = 0) in vec4 aS;', 'out vec4 vS;', 'uniform sampler2D uVel; uniform vec2 uDim; uniform float uH, uT;',
  NOISE, DROPS,
  'void main(){',
  '  vec2 p = aS.xy; float life = aS.z - uH, id = aS.w;',
  '  p += textureLod(uVel, p / uDim, 0.0).xy * uH;',
  '  for (int i = 0; i < MAXD; i++) { if (i >= uN) break; vec2 d = p - uA[i].xy; p = uA[i].xy + d * sqrt(1.0 + uA[i].z / max(dot(d, d), 1e-5)); }',
  '  if (life <= 0.0 || p.x < -0.02 || p.y < -0.02 || p.x > uDim.x + 0.02 || p.y > uDim.y + 0.02) {',
  '    vec2 h = hash22(vec2(id * 913.7, fract(uT) * 517.3 + id * 7.1)); p = h * uDim; life = 5.0 + 11.0 * hash11(id * 77.7 + uT);',
  '  }',
  '  vS = vec4(p, life, id);',
  '}'].join('\n');
var FS_NONE = '#version 300 es\nprecision mediump float;\nout vec4 o;\nvoid main(){ o = vec4(0.0); }';
var VS_DUST = ['#version 300 es', 'precision highp float; precision highp sampler2D;',
  'layout(location = 0) in vec4 aS;', 'out float vA; out float vK;', 'uniform sampler2D uWater, uLow; uniform vec2 uDim; uniform float uPx, uT, uHat;',
  NOISE,
  'void main(){',
  '  float a = hash11(aS.w * 311.0), b = hash11(aS.w * 97.0);',
  '  vec2 s = textureLod(uWater, aS.xy / uDim, 0.0).xy;',
  '  vec4 lo = textureLod(uLow, aS.xy / uDim, 0.0); float ink = lo.x + lo.y + lo.z + lo.w;',
  // A flake flashes when its own tilt plus the water slope faces the light.
  '  float tilt = sin(uT * (0.5 + 1.3 * a) + a * 40.0 + (s.x - s.y) * 5.0);',
  '  float fl = pow(max(tilt, 0.0), 10.0);',
  '  vA = smoothstep(0.0, 1.5, aS.z) * (0.02 + fl * (0.45 + 4.0 * uHat)) * mix(0.10, 1.0, smoothstep(0.08, 0.5, ink)); vK = b;',
  '  gl_Position = vec4(aS.xy / uDim * 2.0 - 1.0, 0.0, 1.0);',
  '  gl_PointSize = max(uPx * (1.7 + 2.0 * b * b + fl * 1.6), 1.5);',
  '}'].join('\n');
var FS_DUST = ['#version 300 es', 'precision highp float;', 'in float vA; in float vK; out vec4 o; uniform vec3 uC0, uC1;',
  'void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); if (r > 1.0) discard; float g = (1.0 - r); o = vec4(mix(uC0, uC1, vK) * g * g * vA, 1.0); }'].join('\n');

// ── GPU: resources ──────────────────────────────────────────────────────────
var DUST_N = [2200, 1500, 900, 500, 300], JAC = [14, 12, 10, 8, 8];
var DYE_MAX = 720, VEL_RES = 176;
var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1.0, bloom: 0.42, threshold: 0.85, knee: 0.5, radius: 1.1, vignette: 0.42, grain: 0.03, aberration: 0, saturation: 1.06, time: 0 };

function bufNew(w, h, fmt) {
  var t = gl.createTexture(), fb = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('float target not supported');
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex: t, fbo: fb, w: w, h: h };
}
function bufFree(b) { if (b) { gl.deleteTexture(b.tex); gl.deleteFramebuffer(b.fbo); } }
function use(p) { gl.useProgram(p.prog); gl.uniform2f(p.u.uDim, DW, DH); return p.u; }
function tex(unit, loc, b) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, b.tex || b); gl.uniform1i(loc, unit); }
function into(b) { gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo); gl.viewport(0, 0, b.w, b.h); glDrawFullscreen(); }

function buildGL() {
  if (!glCaps.hdr) throw new Error('no float render targets');
  postInit({ samples: 0, depth: false, levels: 5 });
  var g = { p: {}, dye: null, dye2: null, vel: null, vel2: null, prs: null, prs2: null, div: null, curl: null, low: null, low2: null, water: null, dust: [], vao: [], tf: null, cur: 0 };
  var list = { copy: FS_COPY, seed: FS_SEED, curl: FS_CURL, vel: FS_VEL, div: FS_DIV, jac: FS_JACOBI, proj: FS_PROJECT, dye: FS_DYE, low: FS_LOW, water: FS_WATER, pic: FS_PICTURE };
  for (var k in list) g.p[k] = glProgram(GLSL_FULLSCREEN_VS, list[k], 'ink ' + k);
  g.p.step = glProgram(VS_DUSTSTEP, FS_NONE, 'dust step', ['vS']);
  g.p.dust = glProgram(VS_DUST, FS_DUST, 'dust');
  var data = new Float32Array(DUST_N[0] * 4);
  for (var i = 0; i < DUST_N[0]; i++) { data[i * 4] = Math.random() * DW; data[i * 4 + 1] = Math.random() * DH; data[i * 4 + 2] = Math.random() * 14; data[i * 4 + 3] = (i + 0.5) / DUST_N[0]; }
  for (i = 0; i < 2; i++) {
    g.vao[i] = gl.createVertexArray(); gl.bindVertexArray(g.vao[i]);
    g.dust[i] = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.dust[i]);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_COPY);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  }
  gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  g.tf = gl.createTransformFeedback();
  return g;
}

function copyTo(from, w, h, fmt) {
  var b = bufNew(w, h, fmt);
  if (from) { var u = use(G.p.copy); tex(0, u.uTex, from); into(b); bufFree(from); }
  return b;
}
// (Re)make buffers for the current tile. Ink survives a resize.
function sizeGL() {
  var short = Math.min(glW, glH), dS = Math.min(DYE_MAX, short) * gov.scale, big = Math.max(DW, DH);
  if (dS * big > 2048) dS = 2048 / big;
  var dw = Math.max(8, Math.round(dS * DW)), dh = Math.max(8, Math.round(dS * DH));
  if (!G.dye || G.dye.w !== dw || G.dye.h !== dh) {
    var fresh = !G.dye;
    G.dye = copyTo(G.dye, dw, dh, gl.RGBA16F);
    bufFree(G.dye2); G.dye2 = bufNew(dw, dh, gl.RGBA16F);
    var lw = Math.max(4, dw >> 2), lh = Math.max(4, dh >> 2);
    bufFree(G.low); G.low = bufNew(lw, lh, gl.RGBA16F);
    bufFree(G.low2); G.low2 = bufNew(lw, lh, gl.RGBA16F);
    bufFree(G.water); G.water = bufNew(Math.max(4, dw >> 1), Math.max(4, dh >> 1), gl.RGBA16F);
    if (fresh) { var u = use(G.p.seed); gl.uniform1f(u.uSeed, Math.random() * 40); into(G.dye); }
  }
  var vS = big > 3.6 ? VEL_RES * 3.6 / big : VEL_RES, vw = Math.max(8, Math.round(vS * DW)), vh = Math.max(8, Math.round(vS * DH));
  if (!G.vel || G.vel.w !== vw || G.vel.h !== vh) {
    G.vel = copyTo(G.vel, vw, vh, gl.RG16F); bufFree(G.vel2); G.vel2 = bufNew(vw, vh, gl.RG16F);
    bufFree(G.prs); G.prs = bufNew(vw, vh, gl.R16F); bufFree(G.prs2); G.prs2 = bufNew(vw, vh, gl.R16F);
    bufFree(G.div); G.div = bufNew(vw, vh, gl.R16F); bufFree(G.curl); G.curl = bufNew(vw, vh, gl.R16F);
  }
}

var uA = new Float32Array(MAXD * 4), uB = new Float32Array(MAXD * 4), uC = new Float32Array(MAXD * 4), uR = new Float32Array(MAXR * 4), uN = 0;
function packDrops(h) {
  uN = 0;
  for (var i = 0; i < MAXD; i++) {
    var d = drops[i];
    if (!d.on) continue;
    var e = d.e + (1.004 - d.e) * (1 - Math.exp(-h / d.tau));
    if (e >= 1) { e = 1; d.on = false; }
    var j = uN * 4; uN++;
    uA[j] = d.x; uA[j + 1] = d.y; uA[j + 2] = d.area * (e - d.e); uA[j + 3] = e;
    uB[j] = d.area; uB[j + 1] = d.rings; uB[j + 2] = d.ink; uB[j + 3] = d.seed;
    uC[j] = d.dx; uC[j + 1] = d.dy; uC[j + 2] = d.r; uC[j + 3] = d.rough;
    d.e = e;
  }
}
function sendDrops(u) {
  gl.uniform1i(u.uN, uN);
  if (uN > 0) { gl.uniform4fv(u.uA, uA); gl.uniform4fv(u.uB, uB); gl.uniform4fv(u.uC, uC); }
}

function simStep2(h) {
  var g = G, p = g.p, u, i, s, tx = 1 / g.vel.w, ty = 1 / g.vel.h;
  packDrops(h);
  u = use(p.curl); tex(0, u.uVel, g.vel); gl.uniform2f(u.uTx, tx, ty); gl.uniform1f(u.uRes, g.vel.h / DH); into(g.curl);
  u = use(p.vel); tex(0, u.uVel, g.vel); tex(1, u.uCurl, g.curl); tex(2, u.uWave, audTex.wave);
  gl.uniform2f(u.uTx, tx, ty); gl.uniform1f(u.uH, h);
  gl.uniform4f(u.uStir, stirAmp, swirl, fineAmp, calm ? 0.5 : 1.6); sendDrops(u); into(g.vel2);
  u = use(p.div); tex(0, u.uVel, g.vel2); gl.uniform2f(u.uTx, tx, ty); into(g.div);
  u = use(p.jac); gl.uniform2f(u.uTx, tx, ty); tex(1, u.uDiv, g.div);
  for (i = JAC[gov.level]; i > 0; i--) { tex(0, u.uPrs, g.prs); into(g.prs2); s = g.prs; g.prs = g.prs2; g.prs2 = s; }
  u = use(p.proj); tex(0, u.uPrs, g.prs); tex(1, u.uVel, g.vel2); gl.uniform2f(u.uTx, tx, ty); gl.uniform1f(u.uH, h); into(g.vel);
  // How long ink lasts: longest in a quiet bath, shorter when the tray is
  // filling up, so there is always clear water somewhere.
  var tau = lerp1(26, 13, clampOne(envLevel.v * 2.5)) / (1 + Math.max(0, coverage - 0.7) * 1.3);
  u = use(p.dye); tex(0, u.uDye, g.dye); tex(1, u.uVel, g.vel);
  gl.uniform2f(u.uTx, 1 / g.dye.w, 1 / g.dye.h); gl.uniform1f(u.uH, h); gl.uniform1f(u.uKeep, Math.exp(-h / tau)); sendDrops(u); into(g.dye2);
  s = g.dye; g.dye = g.dye2; g.dye2 = s;
  // Dust rides along.
  var n = 1 - g.cur;
  u = use(p.step); tex(0, u.uVel, g.vel); gl.uniform1f(u.uH, h); gl.uniform1f(u.uT, T % 100); sendDrops(u);
  gl.bindVertexArray(g.vao[g.cur]);
  gl.enable(gl.RASTERIZER_DISCARD);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, g.tf);
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, g.dust[n]);
  gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, DUST_N[gov.level]); gl.endTransformFeedback();
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
  gl.disable(gl.RASTERIZER_DISCARD);
  g.cur = n;
}
function lerp1(a, b, t) { return a + (b - a) * t; }
function clampOne(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

// ── Colours ─────────────────────────────────────────────────────────────────
var ink0 = new Float32Array(3), ink1 = new Float32Array(3), ink2 = new Float32Array(3), ink3 = new Float32Array(3);
var cFloor = new Float32Array(3), cKey = new Float32Array(3), inksReady = false;
function hueTurn(c, deg) {           // rotate about the grey axis
  var a = deg * Math.PI / 180, k = Math.cos(a), s = Math.sin(a) * 0.57735, m = (1 - k) / 3, r = c[0], g = c[1], b = c[2];
  c[0] = Math.max(0, r * (k + m) + g * (m - s) + b * (m + s));
  c[1] = Math.max(0, r * (m + s) + g * (k + m) + b * (m - s));
  c[2] = Math.max(0, r * (m - s) + g * (m + s) + b * (k + m));
}
function hueGap(a, b) {
  var la = colLuma(a) + 1e-4, lb = colLuma(b) + 1e-4;
  return Math.abs(a[0] / la - b[0] / lb) * 0.5 + Math.abs(a[1] / la - b[1] / lb) + Math.abs(a[2] / la - b[2] / lb) * 0.3;
}
function pickInks(theme) {
  colTheme(theme);
  if (inksReady && !colT.changed) return;
  inksReady = true;
  colSat(ink0, colT.accent, 1.35); colCap(colLift(ink0, 0.17), 0.5);
  colSat(ink1, colT.accent2, 1.35); colCap(colLift(ink1, 0.13), 0.42);
  if (hueGap(ink0, ink1) < 0.35) { hueTurn(ink1, 40); colLift(ink1, 0.1); }
  colSat(ink2, hueGap(colT.support, ink0) > hueGap(colT.contrast, ink0) ? colT.support : colT.contrast, 1.5);
  colLift(ink2, 0.2);
  if (hueGap(ink2, ink0) < 0.3 || hueGap(ink2, ink1) < 0.3) { hueTurn(ink2, -35); colLift(ink2, 0.2); }
  colMix(ink3, colT.highlight, colWhite, 0.35); colMix(ink3, ink3, ink0, 0.08); colLift(ink3, 0.68);
  colMix(cFloor, colT.bg, ink0, 0.02); colSat(cFloor, cFloor, 0.75); colLift(cFloor, 0.0085); colCap(cFloor, 0.012);
  colMix(cKey, colT.hot, colWhite, 0.6);
}

function drawGL(f, dt) {
  var u, i, steps, h;
  if (builtGen !== glGen) {
    try { G = null; G = buildGL(); sizeGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('inkdrop: ' + e.message); return; }
  }
  pickInks(f.theme);
  govBegin(gov);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  sizeGL();
  audTexUpdate(f);
  // One step whatever the frame rate, two only after a stall: a slow frame often means
  // the card is busy, so it must not ask for more passes. Every term is bounded at this h.
  steps = dt > 0.068 ? 2 : 1; h = Math.min(dt, 0.136) / steps;
  for (i = 0; i < steps; i++) simStep2(h);

  var g = G, p = g.p, lit = 0.80 + envLevel.v * 0.75 + inkGlow * 0.12;
  u = use(p.low); tex(0, u.uTex, g.dye); gl.uniform2f(u.uTx, 2.0 / g.dye.w, 2.0 / g.dye.h); into(g.low2);
  tex(0, u.uTex, g.low2); gl.uniform2f(u.uTx, 1.5 / g.low.w, 1.5 / g.low.h); into(g.low);
  u = use(p.water);
  for (i = 0; i < MAXR; i++) { var r = ripples[i]; uR[i * 4] = r.x; uR[i * 4 + 1] = r.y; uR[i * 4 + 2] = r.age; uR[i * 4 + 3] = r.age > 5 ? 0 : r.amp; }
  gl.uniform4fv(u.uR, uR); gl.uniform1f(u.uT, T % 2000); gl.uniform1f(u.uSwell, 0.045 + envBass.v * 0.10); into(g.water);

  var cap = Math.min(1, 1440 / Math.min(glW, glH)) * gov.scale;
  postResize(Math.round(glW * cap), Math.round(glH * cap));
  postBegin();
  u = use(p.pic); tex(0, u.uDye, g.dye); tex(1, u.uLow, g.low); tex(2, u.uWater, g.water);
  gl.uniform2f(u.uTx, 1 / g.dye.w, 1 / g.dye.h); gl.uniform2f(u.uLx, 1 / g.low.w, 1 / g.low.h);
  gl.uniform1f(u.uT, T % 2000); gl.uniform1f(u.uLit, lit); gl.uniform1f(u.uPunch, inkGlow); gl.uniform1f(u.uCaus, 1.1 + envLevel.v);
  gl.uniform3fv(u.uInk0, ink0); gl.uniform3fv(u.uInk1, ink1); gl.uniform3fv(u.uInk2, ink2); gl.uniform3fv(u.uInk3, ink3);
  gl.uniform3fv(u.uFloor, cFloor); gl.uniform3fv(u.uKey, cKey);
  glDrawFullscreen();
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  u = use(p.dust); tex(2, u.uWater, g.water); tex(1, u.uLow, g.low);
  gl.uniform1f(u.uPx, Math.min(post.scene.w, post.scene.h) / 720); gl.uniform1f(u.uT, T % 2000); gl.uniform1f(u.uHat, calm ? hatGlow * 0.3 : hatGlow);
  gl.uniform3fv(u.uC0, cKey); gl.uniform3fv(u.uC1, ink3);
  gl.bindVertexArray(g.vao[g.cur]); gl.drawArrays(gl.POINTS, 0, DUST_N[gov.level]);
  gl.disable(gl.BLEND);
  POST.time = T % 100;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// No fluid here: each drop is a stack of wobbly rings that spreads, drifts and
// is slowly drawn out along the current.
var CSS = ['', '', '', '', '', '', '', '', '', ''], cssReady = false;
function cssOf(c, k) {
  function v(x) { x = Math.min(1, x * k); x = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; return (x * 255 + 0.5) | 0; }
  return 'rgb(' + v(c[0]) + ',' + v(c[1]) + ',' + v(c[2]) + ')';
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, S = Math.min(w, h), i, k, a;
  pickInks(f.theme);
  if (!cssReady || colT.changed) { cssReady = true; CSS[0] = cssOf(ink0, 1); CSS[1] = cssOf(ink1, 1); CSS[2] = cssOf(ink2, 1); CSS[3] = cssOf(ink3, 1); CSS[4] = cssOf(cFloor, 1.6); CSS[5] = cssOf(cFloor, 0.35); CSS[6] = cssOf(ink0, 0.28); CSS[7] = cssOf(ink1, 0.28); CSS[8] = cssOf(ink2, 0.28); CSS[9] = cssOf(ink3, 0.28); }
  ctx.globalAlpha = 1;
  var bg = ctx.createRadialGradient(w / 2, h / 2, S * 0.1, w / 2, h / 2, Math.max(w, h) * 0.7);
  bg.addColorStop(0, CSS[4]); bg.addColorStop(1, CSS[5]);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  for (i = 0; i < BLOBS; i++) {
    var b = blobs[(blobNext + i) % BLOBS];
    if (b.life <= 0) continue;
    b.life -= dt;
    b.r += (b.to - b.r) * expK(dt, 0.35);
    b.to += b.to * 0.02 * dt;
    var sp = stirAmp * 0.7;
    b.x += Math.sin(swirl + b.y * 4.2 + b.seed * 0.1) * sp * dt;
    b.y += Math.cos(swirl * 0.8 + b.x * 3.1) * sp * dt;
    b.rot += Math.sin(swirl * 0.6 + b.seed) * 0.25 * dt;
    b.str += (0.10 + envBass.v * 0.3) * dt;
    if (b.life <= 0) continue;
    var fade = Math.min(1, b.life / b.span * 1.6), cr = Math.cos(b.rot), sr = Math.sin(b.rot);
    var sx = Math.sqrt(b.str), sy = 1 / sx, rings = b.to > 0.06 ? 7 : 2;
    ctx.strokeStyle = CSS[3];
    for (k = 0; k < rings; k++) {
      var rr = b.r * (1 - (k + 0.35 * Math.sin(k * 2.4 + b.seed)) / rings * 0.9) * S;
      if (rr <= 0) continue;
      ctx.fillStyle = k % 3 === 2 ? CSS[4] : CSS[k % 3 === 0 ? b.ink : b.ink + 6];
      ctx.beginPath();
      for (a = 0; a <= 44; a++) {
        var an = a / 44 * 6.28319;
        var q = rr * (1 + 0.13 * Math.sin(an * 3 + b.seed + swirl * 0.5) + 0.07 * Math.sin(an * 5 - b.seed * 2 + k * 0.8 + swirl));
        var lx = Math.cos(an) * q * sx, ly = Math.sin(an) * q * sy;
        ly += Math.sin(lx / S * 9 + b.seed) * rr * 0.12 * (b.str - 1);
        var X = b.x * S + lx * cr - ly * sr, Y = b.y * S + lx * sr + ly * cr;
        if (a === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
      }
      ctx.globalAlpha = fade * (b.ink === 3 ? 0.35 : 0.8);
      ctx.fill();
      if (k % 3 === 0) { ctx.lineWidth = Math.max(0.6, S * 0.003); ctx.globalAlpha = fade * 0.4; ctx.stroke(); }
    }
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  if (w >= h) { DW = w / h; DH = 1; } else { DW = 1; DH = h / w; }
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
