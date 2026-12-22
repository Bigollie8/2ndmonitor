// murmuration  -  tens of thousands of starlings over a marsh at dusk, moving as
// one creature that listens.
//
// How it works, back to front:
//   sky     a half-resolution HDR picture of the dusk: gradient, sun, two decks of cloud
//   sim     every bird is a position and a velocity on the GPU (transform feedback).
//           The flock is a folded SHEET wrapped around a guide curve. Neighbours on
//           the sheet stay neighbours, so headings line up, and wherever the sheet
//           folds over itself the birds pile up into the dark bands of a real flock.
//   mask    a small picture of just the silhouettes, used for the reflection in the
//           water and for the shafts of shade the flock throws through the haze
//   scene   sky + far bank + water, trees, birds, reeds, into the post chain
// The Canvas 2D fallback at the end flies the same guide curve with a small flock.
//
// Blocks between "KIT:" markers are pasted from docs/viz-kit/kit.js.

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
  '  c = max(mix(vec3(l), c, uB.z), 0.0);',   // saturation above 1 can go below zero, and pow() of that is undefined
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

function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smooth01(x) { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); }

// ── What the music does: shared by both renderers ───────────────────────────
var envBass = envNew(0.08, 0.60), envMid = envNew(0.10, 0.50), envTreble = envNew(0.04, 0.25);
var envLevel = envNew(0.15, 0.9), envAir = envNew(0.45, 5, 0.25);
var kick = beatNew(0.26), snare = beatNew(0.30), hat = beatNew(0.16, 0.09);
var idle = idleNew();
var PTS = 12;                                 // guide-curve control points
var S = {
  time: 0, reduced: false, air: 0.25, orbit: 0, wind: 0, cloud: 0, warp: 0, mean: 0, bassPulse: 0,
  fold: 0, foldTo: 0, twist: 0, twistTo: 0, flow: 0, glow: 0, band: -0.3, hit: -1, flashSeed: 0
};
// The last few kicks: x, y, z of the hole, age in seconds, strength.
var KICKS = 4, kicks = new Float32Array(KICKS * 4), kickPow = new Float32Array(KICKS), kickAt = 0;
// The last few hat ripples on the water: x (-1..1), distance, age, strength.
var RINGS = 4, rings = new Float32Array(RINGS * 4), ringAt = 0;
(function () { var i; for (i = 0; i < KICKS; i++) kicks[i * 4 + 3] = 99; for (i = 0; i < RINGS; i++) rings[i * 4 + 2] = 99; })();
var girth = new Float32Array(PTS);            // smoothed spectrum, one value per control point
var spine = new Float32Array(PTS * 4);        // x, y, z, radius

// The frame of the picture, re-solved from the tile's shape every frame.
//   tx, ty  tangent of the half field of view     hor  horizon height, 0..1
//   the flock hangs around distance D, `len` long and `amp` tall, turned by `tilt`
var V = { asp: 1, tx: 1, ty: 1, hor: 0.3, D: 40, cx: 0, cy: 8, len: 20, amp: 3, rad: 3, up: 0, sunX: 0.32, sunY: 0.05, eyeX: 0, eyeY: 0.9 };
function solveView(asp) {
  V.asp = asp;
  V.ty = 0.45 / Math.sqrt(Math.max(asp, 0.2));
  V.tx = V.ty * asp;
  var tall = smooth01((1.25 - asp) / 0.6), wide = smooth01((asp - 1.6) / 1.2);
  V.hor = lerp(lerp(0.27, 0.31, wide), 0.21, tall);
  var halfW = V.D * V.tx, sky = V.D * 2 * V.ty * (1 - V.hor);
  V.up = tall;
  V.cx = halfW * lerp(0.05, 0.0, tall);
  V.cy = V.eyeY + sky * lerp(lerp(0.52, 0.475, wide), 0.52, tall);
  V.len = lerp(halfW * 0.74, sky * 0.40, tall);
  V.amp = lerp(sky * lerp(0.17, 0.14, wide), halfW * 0.34, tall);
  V.rad = lerp(sky * lerp(0.26, 0.31, wide), halfW * 0.34, tall);
  V.sunX = lerp(lerp(0.33, 0.30, wide), 0.36, tall);
  V.sunY = lerp(0.075, 0.11, wide);
}

// Where the guide curve runs right now. Slow loops at unrelated speeds, so it
// never repeats; `fold` runs ahead a full step on a snare and the shape turns over.
function solveSpine() {
  var t = S.flow, p = S.fold, i;
  var spread = 0.62 + 0.38 * Math.sqrt(S.air);
  for (i = 0; i < PTS; i++) {
    var u = i / (PTS - 1) * 2 - 1;
    // The curve doubles back on itself here and there: that is what makes folds.
    var a = u * 0.92 + 0.20 * Math.sin(u * 3.6 + t * 0.23 + p) * (1 - 0.35 * u * u) + 0.07 * Math.sin(t * 0.11);
    var b = Math.sin(u * 2.3 + t * 0.31 + p * 1.0) * 0.75 + Math.sin(u * 4.4 - t * 0.21 + p * 0.6) * (0.30 + 0.30 * envMid.v);
    var c = Math.sin(u * 2.9 - t * 0.27 + p * 0.8 + 1.7);
    a *= V.len * spread; b *= V.amp * (0.85 + 0.35 * envMid.v); c *= V.len * 0.34;
    spine[i * 4] = V.cx + a * (1 - V.up) + b * V.up;
    spine[i * 4 + 1] = V.cy + b * (1 - V.up) + a * V.up;
    spine[i * 4 + 2] = -V.D + c;
    // Bass pulls the flock tight, its absence lets it out into a veil; the
    // spectrum, bass at one end and treble at the other, swells each part.
    var tight = 1.12 - 0.42 * clamp01(envBass.v * 1.5) - 0.10 * S.bassPulse;
    spine[i * 4 + 3] = V.rad * tight * (0.55 + 0.45 * S.air) * (0.62 + 1.25 * girth[i]);
  }
}
// A point on the curve (uniform cubic B-spline), the same maths as the shader.
var spOut = new Float32Array(4);
function spineAt(s) {
  var x = clamp01(s) * (PTS - 3), i = Math.min(PTS - 4, x | 0), f = x - i, g = 1 - f;
  var w0 = g * g * g / 6, w1 = (3 * f * f * f - 6 * f * f + 4) / 6, w2 = (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, w3 = f * f * f / 6;
  for (var k = 0; k < 4; k++) spOut[k] = spine[i * 4 + k] * w0 + spine[i * 4 + 4 + k] * w1 + spine[i * 4 + 8 + k] * w2 + spine[i * 4 + 12 + k] * w3;
  return spOut;
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, k;
  S.reduced = !!f.reducedMotion;
  var pace = S.reduced ? 0.4 : 1;
  envStep(envBass, b.bass || 0, dt); envStep(envMid, b.mid || 0, dt); envStep(envTreble, b.treble || 0, dt);
  var lv = f.level || 0, paused = f.playback && f.playback.playing === false && lv < 0.03;
  envStep(envLevel, lv, dt);
  // How many are flying: a quarter in silence, everyone when it is loud.
  envStep(envAir, paused ? 0.14 : 0.28 + 0.72 * smooth01((lv - 0.06) / 0.42), dt);
  S.air = envAir.v;
  idleStep(idle, lv, dt);
  audSpectrum(f, dt, 0.03, 0.25);
  beatStep(kick, o.kick || 0, dt, 0.28); beatStep(snare, o.snare || 0, dt, 0.35); beatStep(hat, o.hat || 0, dt, 0.14);
  S.time += dt;

  var mean = 0;
  for (i = 0; i < 64; i++) mean += audSpec[i];
  mean /= 64; S.mean = mean;
  for (i = 0; i < PTS; i++) {
    var lo = Math.floor(i * 60 / PTS), v = 0;
    for (k = 0; k < 5; k++) v = Math.max(v, audSpec[lo + k]);
    v = clamp01(0.30 + (v - mean) * 1.5);
    var rest = 0.32 + 0.16 * Math.sin(S.time * 0.37 + i * 1.3) + 0.08 * Math.sin(S.time * 0.23 - i * 0.7);
    v = lerp(v, rest, clamp01(1 - envLevel.v * 9));
    girth[i] += (v - girth[i]) * expK(dt, v > girth[i] ? 0.16 : 0.5);
  }

  S.flow += dt * pace * (0.75 + envLevel.v * 0.9);
  S.orbit += dt * pace * (0.17 + envLevel.v * 0.10 + envMid.v * 0.10);
  S.wind += dt * pace * (0.55 + envMid.v * 2.4);
  S.cloud += dt * (0.6 + envMid.v * 2.2) * pace;
  S.warp += dt * pace * (0.40 + envMid.v * 0.55);
  S.bassPulse = kick.pulse;
  S.glow += (clamp01(envLevel.v * 1.5) - S.glow) * expK(dt, 0.5);

  // Snare: the guide curve jumps ahead and the sheet rolls over.
  if (snare.hit && !S.reduced) { S.foldTo += 0.42 + 0.38 * snare.strength; S.twistTo += 0.55 + 0.6 * snare.strength; }
  S.fold += (S.foldTo - S.fold) * expK(dt, 0.36);
  S.twist += (S.twistTo - S.twist) * expK(dt, 0.34);

  solveSpine();

  // Kick: tear a hole somewhere in the flock, and send a dark turning wave out of it.
  S.hit = -1;
  for (i = 0; i < KICKS; i++) kicks[i * 4 + 3] += dt;
  if (kick.hit) {
    kickAt = (kickAt + 1) % KICKS;
    var q = spineAt(0.5 + 0.36 * Math.sin(kick.count * 2.4));
    kicks[kickAt * 4] = q[0]; kicks[kickAt * 4 + 1] = q[1]; kicks[kickAt * 4 + 2] = q[2]; kicks[kickAt * 4 + 3] = 0;
    kickPow[kickAt] = 0.45 + 0.75 * clamp01(kick.strength);
    if (!S.reduced) S.hit = kickAt;
  }
  // Every few seconds a turning wave runs the length of the flock by itself.
  S.band += dt * pace * 0.24;
  if (S.band > 1.35) S.band = -0.35;

  for (i = 0; i < RINGS; i++) rings[i * 4 + 2] += dt;
  if (hat.hit) {
    ringAt = (ringAt + 1) % RINGS;
    rings[ringAt * 4] = Math.sin(hat.count * 5.13) * 0.85;
    rings[ringAt * 4 + 1] = 0.35 + 0.5 * (0.5 + 0.5 * Math.sin(hat.count * 2.77));
    rings[ringAt * 4 + 2] = 0; rings[ringAt * 4 + 3] = 0.5 + 0.8 * hat.strength;
    S.flashSeed = (hat.count * 0.6180339) % 1;
  }
}

// ── Colours: a dusk built from the album cover ──────────────────────────────
// The picture lives on silhouette contrast, so brightness is fixed here and only
// the hue comes from the theme: horizon always bright, zenith always deep.
var C = {
  zen: new Float32Array(3), mid: new Float32Array(3), hor: new Float32Array(3), sun: new Float32Array(3),
  ink: new Float32Array(3), key: ''
};
var white3 = [1, 1, 1];
function setLuma(c, l) {
  colLift(c, l);
  var k = l / Math.max(colLuma(c), 1e-4);
  c[0] *= k; c[1] *= k; c[2] *= k;
  return c;
}
function solveColours(theme) {
  colTheme(theme);
  if (!colT.changed && C.key) return;
  C.key = 'x';
  colMix(C.zen, colT.bg, colT.accent2, 0.45); colSat(C.zen, C.zen, 1.3); setLuma(C.zen, 0.0085);
  colMix(C.mid, colT.accent2, colT.accent, 0.04); colSat(C.mid, C.mid, 1.25); setLuma(C.mid, 0.075);
  colMix(C.hor, colT.accent, colT.highlight, 0.15); colSat(C.hor, C.hor, 1.15); setLuma(C.hor, 0.30);
  colMix(C.sun, colT.highlight, white3, 0.35); setLuma(C.sun, 1);
  colMix(C.ink, colT.bg, C.mid, 0.10); setLuma(C.ink, 0.0022);
}

// ── Shaders ─────────────────────────────────────────────────────────────────
var FS_HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler2D;\n';
var VS_HEAD = '#version 300 es\nprecision highp float;\n';

// The camera is on a tripod and looks dead level; the horizon is placed by a lens
// shift, so trees stand straight and the water mirrors exactly about one line.
var GLSL_CAM = [
  'uniform vec3 uEye;',
  'uniform vec4 uPrj;',      // 1/tx, 1/ty, horizon in NDC, pixels per unit at distance 1
  'vec4 project(vec3 p){ vec3 q = p - uEye; float w = -q.z; return vec4(q.x * uPrj.x, q.y * uPrj.y + uPrj.z * w, 0.0, w); }',
  ''
].join('\n');

var FS_SKY = [
  FS_HEAD, GLSL_NOISE,
  'uniform vec4 uView;',     // aspect, horizon, sun x, sun height
  'uniform vec4 uT;',        // cloud time, glow, time, kick pulse
  'uniform vec3 uZen, uMid, uHor, uSun;',
  'in vec2 vUv; out vec4 o;',
    'void main(){',
  '  float y = abs(vUv.y - uView.y), e = y / (1.0 - uView.y);',
  '  float x = (vUv.x - 0.5) * uView.x, sx = (uView.z - 0.5) * uView.x;',
  '  vec2 sd = vec2(x - sx, y - uView.w);',
  '  float r = length(sd * vec2(0.8, 1.0));',
  '  vec3 c = mix(uHor, uMid, smoothstep(-0.08, 0.36, e - 0.10 * exp(-abs(x - sx) * 1.2)));',
  '  c = mix(c, uZen, smoothstep(0.30, 1.02, e + 0.05 * abs(x - sx)));',
  // Wide tiles reach far from the sun: a veil of afterglow keeps the sky behind the
  // flock light enough for dark birds to read against.
  '  float vl = (e - 0.60) / 0.34; c += mix(uMid, uHor, 0.14) * 1.35 * smoothstep(0.35, 1.25, abs(x - sx)) * exp(-vl * vl);',
  // Away from the sun the horizon cools down.
  '  c *= mix(1.0, 0.45, smoothstep(0.1, 2.0, abs(x - sx)) * (1.0 - e));',
  // Clouds live on a flat ceiling, so they streak and crowd together at the horizon.
  '  float d = 1.0 / (e * 1.25 + 0.17);',
  '  vec2 q = vec2(x * d, d * 2.1);',
  '  vec2 w1 = vec2(q.x * 0.62 - uT.x * 0.020, q.y * 0.95 + uT.x * 0.004);',
  '  vec2 wob = vec2(vnoise2(w1 * 1.1 + 7.0), vnoise2(w1 * 1.1 + 31.0)) - 0.5;',
  '  vec2 cp = w1 * vec2(0.85, 1.25) + wob * 1.3;',
  '  float n = fbm2(cp, 5);',
  '  float ns = fbm2(cp + vec2(clamp((sx - x) * 2.0, -1.0, 1.0) * 0.10, 0.20), 4);',   // one step toward the sun
  '  float low = smoothstep(0.42, 0.66, n) * smoothstep(0.03, 0.16, e);',
  '  float lit = clamp((n - ns) * 3.6 + 0.22, 0.0, 1.0);',
  '  float near = exp(-r * 1.55);',
  '  vec3 dark = mix(uMid, uZen, 0.62) * 0.75, glow = mix(mix(uMid * 1.9, uHor, clamp(near * 1.6 - 0.35, 0.0, 1.0)), uSun, 0.20 * near) * (0.55 + 1.5 * near);',
  '  c = mix(c, mix(dark, glow, lit * (0.22 + 0.78 * near)), low * (0.88 - 0.30 * e));',
  '  c += glow * smoothstep(0.40, 0.46, n) * (1.0 - smoothstep(0.46, 0.54, n)) * near * 0.55 * smoothstep(0.03, 0.16, e);',  // burning edges
  // A thin high deck, slower: combed ice cloud that still has the sun on it.
  '  vec2 w2 = vec2(q.x * 0.34 + q.y * 0.20 - uT.x * 0.008, q.y * 1.5);',
  '  float hi = fbm2(w2 * vec2(1.1, 2.0) + vnoise2(w2 * 0.7) * 1.4, 4);',
  '  hi = smoothstep(0.44, 0.82, hi) * smoothstep(0.10, 0.40, e) * (1.0 - low);',
  '  c += mix(uMid, uHor, clamp(near * 1.4 - 0.3, 0.0, 0.8)) * hi * 0.75 * (0.45 + 1.1 * near);',
  // The sun: a soft disc in thick haze and the light it spreads.
  '  float g = 0.85 + 0.55 * uT.y + 0.25 * uT.w;',
  '  c += uHor * exp(-r * 3.6) * 0.85 * g;',
  '  c += uSun * exp(-r * 11.0) * 0.8 * g;',
  '  float disc = 1.0 - smoothstep(0.052, 0.064, length(sd));',
  '  float bar = smoothstep(0.52, 0.66, vnoise2(vec2(x * 5.0 - uT.x * 0.03, y * 85.0)));',    // thin cloud drawn across it
  '  c += mix(uHor * 3.0, uSun * 2.2, smoothstep(-0.055, 0.045, sd.y)) * disc * (1.0 - low * 0.5) * (1.0 - 0.6 * bar * (1.0 - smoothstep(-0.04, 0.05, sd.y)));',
  '  c += uHor * exp(-e * 15.0) * (0.16 + 0.30 * uT.y);',     // the glow along the horizon
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Shafts: march toward the sun through the silhouette mask, so the flock throws
// long moving fingers of shade through the haze.
var FS_SHAFT = [
  FS_HEAD,
  'uniform sampler2D uMask;',
  'uniform vec4 uView;',
  'in vec2 vUv; out vec4 o;',
  'void main(){',
  '  vec2 sun = vec2(uView.z, uView.y + uView.w), s = (sun - vUv) / 15.0 * 0.85;',
  '  float j = fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.00584))));',
  '  vec2 p = vUv + s * j; float a = 0.0, w = 1.0, k = 0.0;',
  '  for (int i = 0; i < 14; i++){ vec2 m = texture(uMask, p).rg; a += w * (1.0 - min(1.0, m.r * 0.95 + m.g)); k += w; w *= 0.94; p += s; }',
  '  vec2 d = (vUv - sun) * vec2(uView.x, 1.0);',
  '  float r = length(d);',
  '  o = vec4(a / k * exp(-r * 1.7), a / k, 0.0, 1.0);',
  '}'
].join('\n');

// Everything that is not a bird, a branch or a reed: sky, stars, far bank, water.
var FS_SCENE = [
  FS_HEAD, GLSL_NOISE, GLSL_AUDIO,
  'uniform sampler2D uSky, uMask;',
  'uniform vec4 uView, uT, uM;',         // uM: treble, waveform amount, level, mirror shift
  'uniform vec4 uRing[4];',
  'uniform vec3 uZen, uMid, uHor, uSun, uInk;',
  'uniform vec2 uPan;',
  'uniform vec4 uRip; uniform vec2 uRipX;',   // how far each layer of ripples has run, 0..256
  // Value noise that repeats every 256 cells, so a drift that wraps at 256 has no seam.
  'float rnoise(vec2 p){',
  '  vec2 i = floor(p), f = p - i, a = mod(i, 256.0), b = mod(i + 1.0, 256.0); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(hash21(a), hash21(vec2(b.x, a.y)), f.x), mix(hash21(vec2(a.x, b.y)), hash21(b), f.x), f.y);',
  '}',
  'in vec2 vUv; out vec4 o;',
  // Silhouette heights of the far hills and the near bank above the horizon.
  'float hills(float x){ return 0.020 + 0.040 * vnoise2(vec2(x * 1.5 + 3.0 + uPan.x * 0.1, 1.0)) + 0.010 * vnoise2(vec2(x * 7.0, 4.0)); }',
  'float bank(float x){ x += uPan.x * 0.25; float b = vnoise2(vec2(x * 3.1, 9.0)); return 0.004 + 0.020 * b * b + 0.020 * smoothstep(0.40, 0.95, b) * (0.45 + 0.55 * vnoise2(vec2(x * 46.0, 2.0))) + 0.005 * vnoise2(vec2(x * 160.0, 6.0)); }',
  'vec3 land(vec3 c, float x, float y, float aa, float near){',
  '  float h = hills(x), b = bank(x);',
  '  c = mix(c, mix(uMid * 0.55, uHor, 0.34 + 0.30 * near), (1.0 - smoothstep(-aa, aa, y - h)) * 0.80);',
  '  c += uHor * 0.30 * exp(-y * 34.0) * (0.5 + near);',        // mist lying on the marsh
  '  return mix(c, mix(uInk, uHor, 0.055), 1.0 - smoothstep(-aa, aa, y - b));',
  '}',
  'void main(){',
  '  float y = vUv.y - uView.y, x = (vUv.x - 0.5) * uView.x, sx = (uView.z - 0.5) * uView.x;',
  '  float near = exp(-abs(x - sx) * 1.3), aa = max(fwidth(y), 1e-5);',
  '  if (y >= 0.0) {',
  '    vec3 c = texture(uSky, vUv).rgb;',
  '    float e = y / (1.0 - uView.y);',
  // The first stars. Each twinkles a whole number of times in the 2048 s the clock runs before it wraps.
  '    vec2 g = vec2(x, y) * 26.0, id = floor(g); vec2 h = hash22(id + 3.0);',
  '    float s = hash21(id * 1.7 + 9.0), tw = 0.6 + 0.4 * sin(uT.z * floor(489.0 + 978.0 * h.x) * 0.0030679616 + s * 60.0);',
  '    vec2 dv = (g - id - 0.15 - 0.7 * h) / 26.0;',
  '    float st = exp(-dot(dv, dv) / max(aa * aa * 0.9, 1e-7)) * step(0.80, s) * smoothstep(0.45, 1.0, e);',
  '    c += mix(uSun, uMid * 3.0, h.y) * st * tw * (0.35 + 1.2 * (s - 0.8) * 5.0) * (0.55 + 2.2 * uM.x);',
  '    o = vec4(land(c, x, y, aa, near), 1.0);',
  '    return;',
  '  }',
  // Water. q is depth below the horizon, 1/q is distance over the surface.
  '  float q = -y, u = q / uView.y, d = 1.0 / (q * 6.0 + 0.035);',
  '  vec2 p = vec2(x * d * 5.0, d * 7.0);',
  '  float fine = 1.0 - smoothstep(3.0, 18.0, d);',
  '  float n = rnoise(vec2(p.x * 0.55, p.y * 1.4 - uRip.x)) - 0.5;',
  '  n += (rnoise(vec2(p.x * 1.6 + 5.0, p.y * 3.4 + uRip.y)) - 0.5) * 0.6 * fine;',
  '  float n2 = rnoise(vec2(p.x * 3.6 - uRipX.x, p.y * 8.0 - uRip.z)) - 0.5;',
  '  float n3 = rnoise(vec2(p.x * 11.0 + uRipX.y, p.y * 21.0 - uRip.w)) - 0.5;',
  '  float ring = 0.0;',
  '  for (int i = 0; i < 4; i++){',
  '    vec4 r = uRing[i]; float qr = r.y * uView.y;',
  '    vec2 k = vec2(x - r.x * uView.x * 0.5, (q - qr) * 4.5) / (0.35 + r.y);',
  '    float rd = length(k), a = rd - r.z * 0.20;',
  '    ring += sin(a * 130.0) * exp(-a * a * 420.0) * r.w * exp(-r.z * 2.0) * smoothstep(0.0, 0.05, rd) * smoothstep(0.0, 0.12, r.z);',
  '  }',
  '  float amp = 0.020 + 0.085 * u;',
  '  float wv = wave(fract(q * 5.0 + 0.1)) * uM.y;',             // the live waveform shivers the mirror
  '  vec2 m = vec2(vUv.x + (n2 * 0.30 + n * 0.25) * amp / uView.x + (wv * 0.055 + ring * 0.010) * (0.35 + u) / uView.x, uView.y + abs(q * 1.45 + n * amp + ring * 0.022));',
  '  vec3 c = texture(uSky, m).rgb;',
  '  c = land(c, (m.x - 0.5) * uView.x, m.y - uView.y, 0.004 + 0.02 * u, near);',
  // Birds and trees, smeared downward the way rough water smears them.
  '  float mb = 0.0, mt = 0.0;',
  '  for (int i = 0; i < 4; i++){ float o1 = (float(i) - 1.0) * (0.006 + 0.022 * u); vec2 a = texture(uMask, m + vec2(n2 * 0.006, o1 + uM.w)).rg; mb += a.r; mt += texture(uMask, m + vec2(n2 * 0.006, o1)).g; }',
  '  c = mix(c, uInk * 2.0, min(1.0, mb * 0.25) * 0.72); c = mix(c, uInk * 2.0, min(1.0, mt * 0.25) * 0.85);',
  '  float fres = mix(0.92, 0.30, smoothstep(0.0, 1.0, u));',
  '  c = c * fres + uZen * 0.35;',
  // Glitter: facets that happen to tip the sun at you.
  '  float col = exp(-pow(abs(x - sx) / (0.05 + 0.34 * u), 2.0) * 1.4);',
  '  float gl1 = smoothstep(0.20, 0.40, n3 * 0.62 + n2 * 0.42 + n * 0.22 + ring * 0.22);',
  '  c += uSun * gl1 * (col * (1.5 + 1.6 * uT.y) + 0.05 * near) * (1.0 - 0.45 * u) * (1.0 - min(1.0, mt * 0.25));',
  '  c += mix(uHor, c * 2.0, 0.6) * max(ring, 0.0) * 0.30;',
  '  c += uHor * 0.22 * exp(-q * 60.0) * (0.4 + near);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// ── The flock ───────────────────────────────────────────────────────────────
var N_MAX = 32000;
var VS_SIM = [
  VS_HEAD,
  'layout(location = 0) in vec4 aA;',      // position, bank
  'layout(location = 1) in vec4 aB;',      // velocity, wing phase
  'layout(location = 2) in vec4 aR;',      // four random numbers
  'layout(location = 3) in vec4 aP;',      // perch: x across the frame, height, distance, sideways offset
  'out vec4 vA; out vec4 vB;',
  'uniform vec4 uSp[12];',
  'uniform vec4 uKick[4]; uniform float uPow[4];',
  'uniform vec4 uTm;',       // dt, orbit, warp time, reset
  'uniform vec4 uFl;',       // flying share, twist, treble, 1 / bird count
  'uniform vec4 uMi;',       // band position, index of a kick that landed this frame, tan(half fov x), speed
  'uniform vec4 uGe;',       // mean radius, stand-up amount, extra orbit per speed step, slow twist phase
  'uniform vec4 uBx;',       // frame at distance 1: half width, sky height, eye height, eye x
  'void main(){',
  '  float dt = uTm.x, rank = (float(gl_VertexID) + 0.5) * uFl.w;',
  '  float fly = smoothstep(0.0, 0.035, uFl.x * 1.036 - rank);',
  // Its place on the sheet: a disc that slowly turns in its own plane.
  '  float r = sqrt(aR.x), th = aR.y * 6.2831853 + uTm.y + uGe.z * floor(aR.w * 200.0);',
  '  float s = 0.5 + 0.5 * r * cos(th), v = r * sin(th), w = (aR.z + aR.w - 1.0);',
  '  s += 0.030 * sin(s * 17.0 + uTm.z * 1.3) + 0.018 * sin(s * 31.0 - uTm.z * 1.9 + v * 3.0);',   // knots
  '  float x = clamp(s, 0.0, 1.0) * 9.0; int i = int(min(floor(x), 8.0)); float f = x - float(i), g = 1.0 - f;',
  '  vec4 a = uSp[i], b = uSp[i + 1], c = uSp[i + 2], d = uSp[i + 3];',
  '  vec4 sp = (a * (g * g * g) + b * (3.0 * f * f * f - 6.0 * f * f + 4.0) + c * (-3.0 * f * f * f + 3.0 * f * f + 3.0 * f + 1.0) + d * (f * f * f)) / 6.0;',
  '  vec3 tn = normalize((a * (-g * g) + b * (3.0 * f * f - 4.0 * f) + c * (-3.0 * f * f + 2.0 * f + 1.0) + d * (f * f)).xyz + vec3(1e-4, 0.0, 0.0));',
  '  vec3 e1 = normalize(cross(tn, vec3(0.05, 0.1, 1.0))), e2 = cross(e1, tn);',
  '  float tw = uFl.y + (s - 0.5) * 3.4 + 0.7 * sin(uGe.w + s * 3.0);',
  '  vec3 N = e1 * cos(tw) + e2 * sin(tw), B = e2 * cos(tw) - e1 * sin(tw);',
  // Curl the sheet across its width, then fold the space it sits in.
  '  float cu = v * v - 0.35;',
  '  vec3 T = sp.xyz + sp.w * (N * v * 1.12 + B * (w * 0.30 + cu * 0.75 * sin(s * 5.0 + uTm.z * 0.7)));',
  '  float k = 6.0 / uGe.x * 0.5, tm = uTm.z;',
  '  vec3 q = T * k * vec3(0.55, 0.8, 0.8);',
  '  T += uGe.x * 0.34 * vec3(sin(q.y * 1.1 + tm * 0.9 + v), sin(q.x * 0.62 + tm * 0.7 + v * 1.6), sin(q.x * 0.5 - q.y * 0.9 - tm * 0.6) * 1.8);',
  '  q = T * k;',
  '  T += uGe.x * 0.12 * vec3(sin(q.y * 1.9 - tm * 1.3), sin(q.x * 1.7 + q.z + tm * 1.1), sin(q.y * 1.5 + tm));',
  // A loose fringe: a few birds keep a wider berth.
  '  T += (vec3(aR.w, aR.x, aR.y) - 0.5) * uGe.x * 1.6 * pow(aR.z, 9.0);',
  // Turn back softly before leaving the picture, and never fly into the marsh.
  '  float dz = max(-T.z, 6.0); vec2 lo = vec2(-0.93 * uBx.x, 0.07 * uBx.y) * dz, hi = vec2(0.93 * uBx.x, 0.85 * uBx.y) * dz, so = 0.16 * uBx.y * vec2(dz);',
  '  vec2 e = T.xy - vec2(uBx.w, uBx.z), ov = max(e - (hi - so), 0.0), un = max(lo + so - e, 0.0);',
  '  e += -ov + so * (1.0 - exp(-ov / so)) + un - so * (1.0 - exp(-un / so)); T.xy = e + vec2(uBx.w, uBx.z);',
  '  vec3 perch = vec3(aP.x * uMi.z * aP.z + aP.w, aP.y, -aP.z);',
  '  vec3 pos = aA.xyz, vel = aB.xyz;',
  '  if (uTm.w > 0.5) { vA = vec4(fly > 0.5 ? T : perch, 0.0); vB = vec4(uMi.w, 0.0, 0.0, aR.w * 6.2831853); return; }',
  '  vec3 goal = mix(perch, T, step(0.5, fly)), to = goal - pos;',
  '  float dist = length(to), home = (1.0 - fly);',
  '  float sit = home * (1.0 - smoothstep(0.05, 1.2, dist));',
  '  vec3 want = to * mix(2.3, 1.3, home);',
  '  float sl = length(want), top = mix(26.0, 9.0, home) * uMi.w;',
  '  want *= min(1.0, top / max(sl, 1e-3));',
  // Rising and landing birds do not travel in straight lines.
  '  float far = smoothstep(2.0, 7.0, dist);',
  '  vec3 z = pos * 0.55 + aR.xyz * 1.5;',
  '  vec3 fl = vec3(sin(z.y * 1.3 + tm * 2.0) + sin(z.z * 0.9 - tm), sin(z.x * 1.1 + tm * 1.7) + sin(z.z * 1.2 + tm * 0.8), sin(z.x * 0.9 - tm * 1.4) + sin(z.y * 1.2));',
  '  want += fl * (0.25 + 1.6 * uFl.z + 1.5 * far) * (1.0 - sit) * uMi.w;',
  '  want.y += 9.0 * fly * (1.0 - smoothstep(0.0, 0.10, (pos.y - uBx.z) / (uBx.y * max(-pos.z, 6.0))));',   // the marsh is close: pull up
  // Kicks: an outward shove in the instant it lands, and a turning wave after.
  '  float bank = 0.0; vec3 shove = vec3(0.0);',
  '  for (int n = 0; n < 4; n++){',
  '    vec3 dv = pos - uKick[n].xyz; dv.z *= 0.45; float dl = length(dv), R = uGe.x * 1.05 * (0.6 + 0.5 * uPow[n]);',
  '    float hole = exp(-dl * dl / (R * R)) * step(0.9, uMi.w);',
  '    if (float(n) == uMi.y) shove += dv / max(dl, 0.2) * hole * uPow[n] * uGe.x * 8.5;',
  '    float ag = uKick[n].w; want += dv / max(dl, 0.2) * hole * uPow[n] * uGe.x * 2.6 * exp(-ag * 3.2);',
  '    float ph = (dl - ag * uGe.x * 5.0) / (uGe.x * 0.42);',
  '    bank += exp(-ph * ph) * uPow[n] * exp(-ag * 1.7);',
  '  }',
  '  float bd = (s - uMi.x) / 0.055; bank = min(1.2, bank + 0.85 * exp(-bd * bd)) * fly;',
  '  vel += (want - vel) * (1.0 - exp(-dt / mix(0.22, 0.4, home)));',
  '  vel += shove * fly;',
  // A kick may throw birds upward, but they run out of climb before the top of the picture.
  '  float sky = uBx.y * max(-pos.z, 6.0), room = clamp((0.95 * sky - (pos.y - uBx.z)) / (0.16 * sky), 0.0, 1.0);',
  '  pos += vel * vec3(1.0, vel.y > 0.0 ? room : 1.0, 1.0) * dt;',
  '  vA = vec4(pos, aA.w + (bank - aA.w) * (1.0 - exp(-dt / (bank > aA.w ? 0.05 : 0.22))));',
  '  float glide = smoothstep(0.2, 0.75, sin(aB.w * 0.071 + aR.x * 40.0));',
  '  float ph = aB.w > 6283.18531 ? aB.w - 6283.18531 : aB.w;',   // whole turns: hours of flapping keep their precision
  '  vB = vec4(vel, ph + dt * mix(mix(19.0, 5.0, glide) + 8.0 * aR.w, 0.0, sit));',
  '}'
].join('\n');

// One bird: nine triangles, eleven corners. x is across the wings, z is forward.
// Starling proportions: pointed swept wings, a short body and a short fanned tail.
var BIRD_POS = new Float32Array([
  0, 0, 0.50,  -0.085, 0, 0.24,  0.085, 0, 0.24,  -0.075, 0, -0.08,  0.075, 0, -0.08,
  -0.12, 0, -0.46,  0.12, 0, -0.46,  -0.44, 0, 0.27,  0.44, 0, 0.27,  -1.0, 0, -0.12,  1.0, 0, -0.12
]);
var BIRD_IDX = new Uint16Array([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6, 1, 7, 3, 7, 9, 3, 2, 4, 8, 8, 4, 10]);
var GLSL_BIRD = [
  'layout(location = 0) in vec3 aV;',
  'layout(location = 4) in vec4 aA;',
  'layout(location = 5) in vec4 aB;',
  'layout(location = 6) in vec4 aR;',
  'uniform vec4 uBd;',       // half wingspan, smallest half span in pixels, flash seed, flash strength
  'uniform vec4 uSn;',       // sun direction as seen from the eye (x, y at distance 1), haze, unused
  'out vec4 vC;'
].join('\n');
var VS_BIRD = [
  VS_HEAD, GLSL_CAM, GLSL_BIRD,
  'uniform vec3 uHor, uSun, uInk;',
  'void main(){',
  '  vec3 vel = aB.xyz; float sp = length(vel);',
  '  float sit = 1.0 - smoothstep(0.12, 0.9, sp);',
  '  vec3 f = normalize(vel + vec3(0.05, 0.0, 0.01)); f = normalize(mix(f, normalize(vec3(aR.y - 0.5, 0.75, 0.12)), sit));',
  '  vec3 rt = normalize(cross(f, vec3(0.0, 1.0, 0.03))), up = cross(rt, f);',
  '  float roll = aA.w * 1.25 + (aR.x - 0.5) * 0.7; vec3 r2 = rt * cos(roll) + up * sin(roll), u2 = up * cos(roll) - rt * sin(roll);',
  '  float dist = max(uEye.z - aA.z, 0.5), size = uBd.x * (0.86 + 0.28 * aR.y) * (1.0 + 0.16 * aA.w);',
  '  float px = size * uPrj.w / dist, grow = max(1.0, uBd.y / px); size *= grow;',
  '  float fa = sin(aB.w) * 0.75 + 0.12, ax = abs(aV.x), sx = aV.x * mix(cos(fa), 0.16, sit);',
  '  vec3 p = aA.xyz + size * (r2 * sx + u2 * (ax * sin(fa) * (0.7 + 0.5 * ax) * (1.0 - sit)) + f * aV.z);',
  '  gl_Position = project(p); if (dist < 1.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);',
  '  float haze = 1.0 - exp(-max(dist - 32.0, 0.0) * uSn.z);',
  '  float a = (0.80 + 0.20 * min(aA.w, 1.0)) / (grow * grow) * (1.0 - 0.55 * haze);',
  // A bird that banks toward the sun catches it. Near the sun everyone glows a little.
  '  vec2 dir = (aA.xy - uEye.xy) / dist - uSn.xy; float near = exp(-dot(dir, dir) * 9.0);',
  '  float pick = step(fract(aR.x * 57.31 + aR.w * 13.7 + uBd.z), 0.013) * uBd.w * (1.0 - sit);',
  '  float glint = pick * (0.45 + 0.75 * near) + near * smoothstep(0.75, 1.0, sin(aB.w)) * step(0.93, aR.z) * 0.7;',
  '  vec3 c = mix(uInk, uHor, haze * 0.14 + near * 0.05);',
  '  vC = vec4(c * a + uSun * glint * 3.2, a);',     // premultiplied, so a glint adds light
  '}'
].join('\n');
var FS_FLAT = [FS_HEAD, 'in vec4 vC; out vec4 o; void main(){ o = vC; }'].join('\n');

// The same birds as soft dots in the little silhouette picture.
var VS_DOT = [
  VS_HEAD, GLSL_CAM,
  'layout(location = 4) in vec4 aA;',
  'uniform vec4 uBd;',
  'out vec4 vC;',
  'void main(){',
  '  float dist = max(uEye.z - aA.z, 1.5), half1 = max(1.0, 0.62 * uBd.x * uPrj.w / dist);',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;',
  '  vec4 p = project(aA.xyz); p.xy += c * half1 * uBd.yz * p.w;',
  '  gl_Position = p;',
  '  float cov = 0.62 * uBd.x * uPrj.w / dist / half1;',
  '  vC = vec4(0.62 * cov * cov, 0.0, 0.0, 1.0);',
  '}'
].join('\n');

// Trees: flat branches on the far bank. aT = tree x across the frame, sideways
// offset, height, distance; aQ = across the branch, stiffness.
var VS_TREE = [
  VS_HEAD, GLSL_CAM,
  'layout(location = 0) in vec4 aT;',
  'layout(location = 1) in vec2 aQ;',
  'uniform vec4 uWd;',       // wind time, wind strength, tan(half fov x), 1 for the mask
  'uniform vec3 uHor, uInk;',
  'out vec4 vC;',
  'void main(){',
  '  float sw = sin(uWd.x * 1.3 + aT.y * 0.9 + aT.z * 0.5) * aQ.y * aQ.y * (0.03 + 0.16 * uWd.y);',
  '  gl_Position = project(vec3(aT.x * uWd.z * aT.w + aT.y + sw, aT.z, -aT.w));',
  '  float hz = clamp((aT.w - 20.0) / 150.0, 0.0, 0.6);',
  '  vC = uWd.w > 0.5 ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(mix(uInk, uHor, hz * 0.35), 1.0);',
  '}'
].join('\n');

// Reeds: one curved ribbon, instanced. Three depths; the nearest is out of focus.
var REED_SEG = 15, N_REED = 1700, N_FAR = 0;
var VS_REED = [
  VS_HEAD, GLSL_CAM,
  'layout(location = 0) in vec2 aV;',      // -1..1 across, 0..1 along
  'layout(location = 4) in vec4 aI;',      // x across the frame, distance, height, seed
  'layout(location = 5) in vec4 aJ;',      // width, lean, kind (0 leaf, 1 plume), blur
  'uniform vec4 uWd;',
  'uniform vec4 uSn;',
  'uniform vec3 uHor, uInk, uSun;',
  'out vec4 vC; out vec3 vE;',
  'void main(){',
  '  float t = aV.y, xw = aI.x * uWd.z * aI.y;',
  '  float gust = sin(xw * 0.55 - uWd.x * 1.7) * 0.5 + sin(xw * 0.21 - uWd.x * 0.9 + 2.0) * 0.5;',
  '  float bend = aJ.y + (0.05 + 0.20 * uWd.y) * (gust + 0.35) + 0.035 * sin(uWd.x * 4.1 + aI.w * 40.0) * (0.4 + uWd.y);',
  '  float leaf = 1.0 - aJ.z;',
  '  vec3 p = vec3(xw + aI.z * bend * t * t, aI.z * (t - (0.16 + 0.5 * leaf) * bend * bend * t * t * t), -aI.y);',
  '  float w = mix((1.0 - t) * 0.9 + 0.1, 0.42 + 2.3 * smoothstep(0.74, 0.83, t) * sqrt(clamp((1.0 - t) * 9.0, 0.0, 1.0)), aJ.z) * aJ.x;',
  '  float px = w * uPrj.w / aI.y, soft = max(aJ.w * uPrj.w * 0.0065, 0.75), wide = px + soft;',
  '  p.x += aV.x * wide * aI.y / uPrj.w;',
  '  if (uWd.w > 0.5) { p.y = -p.y; p.x += 0.05 * sin(p.y * 24.0 + uWd.x * 3.0 + aI.w * 6.0) * min(1.0, -p.y * 3.0); }',   // in the water
  '  gl_Position = project(p);',
  '  float nx = (p.x / aI.y - uSn.x) * 1.7, near = exp(-nx * nx);',
  '  float hz = clamp((aI.y - 4.0) / 60.0, 0.0, 1.0);',
  '  vec3 c = mix(uInk * 1.2, uHor, hz * 0.30);',
  '  vE = vec3(aV.x * wide, px, soft);',
  '  float rim = near * t * t * (0.05 + 0.20 * aJ.z * smoothstep(0.7, 0.85, t));',
  '  vC = vec4(c + mix(uHor, uSun, 0.3) * rim * (0.5 + 0.8 * uSn.w), min(1.0, px * 2.2 / soft) * (uWd.w > 0.5 ? 0.42 * (1.0 - 0.7 * t) : 1.0));',
  '}'
].join('\n');
var FS_REED = [
  FS_HEAD, 'in vec4 vC; in vec3 vE; out vec4 o;',
  'void main(){ float a = 1.0 - smoothstep(vE.y - vE.z, vE.y + vE.z, abs(vE.x)); a *= vC.a; o = vec4(vC.rgb * a, a); }'
].join('\n');

// The shafts go over everything behind the reeds.
var FS_HAZE = [
  FS_HEAD, 'uniform sampler2D uShaft; uniform vec4 uT; uniform vec3 uHor, uSun; in vec2 vUv; out vec4 o;',
  'void main(){ vec2 s = texture(uShaft, vUv).rg; o = vec4(mix(uHor, uSun, 0.25) * s.r * (0.20 + 0.24 * uT.y + 0.10 * uT.w), 0.0); }'
].join('\n');

// ── Models built in code ────────────────────────────────────────────────────
var rndS = 0x1b873593;
function rnd() { rndS ^= rndS << 13; rndS ^= rndS >>> 17; rndS ^= rndS << 5; return (rndS >>> 0) / 4294967296; }

// Bare winter trees. `tips` collects places a bird would sit.
var tips = [], perches = [];
function growTree(out, tx, dist, height, seedLean) {
  function seg(x0, y0, x1, y1, w0, w1, s0, s1) {
    w0 = Math.max(w0, 0.016); w1 = Math.max(w1, 0.013);
    var dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l;
    var a = [x0 - nx * w0, y0 - ny * w0, s0], b = [x0 + nx * w0, y0 + ny * w0, s0], c = [x1 - nx * w1, y1 - ny * w1, s1], d = [x1 + nx * w1, y1 + ny * w1, s1];
    [a, b, c, c, b, d].forEach(function (p) { out.push(tx, p[0], p[1], dist, 0, p[2]); });
  }
  function grow(x, y, ang, len, w, depth) {
    var steps = depth < 2 ? 4 : 3, i, x1, y1, w1;
    for (i = 0; i < steps; i++) {
      ang += (rnd() - 0.5) * 0.34 + (depth > 2 ? 0.03 * (ang > 0 ? -1 : 1) : 0);
      x1 = x + Math.sin(ang) * len / steps; y1 = y + Math.cos(ang) * len / steps; w1 = w * (1 - 0.34 / steps * 1.5);
      seg(x, y, x1, y1, w, w1, y / height, y1 / height);
      if (depth < 6 && i > 0 && rnd() < 0.55) grow(x1, y1, ang + (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.5), len * (0.45 + rnd() * 0.2), w1 * 0.55, depth + 2);
      x = x1; y = y1; w = w1;
    }
    if (depth >= 3) tips.push([tx, y, dist, x]);
    if (depth >= 6 || w < 0.006) return;
    var n = rnd() < 0.3 ? 3 : 2, sp = 0.32 + rnd() * 0.22;
    for (i = 0; i < n; i++) grow(x, y, ang + (n === 2 ? (i ? sp : -sp) : (i - 1) * sp * 1.2) + (rnd() - 0.5) * 0.2, len * (0.70 + rnd() * 0.16), w * 0.71, depth + 1);
  }
  grow(0, 0.2, seedLean, height * 0.27, height * 0.024, 0);
}
function buildTrees() {
  var v = [];
  tips.length = 0; rndS = 0x1b873593;
  growTree(v, 0.66, 44, 9.0, -0.05);
  growTree(v, 0.83, 54, 6.4, 0.08);
  growTree(v, -0.80, 66, 5.2, 0.05);
  return new Float32Array(v);
}

function attrib(loc, buf, size, stride, off, div) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
  if (div) gl.vertexAttribDivisor(loc, 1);
}
function buffer(data, use) {
  var b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, data, use || gl.STATIC_DRAW);
  return b;
}

function buildFlock() {
  var stat = new Float32Array(N_MAX * 8), i, k;
  for (i = 0; i < N_MAX; i++) {
    for (k = 0; k < 4; k++) stat[i * 8 + k] = rnd();
    // Some roost in the trees, some along the far bank, the rest in the reeds.
    var pick = rnd();
    if (pick < 0.10 && tips.length) {
      var tp = tips[(rnd() * tips.length) | 0];
      stat[i * 8 + 4] = tp[0]; stat[i * 8 + 5] = tp[1] + 0.08; stat[i * 8 + 6] = tp[2]; stat[i * 8 + 7] = tp[3];
    } else if (pick < 0.50 || !perches.length) {
      stat[i * 8 + 4] = rnd() * 2.3 - 1.15; stat[i * 8 + 5] = 0.88 + rnd() * 0.22; stat[i * 8 + 6] = 48 + rnd() * 24; stat[i * 8 + 7] = 0;
    } else {
      var pc = perches[(rnd() * perches.length) | 0], up = 0.35 + 0.65 * Math.sqrt(rnd());
      stat[i * 8 + 4] = pc[0]; stat[i * 8 + 5] = pc[2] * up; stat[i * 8 + 6] = pc[1]; stat[i * 8 + 7] = pc[2] * pc[5] * up * up + (rnd() - 0.5) * 0.12;
    }
  }
  var sb = buffer(stat), vb = buffer(BIRD_POS), fl = { buf: [], upd: [], bird: [], dot: [], cur: 0, fresh: true };
  var ib = gl.createBuffer(), zero = new Float32Array(N_MAX * 8);
  for (k = 0; k < 2; k++) fl.buf.push(buffer(zero, gl.DYNAMIC_COPY));
  for (k = 0; k < 2; k++) {
    var a = gl.createVertexArray(); gl.bindVertexArray(a);
    attrib(0, fl.buf[k], 4, 32, 0); attrib(1, fl.buf[k], 4, 32, 16); attrib(2, sb, 4, 32, 0); attrib(3, sb, 4, 32, 16);
    fl.upd.push(a);
    var b = gl.createVertexArray(); gl.bindVertexArray(b);
    attrib(0, vb, 3, 0, 0); attrib(4, fl.buf[k], 4, 32, 0, 1); attrib(5, fl.buf[k], 4, 32, 16, 1); attrib(6, sb, 4, 32, 0, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    if (!k) gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, BIRD_IDX, gl.STATIC_DRAW);
    fl.bird.push(b);
    var c = gl.createVertexArray(); gl.bindVertexArray(c);
    attrib(4, fl.buf[k], 4, 32, 0, 1);
    fl.dot.push(c);
  }
  gl.bindVertexArray(null);
  return fl;
}

function buildReeds() {
  var strip = new Float32Array((REED_SEG + 1) * 4), i;
  for (i = 0; i <= REED_SEG; i++) {   // most of the joints go into the seed head, which has the shape
    var at = i < 7 ? i / 7 * 0.74 : 0.74 + 0.26 * (i - 7) / (REED_SEG - 7);
    strip[i * 4] = -1; strip[i * 4 + 1] = at; strip[i * 4 + 2] = 1; strip[i * 4 + 3] = at;
  }
  // They grow in stands: each stand is a fan of blades leaning out from its
  // middle, taller toward the edges of the frame, with open water in between.
  var list = [], made = 0;
  function stand(layer, x, d, n, r) {
    var edge = Math.min(1, Math.abs(x + 0.10) * 1.1), size = 0.65 + rnd() * 0.45;
    for (var j = 0; j < n && made < N_REED; j++, made++) {
      var o = (rnd() + rnd() + rnd()) / 1.5 - 1, plume = rnd() < (layer === 2 ? 0.30 : 0.36) ? 1 : 0, k = 1 - 0.45 * o * o;
      var h = (layer === 0 ? 0.95 : layer === 1 ? 0.62 + 0.34 * edge : 0.66 + 0.40 * edge * edge) * size * k * (0.62 + 0.45 * rnd()) * (plume ? 1.06 : 0.86);
      var dd = d * (1 + (rnd() - 0.5) * 0.12);
      list.push([x + o * r, dd, h, rnd(), (plume ? 0.0060 : 0.0080) * (0.65 + rnd() * 0.7) * (layer === 0 ? 1.8 : layer === 1 ? 1.15 : 1),
        o * (plume ? 0.22 : 0.55) + (rnd() - 0.45) * (plume ? 0.16 : 0.7), plume, layer === 2 ? 2.2 / dd : 0]);
    }
  }
  for (i = 0; i < 46; i++) stand(0, rnd() * 2.4 - 1.2, 15 + rnd() * 20, 9 + rnd() * 16, 0.02 + rnd() * 0.05);
  for (i = 0; i < 24; i++) { var sx = rnd() * 2 - 1; sx = 1.15 * (sx < 0 ? -1 : 1) * Math.pow(Math.abs(sx), 0.7); if (Math.abs(sx + 0.38) < 0.17) sx -= 0.36; stand(1, sx, 6.2 + rnd() * 7, 14 + rnd() * 22, 0.03 + rnd() * 0.06); }
  N_FAR = made;
  for (i = 0; i < 18; i++) { var sy = i / 17 * 2 - 1; if (Math.abs(sy) < 0.34) continue; stand(2, sy * 1.15 + (rnd() - 0.5) * 0.12, 3.0 + rnd() * 1.7, (10 + rnd() * 14) * (0.55 + 0.75 * Math.abs(sy)), 0.07 + rnd() * 0.08); }
  N_REED = made;
  perches = list.filter(function (b) { return b[1] > 14; });
  list.sort(function (a, b) { return b[1] - a[1]; });
  var data = new Float32Array(N_REED * 8);
  for (i = 0; i < N_REED; i++) data.set(list[i], i * 8);
  var vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  attrib(0, buffer(strip), 2, 0, 0);
  var ib = buffer(data);
  attrib(4, ib, 4, 32, 0, 1); attrib(5, ib, 4, 32, 16, 1);
  gl.bindVertexArray(null);
  return vao;
}

// ── WebGL frame ─────────────────────────────────────────────────────────────
var gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1, bloom: 0.55, threshold: 0.95, knee: 0.5, radius: 1.1, vignette: 0.50, grain: 0.026, aberration: 0, saturation: 1.2, time: 0 };
var Q_BIRDS = [1, 0.85, 0.7, 0.55, 0.42], Q_MSAA = [4, 4, 4, 2, 0];
var G = null, glFailed = false, builtGen = -1;

function buildGL() {
  // A restored context comes back with every extension switched off.
  glCaps.hdr = !!gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('OES_texture_float_linear');
  glCaps.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  postInit({ samples: 4, levels: 5, depth: false });
  var g = { gen: glGen };
  g.sky = glProgram(GLSL_FULLSCREEN_VS, FS_SKY, 'sky');
  g.shaft = glProgram(GLSL_FULLSCREEN_VS, FS_SHAFT, 'shafts');
  g.scene = glProgram(GLSL_FULLSCREEN_VS, FS_SCENE, 'scene');
  g.haze = glProgram(GLSL_FULLSCREEN_VS, FS_HAZE, 'haze');
  g.sim = glProgram(VS_SIM, '#version 300 es\nprecision lowp float;\nout vec4 o;\nvoid main(){ o = vec4(0.0); }', 'flock', ['vA', 'vB']);
  g.bird = glProgram(VS_BIRD, FS_FLAT, 'bird');
  g.dot = glProgram(VS_DOT, FS_FLAT, 'dot');
  g.tree = glProgram(VS_TREE, FS_FLAT, 'tree');
  g.reed = glProgram(VS_REED, FS_REED, 'reed');
  g.skyRT = rtNew({}); g.maskRT = rtNew({ hdr: false }); g.shaftRT = rtNew({ hdr: false });
  var tr = buildTrees();
  g.treeCount = tr.length / 6;
  g.trees = gl.createVertexArray(); gl.bindVertexArray(g.trees);
  var tb = buffer(tr); attrib(0, tb, 4, 24, 0); attrib(1, tb, 2, 24, 16);
  gl.bindVertexArray(null);
  g.reeds = buildReeds();
  g.flock = buildFlock();
  return g;
}

// Clocks sent to the shaders are wrapped here, in double precision, so nothing gets
// coarse or jumps after hours of play. The shaders only ever use wind and warp inside
// sin() at multiples of 0.1, and orbit in 200 whole speed steps, so these wraps have no seam.
var TAU = Math.PI * 2, WRAP10 = TAU * 10;
function setCam(u, h) {
  gl.uniform3f(u.uEye, V.eyeX, V.eyeY, 0);
  gl.uniform4f(u.uPrj, 1 / V.tx, 1 / V.ty, V.hor * 2 - 1, h * 0.5 / V.ty);
}
function setSky(u) {
  gl.uniform4f(u.uView, V.asp, V.hor, V.sunX, V.sunY);
  gl.uniform4f(u.uT, S.cloud, S.glow, S.time % 2048, S.reduced ? 0 : kick.pulse);
  gl.uniform3fv(u.uZen, C.zen); gl.uniform3fv(u.uMid, C.mid); gl.uniform3fv(u.uHor, C.hor); gl.uniform3fv(u.uSun, C.sun); gl.uniform3fv(u.uInk, C.ink);
}

// One pass down to 20 frames a second, so easing to 30 for a game does not double the work.
// Below that, two: no pass is ever longer than 0.05 s, the longest this simulation took before,
// which is what keeps a hard kick from throwing a bird past the top of the sky.
function stepFlock(n, dt) {
  var fl = G.flock, u = G.sim.u, steps = dt > 0.05 ? 2 : 1, h = Math.min(dt, 0.1) / steps;
  gl.useProgram(G.sim.prog);
  gl.uniform4fv(u.uSp, spine);
  gl.uniform4fv(u.uKick, kicks); gl.uniform1fv(u.uPow, kickPow);
  gl.uniform4f(u.uFl, S.air, (S.twist + S.flow * 0.10) % TAU, envTreble.v, 1 / n);
  gl.uniform4f(u.uGe, V.rad * (0.62 + 0.38 * S.air), V.up, S.orbit * 0.001 % TAU, S.flow * 0.23 % TAU);
  gl.uniform4f(u.uBx, V.tx, 2 * V.ty * (1 - V.hor), V.eyeY, V.eyeX);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.enable(gl.RASTERIZER_DISCARD);
  for (var i = 0; i < steps; i++) {
    var dst = 1 - fl.cur;
    gl.uniform4f(u.uTm, h, S.orbit * 0.9 % TAU, S.warp % WRAP10, fl.fresh ? 1 : 0);
    gl.uniform4f(u.uMi, S.band, i ? -1 : S.hit, V.tx, S.reduced ? 0.45 : 1);
    gl.bindVertexArray(fl.upd[fl.cur]);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, fl.buf[dst]);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, N_MAX);
    gl.endTransformFeedback();
    fl.cur = dst; fl.fresh = false;
  }
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
}

function drawTrees(mask, h) {
  gl.useProgram(G.tree.prog);
  setCam(G.tree.u, h);
  gl.uniform4f(G.tree.u.uWd, S.wind % WRAP10, clamp01(envMid.v * 1.4), V.tx, mask ? 1 : 0);
  gl.uniform3fv(G.tree.u.uHor, C.hor); gl.uniform3fv(G.tree.u.uInk, C.ink);
  gl.bindVertexArray(G.trees);
  gl.drawArrays(gl.TRIANGLES, 0, G.treeCount);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('murmuration: ' + e.message); return; }
  }
  solveColours(f.theme);
  govBegin(gov);
  var q = gov.scale * Math.min(1, 1440 / glH), w = Math.max(8, Math.round(glW * q)), h = Math.max(8, Math.round(glH * q)), u;
  postSamples(Q_MSAA[gov.level]);
  postResize(w, h);
  rtResize(G.skyRT, w >> 1, h >> 1);
  var mw = Math.max(4, Math.round(w * 0.36)), mh = Math.max(4, Math.round(h * 0.36));
  rtResize(G.maskRT, mw, mh); rtResize(G.shaftRT, mw >> 1, mh >> 1);
  audTexUpdate(f);

  // Small tiles get fewer, larger birds; the flock covers the same sky.
  var n = Math.round(N_MAX * Math.max(0.24, Math.min(1, Math.sqrt(w * h / 1.5e6))) * Q_BIRDS[gov.level]);
  var span = 0.146 * Math.sqrt(N_MAX / n) * (0.75 + 0.25 * Math.sqrt(V.rad / 3.4));
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(false);
  stepFlock(n, dt);

  rtBind(G.skyRT);
  gl.useProgram(G.sky.prog); setSky(G.sky.u);
  glDrawFullscreen();

  // Silhouettes, small.
  rtBind(G.maskRT);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  drawTrees(true, mh);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
  gl.useProgram(G.dot.prog); setCam(G.dot.u, mh);
  gl.uniform4f(G.dot.u.uBd, span, 2 / mw, 2 / mh, 0);
  gl.bindVertexArray(G.flock.dot[G.flock.cur]);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  gl.disable(gl.BLEND);

  rtBind(G.shaftRT);
  gl.useProgram(G.shaft.prog); setSky(G.shaft.u);
  gl.uniform1i(G.shaft.u.uMask, 0); glBindTex(0, G.maskRT.tex);
  glDrawFullscreen();

  postBegin();
  gl.useProgram(G.scene.prog); u = G.scene.u; setSky(u);
  gl.uniform1i(u.uSky, 0); gl.uniform1i(u.uMask, 1); gl.uniform1i(u.uWave, 2); gl.uniform1i(u.uSpec, 3);
  glBindTex(3, audTex.spec); glBindTex(2, audTex.wave); glBindTex(1, G.maskRT.tex); glBindTex(0, G.skyRT.tex);
  gl.uniform4f(u.uM, envTreble.v, 0.25 + 0.75 * clamp01(envLevel.v * 1.6), envLevel.v, V.eyeY / (V.D * V.ty));
  gl.uniform4fv(u.uRing, rings);
  gl.uniform2f(u.uPan, V.eyeX * 0.02, 0);
  var T = S.time;
  gl.uniform4f(u.uRip, T * 0.55 % 256, T * 0.8 % 256, T * 1.2 % 256, T * 2.1 % 256); gl.uniform2f(u.uRipX, T * 0.3 % 256, T * 0.9 % 256);
  glDrawFullscreen();

  drawTrees(false, h);

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  var sx = (V.sunX * 2 - 1) * V.tx, sy = V.sunY * 2 * V.ty;
  gl.useProgram(G.bird.prog); u = G.bird.u; setCam(u, h);
  gl.uniform4f(u.uBd, span, 1.0 * q * Math.max(1, glH / 1080), S.flashSeed, hat.pulse * (S.reduced ? 0.8 : 2.2));
  gl.uniform4f(u.uSn, sx, sy, 0.008, 0);
  gl.uniform3fv(u.uHor, C.hor); gl.uniform3fv(u.uSun, C.sun); gl.uniform3fv(u.uInk, C.ink);
  gl.bindVertexArray(G.flock.bird[G.flock.cur]);
  gl.drawElementsInstanced(gl.TRIANGLES, BIRD_IDX.length, gl.UNSIGNED_SHORT, 0, n);

  gl.useProgram(G.haze.prog); setSky(G.haze.u);
  gl.uniform1i(G.haze.u.uShaft, 0); glBindTex(0, G.shaftRT.tex);
  glDrawFullscreen();

  gl.useProgram(G.reed.prog); u = G.reed.u; setCam(u, h);
  var wd = clamp01(envMid.v * 1.4);
  gl.uniform4f(u.uSn, sx, sy, 0, S.glow);
  gl.uniform3fv(u.uHor, C.hor); gl.uniform3fv(u.uSun, C.sun); gl.uniform3fv(u.uInk, C.ink);
  gl.bindVertexArray(G.reeds);
  gl.uniform4f(u.uWd, S.wind % WRAP10, wd, V.tx, 1);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (REED_SEG + 1) * 2, N_FAR);
  gl.uniform4f(u.uWd, S.wind % WRAP10, wd, V.tx, 0);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (REED_SEG + 1) * 2, N_REED);

  POST.time = S.time;
  POST.exposure = 0.98 + 0.10 * S.glow;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same dusk and the same guide curve, flown by 700 birds.
var B2 = 700, F2 = {
  x: new Float32Array(B2), y: new Float32Array(B2), vx: new Float32Array(B2), vy: new Float32Array(B2), r: new Float32Array(B2 * 4),
  reeds: new Float32Array(90 * 5), ready: false, key: '', sky: null, sun: null, water: null, ink: '', hor: '', pale: '', far: '', hx: 0, hy: 0
};
function css(c, a) {
  function v(x) { x = clamp01(x); return Math.round(255 * Math.pow(x, 1 / 2.2)); }
  return 'rgba(' + v(c[0]) + ',' + v(c[1]) + ',' + v(c[2]) + ',' + a + ')';
}
function build2d(ctx, w, h, hy) {
  var i, tmp = [0, 0, 0], sx = V.sunX * w, sy = hy - V.sunY * h;
  F2.sky = ctx.createLinearGradient(0, 0, 0, hy);
  F2.sky.addColorStop(0, css(C.zen, 1)); F2.sky.addColorStop(0.55, css(C.mid, 1)); F2.sky.addColorStop(1, css(C.hor, 1));
  F2.sun = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.9);
  F2.sun.addColorStop(0, css(C.sun, 1)); F2.sun.addColorStop(0.065, css(C.sun, 0.95)); F2.sun.addColorStop(0.08, css(C.sun, 0.5));
  F2.sun.addColorStop(0.3, css(C.hor, 0.4)); F2.sun.addColorStop(1, css(C.hor, 0));
  F2.water = ctx.createLinearGradient(0, hy, 0, h);
  colScale(tmp, C.hor, 0.75); F2.water.addColorStop(0, css(tmp, 1));
  F2.water.addColorStop(0.5, css(C.mid, 1)); F2.water.addColorStop(1, css(C.zen, 1));
  F2.ink = css(C.ink, 1); F2.hor = css(C.hor, 1); F2.pale = css(C.sun, 1);
  colMix(tmp, C.mid, C.hor, 0.35); F2.far = css(tmp, 1);
  if (F2.ready) return;
  for (i = 0; i < B2 * 4; i++) F2.r[i] = rnd();
  for (i = 0; i < 90; i++) {
    var a = rnd() * 2 - 1;
    F2.reeds[i * 5] = 0.5 + 0.5 * (a < 0 ? -1 : 1) * Math.pow(Math.abs(a), 0.65); F2.reeds[i * 5 + 1] = 0.16 + 0.24 * rnd() + 0.12 * Math.abs(a);
    F2.reeds[i * 5 + 2] = (rnd() - 0.5) * 0.12; F2.reeds[i * 5 + 3] = rnd(); F2.reeds[i * 5 + 4] = 0.004 + 0.004 * rnd();
  }
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, k, j;
  if (!(w > 0 && h > 0)) return;
  solveColours(f.theme);
  var hy = h * (1 - V.hor), key = colT.k0 + colT.k1 + colT.k2 + colT.k5 + colT.k6 + w + 'x' + h;
  if (F2.key !== key) { build2d(ctx, w, h, hy); F2.key = key; }
  ctx.globalAlpha = 1;
  ctx.fillStyle = F2.sky; ctx.fillRect(0, 0, w, hy + 1);
  ctx.fillStyle = F2.water; ctx.fillRect(0, hy, w, h - hy);
  // Cloud streaks.
  for (i = 0; i < 9; i++) {
    var cw = w * (0.22 + 0.05 * (i % 4)), cx = ((i * 0.381 * w + S.cloud * (3 + i) * 0.6) % (w + cw * 2)) - cw, cy = hy * (0.12 + 0.088 * i);
    ctx.globalAlpha = 0.10 + 0.012 * i;
    ctx.fillStyle = i % 2 ? F2.hor : F2.far;
    ctx.beginPath(); ctx.ellipse(cx, cy, cw, h * (0.030 - 0.002 * i), 0, 0, 6.2832); ctx.fill();
  }
  ctx.globalAlpha = 0.65 + 0.35 * S.glow;
  ctx.fillStyle = F2.sun; ctx.fillRect(0, 0, w, h);
  // Glitter under the sun, shivering with the waveform.
  var wave = f.waveform, sx = V.sunX * w;
  ctx.fillStyle = F2.pale;
  for (i = 0; i < 22; i++) {
    var gy = i / 22, wv = wave && wave.length ? (wave[(i * 41) % wave.length] - 128) / 128 : 0;
    var gw = w * (0.012 + 0.05 * gy) * (0.6 + 0.4 * Math.sin(S.time * (1.1 + i * 0.13) + i * 2.4));
    ctx.globalAlpha = (0.30 + 0.35 * S.glow) * (1 - gy * 0.7);
    ctx.fillRect(sx - gw + wv * w * 0.03 + Math.sin(i * 5.1) * w * 0.02 * gy, hy + 2 + gy * (h - hy), gw * 2, Math.max(1, h * 0.004));
  }
  // Far bank.
  ctx.globalAlpha = 1; ctx.fillStyle = F2.ink;
  ctx.beginPath(); ctx.moveTo(0, hy + 1);
  for (i = 0; i <= 48; i++) ctx.lineTo(w * i / 48, hy - h * (0.006 + 0.012 * (0.5 + 0.5 * Math.sin(i * 0.9) * Math.sin(i * 0.37 + 1)) + 0.003 * Math.sin(i * 4.1)));
  ctx.lineTo(w, hy + 1); ctx.closePath(); ctx.fill();

  // Birds: one path. Distances are world units, as on the GPU.
  var px = h * 0.5 / V.ty, size = Math.max(1.6, h * 0.0085), R = F2.r, ease = expK(dt, S.reduced ? 0.8 : 0.34), turn = expK(dt, 0.12);
  ctx.beginPath();
  for (i = 0; i < B2; i++) {
    var r0 = R[i * 4], r1 = R[i * 4 + 1], r2 = R[i * 4 + 2], r3 = R[i * 4 + 3], tx, ty, fly = (i + 0.5) / B2 < S.air;
    if (fly) {
      var rr = Math.sqrt(r0), th = r1 * 6.2832 + S.orbit * (0.9 + 0.2 * r3), v = rr * Math.sin(th), s = 0.5 + 0.5 * rr * Math.cos(th), q = spineAt(s);
      var tw = S.twist + S.flow * 0.1 + (s - 0.5) * 3.4, off = q[3] * (v * Math.cos(tw) + (r2 + r3 - 1) * 0.4);
      var X = q[0] + off * V.up + V.rad * 0.25 * Math.sin(q[1] * 0.5 + S.warp + v), Y = q[1] + off * (1 - V.up) + V.rad * 0.25 * Math.sin(q[0] * 0.3 + S.warp * 0.8 + v * 1.6), Z = -q[2];
      if (!S.reduced) for (k = 0; k < KICKS; k++) {
        var dx = X - kicks[k * 4], dy = Y - kicks[k * 4 + 1], dl = Math.hypot(dx, dy) || 1, g = V.rad * 0.9, push = kickPow[k] * g * Math.exp(-dl * dl / (g * g) - kicks[k * 4 + 3] * 3);
        X += dx / dl * push; Y += dy / dl * push;
      }
      tx = w / 2 + (X - V.eyeX) / Z * px; ty = Math.max(h * 0.03, hy - (Y - V.eyeY) / Z * px);
    } else { tx = r0 * w; ty = hy + h * (0.02 + 0.1 * r1); }
    if (!F2.ready) { F2.x[i] = tx; F2.y[i] = ty; }
    var ox = F2.x[i], oy = F2.y[i], nx = ox + (tx - ox) * ease, ny = oy + (ty - oy) * ease;
    F2.x[i] = nx; F2.y[i] = ny;
    F2.vx[i] += ((nx - ox) / dt - F2.vx[i]) * turn; F2.vy[i] += ((ny - oy) / dt - F2.vy[i]) * turn;
    var sp = Math.hypot(F2.vx[i], F2.vy[i]), fx = sp > 0.5 ? F2.vx[i] / sp : 1, fy = sp > 0.5 ? F2.vy[i] / sp : 0;
    var sz = size * (0.7 + 0.6 * r2), wing = fly || sp > 6 ? sz * (0.55 + 0.45 * Math.sin(S.time * (11 + 5 * r3) + r1 * 40)) + sz * 0.3 : sz * 0.25;
    ctx.moveTo(nx + fx * sz * 0.5, ny + fy * sz * 0.5);
    ctx.lineTo(nx - fy * wing - fx * sz * 0.3, ny + fx * wing - fy * sz * 0.3 - wing * 0.4);
    ctx.lineTo(nx - fx * sz * 0.15, ny - fy * sz * 0.15);
    ctx.lineTo(nx + fy * wing - fx * sz * 0.3, ny - fx * wing - fy * sz * 0.3 - wing * 0.4);
    ctx.closePath();
  }
  F2.ready = true;
  ctx.fillStyle = F2.ink; ctx.fill();

  // Reeds.
  ctx.beginPath();
  for (j = 0; j < 90; j++) {
    var bx = F2.reeds[j * 5] * w, bh = F2.reeds[j * 5 + 1] * h, sd = F2.reeds[j * 5 + 3], bw = F2.reeds[j * 5 + 4] * h;
    var lean = bh * (F2.reeds[j * 5 + 2] + (0.05 + 0.18 * envMid.v) * Math.sin(S.wind * 1.4 - bx * 0.006 + sd * 2)), top = h - bh;
    ctx.moveTo(bx - bw, h);
    ctx.quadraticCurveTo(bx, h - bh * 0.5, bx + lean, top);
    ctx.quadraticCurveTo(bx + lean * 0.7 + bw * 2.2, top + bh * 0.12, bx + lean * 0.62 + bw * 0.6, top + bh * 0.22);
    ctx.quadraticCurveTo(bx + bw, h - bh * 0.4, bx + bw, h);
  }
  ctx.fill();
}

// ── Frame loop ──────────────────────────────────────────────────────────────
viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  var w = f.size.width, h = f.size.height;
  if (w > 0 && h > 0) solveView(w / h);
  // A tripod in a light breeze: just enough drift for the reeds to slide past the trees.
  V.eyeX = 0.38 * Math.sin(S.time * 0.071) + 0.12 * Math.sin(S.time * 0.173);
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f, dt);
});
