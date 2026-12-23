// Meteor shower - a clear night in a mountain valley.
//
// Real geometry: a snow-capped range (height field), conifers, low banks and a
// lit tent beside a lake. The lake is a true planar mirror: the whole world is
// drawn a second time upside down into a half-size target and the water shader
// bends it with ripples. Above, about 22,000 stars and a Milky Way baked once.
//
// Meteors are all parallel in space, so in perspective they fan out of one
// radiant. A trail is not a fading line but a record of time: every point on
// it knows how long ago the head went by, and cools, widens and drifts from that.
//
// Treble = shower rate. Snare = fast white crossers. Kick = an accent-coloured
// fireball, a ring on the lake and the tent lamp; every few seconds a kick
// drops the great bolide, which lights the mountains. Bass = ripples and
// airglow. Mids = Milky Way and mist. Hats = twinkle. Level = depth of sky.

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

// ===========================================================================
// Shared state: audio, layout, meteors. Both renderers read this.
// Sky positions are "tan-plane" coordinates: x right, y up from the horizon,
// both divided by depth. A direction is (x, y, -1).
// ===========================================================================
var T = 0, RM = false;
var eBass = envNew(0.07, 0.9), eMid = envNew(0.15, 0.8), eTre = envNew(0.03, 0.4), eLev = envNew(0.35, 1.4);
var kick = beatNew(0.3, 0.2), snare = beatNew(0.36, 0.22), hat = beatNew(0.2, 0.06), idle = idleNew();
var lamp = 0.5, mistX = 0, flowT = 0;
var emit = 0, idleIn = 0.25, bolideCool = 0, fireCool = 0, bolideSide = 1, kickRef = 0.4;

var CAM_H = 1.25;
var LY = { asp: 0, ta: 0.36, hy: -0.42, edge: 1, top: 0.5, rx: 0.2, ry: 0.35, roll: 0 };
function mix(a, b, t) { return a + (b - a) * t; }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function sstep(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }

function layout(asp) {
  if (Math.abs(asp - LY.asp) < 0.002) return false;
  LY.asp = asp;
  var w = sstep(1.5, 2.9, asp), t = 1 - sstep(0.7, 1.7, asp);
  LY.ta = mix(mix(0.44, 0.36, w), 0.60, t);
  LY.ta = Math.min(LY.ta, 1.55 / asp);
  LY.hy = mix(mix(-0.44, -0.42, w), -0.54, t);
  LY.edge = LY.ta * asp;
  LY.top = LY.ta * (1 - LY.hy);
  LY.rx = LY.edge * mix(0.24, 0.1, t);
  LY.ry = LY.top * mix(0.82, 0.86, t);
  LY.roll = mix(mix(0.12, 0.0, w), 0.62, t);
  return true;
}

// --- the meteor pool: 12 floats each, uploaded as it is ---------------------
// 0 dirX  1 dirY  2 r0  3 r1 | 4 age  5 burnTime  6 width  7 brightness
// 8 kind  9 trainLife  10 seed  11 flare
var MN = 64, MS = 12, met = new Float32Array(MN * MS), metPack = new Float32Array(MN * MS), metCount = 0;
for (var mi0 = 0; mi0 < MN; mi0++) met[mi0 * MS + 4] = 1e6;
var PERSP = 0.7;       // how much a meteor seems to speed up as it comes closer
function metQ(u) { return u / (1 + PERSP * (1 - u)); }
function metDead(o) { return met[o + 4] > met[o + 5] + met[o + 9] * 3.2 + 0.7; }

function spawn(kind, pre) {
  var best = -1, bestAge = -1, i, o;
  for (i = 0; i < MN; i++) {
    o = i * MS;
    if (metDead(o)) { best = o; break; }
    if (met[o + 8] < 2 && met[o + 4] > bestAge) { bestAge = met[o + 4]; best = o; }
  }
  if (best < 0) return;
  var a = Math.random(), b = Math.random(), c = Math.random(), tx, ty, start, burn, width, bright, train, flare = 0;
  if (kind === 0) {
    tx = (a * 2 - 1) * LY.edge * 1.05; ty = LY.top * (0.24 + 0.74 * b);
    start = 0.42 + 0.3 * c; burn = 0.42 + 0.4 * Math.random();
    width = 0.0011 + 0.0009 * b; bright = 0.7 + 1.5 * c * c; train = 0.16 + 0.2 * eLev.v;
  } else if (kind === 1) {
    tx = (a < 0.5 ? -1 : 1) * LY.edge * (0.75 + 0.5 * b); ty = LY.top * (0.3 + 0.55 * c);
    start = 0.12; burn = 0.6; width = 0.0021; bright = 3.4; train = 0.5 + 0.7 * eLev.v; flare = 0.6;
  } else if (kind === 2) {
    tx = (a * 2 - 1) * LY.edge * 0.92; ty = LY.top * (0.32 + 0.3 * b);
    start = 0.25; burn = 0.95; width = 0.0032; bright = 3.6; train = 0.7 + 0.6 * eLev.v; flare = 1.2;
  } else {
    bolideSide = -bolideSide;
    tx = bolideSide < 0 ? -LY.edge * (0.5 + 0.22 * a) : LY.edge * (0.72 + 0.16 * a); ty = LY.top * (0.38 + 0.08 * b);
    start = 0.16; burn = RM ? 2.4 : 1.5; width = 0.0068; bright = 5.5; train = 1.5 + 0.7 * eLev.v; flare = RM ? 0.5 : 2;
  }
  var dx = tx - LY.rx, dy = ty - LY.ry, l = Math.sqrt(dx * dx + dy * dy);
  if (l < 0.12) { var k = 0.12 / (l + 1e-4); dx = dx * k + 1e-3; dy = dy * k - 0.02; l = Math.sqrt(dx * dx + dy * dy); }
  met[best] = dx / l; met[best + 1] = dy / l;
  met[best + 2] = l * start; met[best + 3] = l;
  met[best + 4] = pre || 0; met[best + 5] = burn; met[best + 6] = width * mix(1, 1.35, clamp((LY.ta - 0.36) / 0.24, 0, 1)); met[best + 7] = bright;
  met[best + 8] = kind; met[best + 9] = train; met[best + 10] = Math.random() * 100; met[best + 11] = flare;
}

// Two moving lights: [0] the great bolide, [1] the brightest smaller meteor.
var litI = new Float32Array(2), litX = new Float32Array(2), litY = new Float32Array(2);
var ringT = new Float32Array([9, 9, 9, 9]), ringA = new Float32Array(4), ringN = 0;

function stepAudio(f, dt) {
  RM = !!f.reducedMotion;
  var b = f.bands || {}, on = f.onset || {};
  T += dt;
  if (T > 36302.85) T -= 36302.85;      // a whole number of sky and camera swings
  envStep(eBass, b.bass || 0, dt); envStep(eMid, b.mid || 0, dt); envStep(eTre, b.treble || 0, dt); envStep(eLev, f.level || 0, dt);
  beatStep(kick, on.kick || 0, dt, 0.32); beatStep(snare, on.snare || 0, dt, 0.2); beatStep(hat, on.hat || 0, dt, 0.14);
  idleStep(idle, f.level || 0, dt);
  lamp += (0.34 + 0.75 * eLev.v + 0.4 * eBass.v + (RM ? 0.2 : 0.75) * kick.pulse - lamp) * expK(dt, 0.05);
  mistX += dt * (0.25 + 1.6 * eMid.v) * (RM ? 0.5 : 1);
  flowT += dt * (0.55 + 0.7 * eBass.v) * (RM ? 0.5 : 1);
  if (flowT > 20000) flowT -= 20000;
  for (var r = 0; r < 4; r++) ringT[r] += dt;

  // Emission is accumulated, so the rate is the same at any frame rate.
  var rate = 1.1 + 11.6 * Math.pow(clamp(eTre.v, 0, 1), 1.15);
  if (idle.v > 0.5 || (f.level || 0) < 0.03) {
    idleIn -= dt;
    if (idleIn <= 0) { spawn(Math.random() < 0.3 ? 1 : 0); idleIn = 4 + 5 * Math.random(); }
  } else {
    emit += dt * (RM ? Math.min(rate, 2.5) : rate);
    while (emit >= 1) { spawn(0); emit -= 0.55 + 0.9 * Math.random(); }
  }
  if (snare.hit) spawn(1, 0.04);
  bolideCool -= dt; fireCool -= dt;
  kickRef += (0.4 - kickRef) * expK(dt, 8);
  if (kick.hit) {
    if (kick.strength > kickRef) kickRef = kick.strength;
    if (!RM) { ringT[ringN] = 0; ringA[ringN] = 0.5 + 0.7 * kick.strength; ringN = (ringN + 1) & 3; }
    if (bolideCool <= 0 && kick.strength > kickRef * 0.75) {
      spawn(3, 0.1); bolideCool = RM ? 7 : 3.8; fireCool = 0.45;
      if (!RM) for (var s = 0, ns = kick.strength > 0.8 ? 11 : 4; s < ns; s++) spawn(s % 4 === 3 ? 1 : 0, 0.05 + 0.2 * Math.random());
    } else if (fireCool <= 0) { spawn(2, 0.06); fireCool = RM ? 2.2 : 0.42; }
  }

  // Age everything, find the lights, pack what is alive.
  var l0 = 0, l1 = 0; metCount = 0;
  for (var i = 0; i < MN; i++) {
    var o = i * MS;
    if (metDead(o)) continue;
    met[o + 4] += dt;
    for (var j = 0; j < MS; j++) metPack[metCount * MS + j] = met[o + j];
    metCount++;
    var u = met[o + 4] / met[o + 5], I = met[o + 7], rr = met[o + 2] + (met[o + 3] - met[o + 2]) * metQ(Math.min(u, 1));
    I *= u < 1 ? sstep(0, 0.12, u) * (0.75 + 0.5 * u) : (1 + 0.6 * met[o + 11]) * Math.exp(-(met[o + 4] - met[o + 5]) / 0.3);
    if (met[o + 8] === 3) { if (I > l0) { l0 = I; litX[0] = LY.rx + met[o] * rr; litY[0] = LY.ry + met[o + 1] * rr; } }
    else if (I > l1) { l1 = I; litX[1] = LY.rx + met[o] * rr; litY[1] = LY.ry + met[o + 1] * rr; }
  }
  litI[0] += (l0 - litI[0]) * expK(dt, l0 > litI[0] ? 0.05 : 0.22);
  litI[1] += (l1 - litI[1]) * expK(dt, l1 > litI[1] ? 0.06 : 0.2);
}

// ===========================================================================
// Models
// ===========================================================================
// A private random stream: building the scene must not disturb Math.random.
var rs = 1234567;
function rnd() { rs = (rs + 0x6D2B79F5) | 0; var t = Math.imul(rs ^ (rs >>> 15), 1 | rs); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
function nh(x, y) { var h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function n2(x, y) {
  var ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10); fy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  var a = nh(ix, iy), b = nh(ix + 1, iy), c = nh(ix, iy + 1), d = nh(ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function ridged(x, y) {
  var s = 0, a = 0.52, w = 1;
  for (var i = 0; i < 7; i++) {
    var n = 1 - Math.abs(2 * n2(x, y) - 1); n *= n * w; w = clamp(n * 1.9, 0, 1);
    s += n * a; a *= 0.55;
    var t = x * 1.62 - y * 1.21 + 11.3; y = x * 1.21 + y * 1.62 + 4.7; x = t;
  }
  return s;
}
// Height of the land beyond the lake, in metres above the water.
function landH(x, z) {
  var d = -z, a = x / d;
  var shore = 455 + 90 * (n2(x / 130 + 3, 7.3) - 0.5) + 40 * a * a;
  var foot = (d - shore) * 0.055; if (foot > 0) foot = foot / (1 + foot / 55) * (0.55 + 0.9 * n2(x / 210, z / 210));
  if (foot < -4) foot = -4;
  var e = 0.42 + 0.75 * Math.exp(-Math.pow((a + 0.4) / 0.24, 2)) + 0.6 * Math.exp(-Math.pow((a - 0.72) / 0.2, 2)) + 0.35 * Math.exp(-Math.pow((a - 0.16) / 0.1, 2)) + 0.5 * Math.exp(-Math.pow((a + 1.1) / 0.25, 2));
  var m = sstep(780, 2050, d);
  return foot + m * e * (90 + 520 * ridged(x / 980 + 1.7, z / 980 + 5.2));
}
function buildLand() {
  var C = 560, R = 88, n = C * R, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), idx = new Uint32Array((C - 1) * (R - 1) * 6), k = 0, i, j;
  for (j = 0; j < R; j++) {
    var v = j / (R - 1), d = 400 + 2700 * Math.pow(v, 1.25);
    for (i = 0; i < C; i++) {
      var o = (j * C + i) * 3, x = (i / (C - 1) * 2 - 1) * 1.75 * d, h = landH(x, -d), e = 5 + d * 0.0035;
      pos[o] = x; pos[o + 1] = h; pos[o + 2] = -d;
      var hx = landH(x + e, -d) - h, hz = landH(x, -d + e) - h, l = Math.sqrt(hx * hx + hz * hz + e * e);
      nrm[o] = -hx / l; nrm[o + 1] = e / l; nrm[o + 2] = -hz / l;
    }
  }
  for (j = 0; j < R - 1; j++) for (i = 0; i < C - 1; i++) {
    var q = j * C + i;
    idx[k++] = q; idx[k++] = q + 1; idx[k++] = q + C; idx[k++] = q + 1; idx[k++] = q + C + 1; idx[k++] = q + C;
  }
  return { pos: pos, nrm: nrm, uv: landShade(pos, C, R), idx: idx };
}
// Cast shadows once, by walking the height grid towards the light.
var KEY = [-0.70, 0.40, 0.59];
function landShade(pos, C, R) {
  var uv = new Float32Array(C * R * 2);
  for (var n = 0; n < C * R; n++) {
    var x = pos[n * 3], y = pos[n * 3 + 1], d = -pos[n * 3 + 2], worst = -1e3;
    if (y > 20) for (var s = 1; s <= 26; s++) {
      var t = s * s * 1.7 + 12, X = x + KEY[0] * t, D = d - KEY[2] * t, i, j;
      if (D < 420) break;
      j = Math.pow((D - 400) / 2700, 0.8) * (R - 1); i = (X / (1.75 * D) + 1) * 0.5 * (C - 1);
      if (i < 0 || i >= C - 1 || j >= R - 1) continue;
      var i0 = i | 0, j0 = j | 0, fx = i - i0, fy = j - j0, o = (j0 * C + i0) * 3 + 1;
      var h = (pos[o] * (1 - fx) + pos[o + 3] * fx) * (1 - fy) + (pos[o + C * 3] * (1 - fx) + pos[o + C * 3 + 3] * fx) * fy;
      worst = Math.max(worst, (h - y - KEY[1] * t) / (t * 0.10 + 6));
    }
    uv[n * 2] = 1 - clamp(worst + 0.5, 0, 1); uv[n * 2 + 1] = 0;
  }
  return uv;
}
function Tri() { this.p = []; this.n = []; this.t = []; }
Tri.prototype.v = function (x, y, z, nx, ny, nz, u, w) { var l = Math.hypot(nx, ny, nz) || 1; this.p.push(x, y, z); this.n.push(nx / l, ny / l, nz / l); this.t.push(u || 0, w || 0); };
Tri.prototype.done = function () { return { pos: new Float32Array(this.p), nrm: new Float32Array(this.n), uv: new Float32Array(this.t) }; };
// A tapered round limb with domed ends.
Tri.prototype.limb = function (x0, y0, z0, x1, y1, z1, r0, r1, seg) {
  var dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, l = Math.hypot(dx, dy, dz) || 1e-3; dx /= l; dy /= l; dz /= l;
  var ax = Math.abs(dy) > 0.9 ? 1 : 0, ay = ax ? 0 : 1;
  var ux = dy * 0 - dz * ay, uy = dz * ax - dx * 0, uz = dx * ay - dy * ax, ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
  var wx = dy * uz - dz * uy, wy = dz * ux - dx * uz, wz = dx * uy - dy * ux, self = this;
  var S = [[-r0, 0.02], [-r0 * 0.7, r0 * 0.7], [0, r0], [l, r1], [l + r1 * 0.7, r1 * 0.7], [l + r1, 0.002]];
  function pt(k, a) {
    var c = Math.cos(a), s = Math.sin(a), ox = ux * c + wx * s, oy = uy * c + wy * s, oz = uz * c + wz * s, h = S[k][0], r = S[k][1], e = k < 2 ? -1 + k * 0.4 : k > 3 ? 0.6 + (k - 4) * 0.4 : 0;
    self.v(x0 + dx * h + ox * r, y0 + dy * h + oy * r, z0 + dz * h + oz * r, ox + dx * e, oy + dy * e, oz + dz * e);
  }
  for (var k = 0; k < 5; k++) for (var i = 0; i < seg; i++) {
    var a = i / seg * 6.2832, b = (i + 1) / seg * 6.2832;
    pt(k, a); pt(k, b); pt(k + 1, a); pt(k, b); pt(k + 1, b); pt(k + 1, a);
  }
};
// A conifer one unit tall: whorls of drooping boughs with ragged tips.
function buildTree(layers, tips, ragged) {
  var t = new Tri();
  t.limb(0, 0, 0, 0, 0.93, 0, 0.014, 0.003, 5);
  for (var k = 0; k < layers; k++) {
    var f = k / layers, y = 0.09 + 0.86 * Math.pow(f, 0.92), R = 0.205 * Math.pow(1 - f, 0.82) + 0.008, h = (1 - f) * 0.105 + 0.03 + 0.5 / layers;
    R *= 0.82 + 0.36 * rnd();
    var off = rnd() * 6.28, n = Math.max(6, Math.round(tips * (1 - 0.55 * f))), px = [], py = [], pz = [];
    for (var i = 0; i < n * 2; i++) {
      var tip = i & 1, a = off + (i + (rnd() - 0.5) * 0.7) / (n * 2) * 6.2832, r = R * (tip ? 1 - ragged * rnd() : 0.42 + 0.12 * rnd());
      px.push(Math.cos(a) * r); pz.push(Math.sin(a) * r); py.push(y - (tip ? R * (0.3 + 0.22 * rnd()) : R * 0.02));
    }
    for (i = 0; i < n * 2; i++) {
      var j = (i + 1) % (n * 2);
      t.v(0, y + h, 0, px[i] + px[j], R * 0.8, pz[i] + pz[j], 1, f);
      t.v(px[i], py[i], pz[i], px[i], R * 0.5, pz[i], 0, f);
      t.v(px[j], py[j], pz[j], px[j], R * 0.5, pz[j], 0, f);
    }
  }
  return t.done();
}
// A low bank: a unit disc, highest in the middle, dipping under water at the rim.
function bankH(x, z) {
  var r2 = x * x + z * z, a = Math.atan2(z, x), rim = 0.78 + 0.16 * n2(Math.cos(a) * 1.7 + 9, Math.sin(a) * 1.7 + 4) * 2 - 0.16;
  var k = 1 - r2 / (rim * rim);
  return (k > 0 ? Math.pow(k, 0.6) : k * 0.8) * (0.8 + 0.4 * n2(x * 3 + 5, z * 3 + 8)) + (k > 0 ? 0.13 * (n2(x * 9, z * 9) - 0.5) : 0);
}
function buildBank() {
  var t = new Tri(), A = 56, R = 12;
  function p(i, j) {
    var r = Math.pow(j / R, 0.8), a = i / A * 6.2832, x = Math.cos(a) * r, z = Math.sin(a) * r, h = bankH(x, z), e = 0.03;
    t.v(x, h, z, -(bankH(x + e, z) - h) / e * 0.12, 1, -(bankH(x, z + e) - h) / e * 0.3, 0, 0);
  }
  for (var j = 0; j < R; j++) for (var i = 0; i < A; i++) { p(i, j); p(i + 1, j); p(i, j + 1); p(i + 1, j); p(i + 1, j + 1); p(i, j + 1); }
  return t.done();
}
// A dome tent, two crossing poles. uv carries the fabric coordinates (-1..1).
function buildTent() {
  var t = new Tri(), N = 22;
  function P(a, b, o) {
    var ha = Math.sqrt(Math.max(0, 1 - a * a)), hb = Math.sqrt(Math.max(0, 1 - b * b));
    var sag = 1 - 0.06 * Math.pow(Math.sin(Math.min(1, Math.abs(Math.abs(a) - Math.abs(b)) * 1.6) * 3.1416), 2);
    o[0] = a * 1.02 * (0.93 + 0.07 * hb); o[2] = b * 0.92 * (0.93 + 0.07 * ha); o[1] = Math.pow(ha * hb, 0.86) * sag;
  }
  var q = [0, 0, 0], r = [0, 0, 0], s = [0, 0, 0];
  function p(i, j) {
    var a = Math.sin((i / N - 0.5) * 3.1416), b = Math.sin((j / N - 0.5) * 3.1416), e = 0.02;
    P(a, b, q); P(clamp(a + e, -1, 1), b, r); P(a, clamp(b + e, -1, 1), s);
    var ax = r[0] - q[0], ay = r[1] - q[1], az = r[2] - q[2], bx = s[0] - q[0], by = s[1] - q[1], bz = s[2] - q[2];
    var nx = by * az - bz * ay, ny = bz * ax - bx * az, nz = bx * ay - by * ax;
    if (ny < 0 || (nx === 0 && ny === 0 && nz === 0)) { nx = a; ny = 0.2; nz = b; }
    t.v(q[0], q[1], q[2], nx, ny, nz, a, b);
  }
  for (var j = 0; j < N; j++) for (var i = 0; i < N; i++) { p(i, j); p(i + 1, j); p(i, j + 1); p(i + 1, j); p(i + 1, j + 1); p(i, j + 1); }
  return t.done();
}
// Two people and a telescope on a tripod. Metres; feet at y = 0.
function buildPeople() {
  var t = new Tri();
  // Standing, leaning in to the eyepiece.
  t.limb(-0.1, 0.05, 0, -0.09, 0.82, 0, 0.065, 0.09, 7); t.limb(0.13, 0.05, 0.05, 0.06, 0.82, 0, 0.065, 0.09, 7);
  t.limb(-0.02, 0.86, 0, 0.1, 1.34, 0, 0.145, 0.165, 9); t.limb(0.17, 1.5, 0, 0.215, 1.6, 0, 0.09, 0.105, 9);
  t.limb(0.12, 1.34, 0.14, 0.36, 1.16, 0.12, 0.055, 0.045, 6); t.limb(0.36, 1.16, 0.12, 0.56, 1.34, 0.05, 0.045, 0.035, 6);
  // Telescope.
  t.limb(0.42, 1.38, 0, 1.2, 1.94, 0, 0.055, 0.085, 9); t.limb(1.2, 1.94, 0, 1.3, 2.01, 0, 0.1, 0.1, 9);
  t.limb(0.8, 1.6, 0, 0.8, 1.3, 0, 0.05, 0.05, 6);
  t.limb(0.8, 1.32, 0, 0.45, 0, 0.2, 0.022, 0.018, 5); t.limb(0.8, 1.32, 0, 1.15, 0, 0.2, 0.022, 0.018, 5); t.limb(0.8, 1.32, 0, 0.8, 0, -0.35, 0.022, 0.018, 5);
  // Sitting on the ground, leaning back on both hands, looking up.
  var x = 2.35;
  t.limb(x, 0.13, 0, x - 0.17, 0.62, 0, 0.15, 0.15, 9); t.limb(x - 0.2, 0.8, 0, x - 0.23, 0.9, 0, 0.09, 0.105, 9);
  t.limb(x, 0.13, 0.08, x + 0.42, 0.42, 0.1, 0.085, 0.07, 7); t.limb(x + 0.42, 0.42, 0.1, x + 0.68, 0.05, 0.1, 0.065, 0.055, 7);
  t.limb(x, 0.13, -0.08, x + 0.5, 0.3, -0.1, 0.085, 0.07, 7); t.limb(x + 0.5, 0.3, -0.1, x + 0.86, 0.05, -0.1, 0.065, 0.055, 7);
  t.limb(x - 0.17, 0.62, 0.14, x - 0.42, 0.06, 0.18, 0.05, 0.04, 6);
  return t.done();
}
function buildBlade() {
  var t = new Tri();
  t.v(-0.03, 0, 0, 0, 0.5, 1); t.v(0.03, 0, 0, 0, 0.5, 1); t.v(0.05, 0.6, 0, 0, 0.5, 1);
  t.v(-0.03, 0, 0, 0, 0.5, 1); t.v(0.05, 0.6, 0, 0, 0.5, 1); t.v(0.17, 1, 0, 0, 0.5, 1);
  return t.done();
}
// Stars: xyz, brightness | tint, seed. Sorted bright first, so drawing fewer drops the faintest.
var SKY_CORE = [-0.36, 0.2], SKY_SLOPE = [0.94, 0.34];
var skyB = new Float32Array(9);      // rows: along the Milky Way, its pole, its brightest point
(function () {
  var cx = SKY_CORE[0], cy = SKY_CORE[1], l = Math.hypot(cx, cy, 1); cx /= l; cy /= l; var cz = -1 / l;
  var ax = SKY_SLOPE[0], ay = SKY_SLOPE[1], az = 0, d = ax * cx + ay * cy; ax -= cx * d; ay -= cy * d; az -= cz * d; l = Math.hypot(ax, ay, az); ax /= l; ay /= l; az /= l;
  skyB[0] = ax; skyB[1] = ay; skyB[2] = az; skyB[6] = cx; skyB[7] = cy; skyB[8] = cz;
  skyB[3] = cy * az - cz * ay; skyB[4] = cz * ax - cx * az; skyB[5] = cx * ay - cy * ax;
})();
function buildStars(n) {
  var a = [], i;
  while (a.length < n) {
    var x, y, z, inBand = rnd() < 0.5;
    if (inBand) {
      var lon = (rnd() + rnd() - 1) * 1.9, g = (rnd() + rnd() + rnd() - 1.5) * (0.24 + 0.14 * Math.exp(-lon * lon * 6)), c = Math.cos(g), p = Math.sin(lon) * c, q = Math.sin(g), r = Math.cos(lon) * c;
      x = skyB[0] * p + skyB[3] * q + skyB[6] * r; y = skyB[1] * p + skyB[4] * q + skyB[7] * r; z = skyB[2] * p + skyB[5] * q + skyB[8] * r;
    } else { z = rnd() * 2 - 1; var an = rnd() * 6.2832, s = Math.sqrt(1 - z * z); x = Math.cos(an) * s; y = Math.sin(an) * s; }
    if (z > 0.1) continue;
    var m = 0.034 * Math.pow(rnd() + 1e-5, inBand ? -0.58 : -0.80); if (m > 6) m = 2 + 4 * rnd();
    a.push([x, y, z, m, rnd(), rnd()]);
  }
  a.sort(function (p, q) { return q[3] - p[3]; });
  var o = new Float32Array(n * 6);
  for (i = 0; i < n; i++) for (var k = 0; k < 6; k++) o[i * 6 + k] = a[i][k];
  return o;
}

// ===========================================================================
// Shaders
// ===========================================================================
// uV = (1/edge, 1/ta, horizon ndc, mirror sign). uCam = camera x and height.
var G_VIEW = [
  'uniform vec4 uV; uniform vec2 uCam;',
  'vec4 skyClip(vec2 p){ return vec4(p.x * uV.x, p.y * uV.w * uV.y + uV.z, 0.0, 1.0); }',
  'vec4 proj(vec3 w){ vec3 e = vec3(w.x - uCam.x, w.y * uV.w - uCam.y, w.z); float d = -e.z; return vec4(e.x * uV.x, e.y * uV.y + uV.z * d, d * 1.0004 - 2.0, d); }',
  ''
].join('\n');
var G_HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

var FS_BAKE = [G_HEAD, 'in vec2 vUv; out vec4 o;', GLSL_NOISE,
  'void main(){',
  '  float lon = (vUv.x - 0.5) * 3.8, lat = (vUv.y - 0.5) * 1.1;',
  '  vec3 n = vec3(sin(lon) * cos(lat), sin(lat), cos(lon) * cos(lat));',
  '  float bulge = exp(-lon * lon * 5.0);',
  '  vec3 w = vec3(fbm3(n * 5.0 + 3.0, 4), fbm3(n * 5.0 + 19.0, 4), fbm3(n * 5.0 + 41.0, 4)) - 0.47;',
  '  float l = lat + w.x * 0.10;',
  '  float wide = exp(-pow(abs(l) / (0.17 + 0.07 * bulge), 1.6));',
  '  float core = exp(-pow(abs(l) / (0.085 + 0.075 * bulge), 1.6));',
  '  float cloud = fbm3(n * 9.0 + w * 1.1, 6);',
  '  float g = wide * 0.24 + core * (0.85 + 0.65 * bulge);',
  '  g *= 0.28 + 1.05 * smoothstep(0.18, 0.82, cloud);',
  '  float fine = fbm3(n * 34.0 + w * 2.0, 5);',
  '  g *= 0.45 + 1.15 * fine;',
  // The great rift: a branching dark lane that wanders about the mid-plane.
  '  float lane = l + 0.035 * sin(lon * 5.0 + 1.0) + w.y * 0.13;',
  '  float rid = 1.0 - abs(2.0 * fbm3(n * 8.0 + w * 1.5 + 8.0, 6) / 0.98 - 1.0);',
  '  float dust = exp(-pow(abs(lane) / (0.030 + 0.030 * bulge), 1.5)) * smoothstep(0.10, 0.75, rid) * 1.7;',
  '  dust += smoothstep(0.80, 0.98, rid) * core * 0.3;',
  '  dust += smoothstep(0.46, 0.72, fbm3(n * 19.0 - w * 1.5 + 60.0, 5)) * core * 0.75;',
  '  float neb = smoothstep(0.56, 0.74, fbm3(n * 13.0 + w * 1.4 + 90.0, 5)) * core;',
  '  o = vec4(g * exp(-dust * 2.3), dust * 0.5, neb + 0.25 * smoothstep(0.5, 0.8, w.z + 0.5) * core, 1.0);',
  '}'].join('\n');

var FS_SKY = [G_HEAD, 'in vec2 vUv; out vec4 o;',
  'uniform vec4 uV; uniform mat3 uMW; uniform sampler2D uMilky;',
  'uniform vec3 uZen, uMid, uHor, uCore, uHalo, uNeb; uniform vec4 uAmt; uniform vec2 uLx[2]; uniform vec3 uLc[2];',
  'void main(){',
  '  vec2 n = vUv * 2.0 - 1.0;',
  '  vec2 p = vec2(n.x / uV.x, (n.y - uV.z) / uV.y * uV.w);',
  '  float up = max(p.y, 0.0);',
  '  vec3 d = normalize(vec3(p.x, up, -1.0));',
  '  float h = d.y;',
  '  vec3 c = mix(uMid, uZen, smoothstep(0.0, 0.52, h));',
  '  float air = exp(-h * 13.0) + 0.42 * exp(-h * 4.6);',
  '  c += uHor * air * uAmt.y * (0.86 + 0.14 * sin(p.x * 2.3 + 0.7));',
  '  vec3 m = uMW * d;',
  '  vec2 uv = vec2(atan(m.x, m.z) / 3.8, asin(clamp(m.y, -1.0, 1.0)) / 1.1) + 0.5;',
  '  vec2 ed = smoothstep(vec2(0.0), vec2(0.12), uv) * smoothstep(vec2(0.0), vec2(0.12), 1.0 - uv);',
  '  vec3 k = texture(uMilky, uv).rgb * ed.x * ed.y;',
  '  float ext = smoothstep(-0.02, 0.22, h) * 0.8 + 0.2;',
  '  c *= 1.0 - 0.5 * min(k.g, 1.0) * ext;',
  '  c += (mix(uHalo, uCore, smoothstep(0.15, 1.0, k.r)) * (k.r * 0.60 + k.r * k.r * 0.95) + uNeb * k.b * (0.12 + 0.8 * k.r)) * uAmt.x * ext;',
  // The air itself glows around a burning meteor.
  '  for (int i = 0; i < 2; i++){ vec2 q = p - uLx[i]; float r2 = dot(q, q); c += uLc[i] * (0.012 / (1.0 + r2 * 60.0) + 0.005 / (1.0 + r2 * 6.0)); }',
  '  o = vec4(c, 1.0);',
  '}'].join('\n');

var VS_STAR = [G_HEAD, G_VIEW,
  'layout(location = 0) in vec4 aS; layout(location = 1) in vec2 aT;',
  'uniform mat3 uSky; uniform vec4 uS; uniform vec3 uTint[3]; uniform vec2 uLim;', // uS: time, twinkle, pixel scale, gain
  'out vec3 vC;',
  'void main(){',
  '  vec3 d = uSky * aS.xyz;',
  '  gl_PointSize = 1.0; vC = vec3(0.0);',
  '  if (d.z > -0.08 || d.y < 0.0) { gl_Position = vec4(3.0, 3.0, 0.0, 1.0); return; }',
  '  gl_Position = skyClip(d.xy / -d.z);',
  '  float low = 1.0 - smoothstep(0.02, 0.32, d.y);',
  '  float ph = aT.y * 6.2832, sp = 1.5 + 5.0 * fract(aT.y * 7.13);',
  '  float tw = sin(uS.x * sp + ph) * 0.6 + sin(uS.x * sp * 1.73 + ph * 2.0) * 0.4;',
  '  float b = aS.w * max(0.05, 1.0 + tw * (0.16 + 0.34 * low + uS.y * (0.5 + 0.9 * fract(aT.y * 3.7))));',
  '  b *= smoothstep(uLim.x, uLim.y, aS.w) * (1.0 - 0.75 * low);',
  '  vec3 t = aT.x < 0.62 ? vec3(1.0) : aT.x < 0.76 ? uTint[0] : aT.x < 0.9 ? uTint[1] : uTint[2];',
  '  float r = (0.80 + 0.95 * pow(aS.w, 0.5)) * uS.z;',
  '  gl_PointSize = max(2.0, r * 2.6);',
  '  vC = t * b * uS.w * min(1.0, r / 0.77);',
  '}'].join('\n');
var FS_STAR = [G_HEAD, 'in vec3 vC; out vec4 o;',
  'void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); o = vec4(vC * max(0.0, exp(-r * 4.2) - 0.015), 1.0); }'].join('\n');

// --- meteors ----------------------------------------------------------------
var G_MET = [
  'layout(location = 4) in vec4 mA; layout(location = 5) in vec4 mB; layout(location = 6) in vec4 mC;',
  'uniform vec2 uRad; uniform vec4 uPx;',   // uPx: tan units per pixel, time, wind, sparks on
  'const float PC = ' + PERSP.toFixed(2) + ';',
  'float qOf(float u){ return u / (1.0 + PC * (1.0 - u)); }',
  'float uOf(float q){ return q * (1.0 + PC) / (1.0 + PC * q); }',
  'float h1(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'float n1(float x){ float i = floor(x), f = fract(x); return mix(h1(i), h1(i + 1.0), f * f * (3.0 - 2.0 * f)); }',
  // How brightly the head burned as it passed q: rises, stutters, flares, dies.
  'float burn(float q, vec4 c){',
  '  float k = (0.35 * step(1.5, c.x) + (1.0 - 0.35 * step(1.5, c.x)) * smoothstep(0.0, 0.3, q)) * (0.55 + 0.75 * q);',
  '  k *= 1.0 + (c.x > 1.5 ? 0.75 : 0.25) * (n1(q * 26.0 + c.z) - 0.5) + (c.x > 1.5 ? 0.5 : 0.0) * (n1(q * 75.0 + c.z * 3.0) - 0.5);',
  '  k += c.w * (exp(-pow((q - 0.93) / 0.045, 2.0)) + 0.4 * exp(-pow((q - 0.68) / 0.03, 2.0)));',
  '  return k * (1.0 - smoothstep(0.95, 1.0, q) * 0.85);',
  '}', ''].join('\n');
var SEG = 40;
var VS_TRAIL = [G_HEAD, G_VIEW, G_MET,
  'out vec4 vA; out vec3 vK; out float vF;',
  'void main(){',
  '  float v = float(gl_VertexID >> 1) / ' + SEG + '.0, side = float(gl_VertexID & 1) * 2.0 - 1.0;',
  '  float t = mB.x, TT = mB.y, qH = qOf(min(t / TT, 1.0));',
  '  float q = qH * (1.0 - pow(1.0 - v, 1.8)), age = max(0.0, t - uOf(q) * TT);',
  '  vec2 dir = mA.xy, nr = vec2(-dir.y, dir.x);',
  '  vec2 p = uRad + dir * mix(mA.z, mA.w, q);',
  '  float big = clamp(mB.z / 0.006, 0.12, 1.0), old = age * age / (0.5 + age);',
  '  float s = mix(mA.z, mA.w, q);',
  '  p += nr * old * 0.0085 * big * ((n1(s * 6.5 + mC.z) - 0.5) * 2.4 + (n1(s * 17.0 + mC.z * 2.0) - 0.5) * 0.6);',
  '  p += vec2(uPx.z, 0.004) * old * big;',
  '  float bn = burn(q, mC), bw = smoothstep(0.0, 0.3, q) * (0.55 + 0.75 * q) * (1.0 - smoothstep(0.9, 1.0, q) * 0.5);',
  '  float w = mB.z * (0.30 + 0.62 * sqrt(bw) * (mC.x > 2.5 ? 1.3 : 1.0)) * mix(0.55, 1.15, q) + old * 0.0034 * big;',
  '  float px = max(w, uPx.x * 0.75);',
  '  p += nr * side * px * 4.2;',
  '  gl_Position = skyClip(p);',
  '  vA = vec4(q, side * 4.2, age, s); vF = (mix(mA.z, mA.w, qH) - s) / max(px * 3.0, 1e-5);',
  '  vK = vec3(mB.w * bn * min(1.0, w / px), mC.x, mC.y);',
  '}'].join('\n');
var FS_TRAIL = [G_HEAD, 'in vec4 vA; in vec3 vK; in float vF; out vec4 o; uniform vec3 uC0, uC1, uC2, uC3; uniform float uTm;', GLSL_NOISE,
  'void main(){',
  '  float age = vA.z, acc = clamp(vK.y - 1.0, 0.0, 1.0);',
  '  float big = step(2.5, vK.y);',
  '  float tau = mix(mix(0.085, 0.14, acc), 0.30, big);',
  '  float wake = exp(-age / tau), tr = exp(-age / vK.z) * smoothstep(0.0, 0.16, age) * (1.0 - smoothstep(0.86, 1.0, vA.x) * smoothstep(0.1, 0.5, age)) * smoothstep(0.0, 0.22, vA.x);',
  '  float x2 = vA.y * vA.y;',
  '  float core = exp(-x2 * 1.9), sheath = exp(-x2 * 0.42);',
  '  vec3 sc = mix(uC0, uC1, acc);',                                     // sheath colour
  '  vec3 hot = mix(sc, vec3(1.0), 0.80 - 0.30 * acc * (1.0 - wake));',
  '  vec3 c = hot * core * wake * 2.6 + sc * sheath * wake * 0.55;',
  '  float lump = 0.45 + 1.1 * vnoise2(vec2(vA.w * 27.0 + vA.y * 0.5, vA.y * 0.55 + vA.w * 9.0 + uTm * 0.12));',
  '  vec3 tc = mix(mix(sc, vec3(1.0), 0.18), mix(uC2, uC3, acc), clamp(age / (vK.z * 1.7), 0.0, 1.0));',
  '  c += tc * tr * lump * (core * 0.15 + sheath * 0.075) * mix(0.55, 1.0, max(acc, step(0.5, vK.y)));',
  '  float edge = 1.0 - smoothstep(3.0, 4.2, abs(vA.y));',
  '  o = vec4(max(c * vK.x * edge, 0.0) * smoothstep(0.0, 1.0, vF), 1.0);',
  '}'].join('\n');
var VS_HEAD = [G_HEAD, G_VIEW, G_MET,
  'out vec2 vQ; out vec2 vI; flat out float vKind;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  float t = mB.x, TT = mB.y, u = min(t / TT, 1.0), q = qOf(u), late = max(0.0, t - TT);',
  '  float I = t < TT ? burn(q, mC) : mC.w * 0.8 * exp(-late / 0.16);',
  '  float s = mB.z * (10.0 + 8.0 * sqrt(max(I, 0.0))) * (1.0 + late * 2.5) * (mC.x < 0.5 ? 0.7 : 1.0);',
  '  s = max(s, uPx.x * 5.0);',
  '  if (c.x < 0.0) c.x = -2.1;',
  '  vQ = c; vI = vec2(I * mB.w, late); vKind = mC.x;',
  '  gl_Position = I < 0.01 ? vec4(3.0, 3.0, 0.0, 1.0) : skyClip(uRad + mA.xy * mix(mA.z, mA.w, q) + mA.xy * c.x * s + vec2(-mA.y, mA.x) * c.y * s);',
  '}'].join('\n');
var FS_HEAD = [G_HEAD, 'in vec2 vQ; in vec2 vI; flat in float vKind; out vec4 o; uniform vec3 uC0, uC1;',
  'void main(){',
  '  vec2 k = vec2(vQ.x < 0.0 ? vQ.x / 2.1 : vQ.x, vQ.y); float r2 = dot(k, k); if (r2 > 1.0) discard;',
  '  float e = pow(1.0 - r2, 3.0), acc = clamp(vKind - 1.0, 0.0, 1.0);',
  '  float hot = vI.y > 0.0 ? 0.0 : 1.0;',
  '  vec3 sc = mix(uC0, uC1, acc);',
  '  vec3 c = vec3(1.0) * mix(0.4, 2.2, hot) * exp(-r2 * 170.0) + mix(sc, vec3(1.0), 0.25) * 0.30 * e / (1.0 + r2 * 150.0) + sc * 0.012 * e;',
  '  o = vec4(c * vI.x, 1.0);',
  '}'].join('\n');
// Fragments torn off a fireball: pure functions of its age, so nothing to simulate.
var VS_SPARK = [G_HEAD, G_VIEW,
  G_MET.replace(/layout\(location = \d\) in vec4 (m[ABC]);/g, 'uniform vec4 $1;'),
  'out vec2 vQ; out vec2 vI;',
  'void main(){',
  '  float i = float(gl_InstanceID), a = h1(i * 3.17 + mC.z), b = h1(i * 5.31 + mC.z + 7.0), c = h1(i * 8.77 + mC.z + 3.0), d = h1(i * 1.93 + mC.z + 11.0);',
  '  float big = step(2.5, mC.x), u = 0.2 + 0.8 * pow(a, 0.7), age = mB.x - u * mB.y, life = (0.35 + 0.95 * b) * mix(0.6, 1.0, big);',
  '  if (age < 0.0 || age > life) { gl_Position = vec4(3.0, 3.0, 0.0, 1.0); vQ = vI = vec2(0.0); return; }',
  '  float len = mA.w - mA.z, v0 = len / mB.y * (1.0 + PC) / pow(1.0 + PC * (1.0 - u), 2.0) * (0.10 + 0.42 * c), dr = 2.2;',
  '  vec2 nr = vec2(-mA.y, mA.x), g = vec2(0.0, -0.085);',
  '  float lat = (d - 0.5) * 0.17 * mix(0.6, 1.0, big), e = exp(-dr * age);',
  '  vec2 p = uRad + mA.xy * mix(mA.z, mA.w, qOf(u)) + (mA.xy * v0 + nr * lat) * (1.0 - e) / dr + g * age * age * 0.5;',
  '  vec2 vel = (mA.xy * v0 + nr * lat) * e + g * age; float sp = length(vel); vec2 f = vel / max(sp, 1e-4);',
  '  float w = max(uPx.x * 1.1, 0.0012 * (0.5 + b)), l = w + sp * 0.045;',
  '  vec2 k = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  p += f * k.x * l * 1.6 + vec2(-f.y, f.x) * k.y * w * 2.2;',
  '  float x = age / life;',
  '  vQ = k; vI = vec2((1.0 - x) * (1.0 - x) * (0.6 + 2.4 * c * c) * (0.7 + 0.3 * sin(age * 60.0 + i)), x);',
  '  gl_Position = skyClip(p);',
  '}'].join('\n');
var FS_SPARK = [G_HEAD, 'in vec2 vQ; in vec2 vI; out vec4 o; uniform vec3 uC1, uC3;',
  'void main(){ float k = exp(-vQ.y * vQ.y * 4.5) * max(0.0, 1.0 - vQ.x * vQ.x); vec3 c = mix(mix(vec3(1.0), uC1, smoothstep(0.0, 0.35, vI.y)), uC3 * 1.4, smoothstep(0.35, 1.0, vI.y)); o = vec4(c * k * vI.x * 3.4, 1.0); }'].join('\n');

// --- land -------------------------------------------------------------------
var VS_SOLID = [G_HEAD, G_VIEW,
  'layout(location = 0) in vec3 aP; layout(location = 1) in vec3 aN; layout(location = 2) in vec2 aU;',
  'layout(location = 4) in vec4 iA; layout(location = 5) in vec4 iB;',   // position + yaw, scale + seed
  'uniform vec2 uSway;',
  'out vec3 vP; out vec3 vN; out vec2 vU; out float vS;',
  'void main(){',
  '  float c = cos(iA.w), s = sin(iA.w);',
  '  vec3 q = aP * iB.xyz, n = aN / iB.xyz;',
  '  vec3 w = vec3(q.x * c + q.z * s, q.y, q.z * c - q.x * s) + iA.xyz;',
  '  w.x += sin(uSway.y * 0.8 + iB.w * 6.0 + iA.x * 0.2) * uSway.x * aP.y * aP.y * iB.y;',
  '  vP = w; vN = normalize(vec3(n.x * c + n.z * s, n.y, n.z * c - n.x * s)); vU = aU; vS = iB.w;',
  '  gl_Position = proj(w);',
  '}'].join('\n');
var FS_SOLID = [G_HEAD, 'in vec3 vP; in vec3 vN; in vec2 vU; in float vS; out vec4 o;',
  'uniform vec2 uCam; uniform float uMir; uniform int uMat;',
  'uniform vec3 uZen, uHor, uSnow, uRock, uNeedle, uLamp, uTent; uniform vec3 uLp[2]; uniform vec3 uLc[2]; uniform float uAir;', GLSL_NOISE,
  'vec3 meteorLight(vec3 P, vec3 N, float wrap){',
  '  vec3 s = vec3(0.0);',
  '  for (int i = 0; i < 2; i++){ vec3 l = uLp[i] - P; float d2 = dot(l, l); l /= sqrt(d2); s += uLc[i] * max(0.0, (dot(N, l) + wrap) / (1.0 + wrap)) / (1.0 + d2 * 4.5e-7); }',
  '  return s;',
  '}',
  'void main(){',
  '  if (uMir < 0.0 && vP.y < 0.0) discard;',
  '  vec3 N = normalize(vN), V = normalize(vec3(uCam.x, uCam.y, 0.0) - vP);',
  '  float dist = -vP.z; vec3 c;',
  '  vec3 sky = mix(uHor * 0.35, uZen * 1.0 + uHor * 0.22, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));',
  '  if (uMat == 0) {',
  // Break the smooth normals with rock-scale relief, then lay snow where it can lie.
  '    vec2 q = vec2(vP.x, vP.y * 1.5 - vP.z * 0.6);',
  '    float e = 9.0, n0 = fbm2(q / 46.0, 4), nx = fbm2((q + vec2(e, 0.0)) / 46.0, 4), ny = fbm2((q + vec2(0.0, e)) / 46.0, 4);',
  '    float hi = smoothstep(40.0, 160.0, vP.y);',
  '    N = normalize(N + vec3(n0 - nx, (n0 - ny) * 0.4, (n0 - ny) * 0.7) * 2.3 * hi);',
  '    float line = 105.0 + 70.0 * (n0 - 0.5);',
  '    float snow = smoothstep(line, line + 60.0, vP.y) * smoothstep(0.50, 0.68, N.y + (n0 - 0.45) * 0.75);',
  '    vec3 alb = mix(uRock * (0.55 + 0.7 * n0), uSnow, snow);',
  '    alb = mix(uNeedle * (0.5 + n0), alb, smoothstep(24.0, 100.0, vP.y + 40.0 * (n0 - 0.5)));',
  // Starlight has a direction too: the bright part of the Milky Way, upper left.
  '    float key = max(0.0, dot(N, vec3(-0.70, 0.40, 0.59)));',
  '    c = alb * (sky * 0.62 + (uHor * 0.45 + uSnow * 0.05) * key * vU.x * 2.7 + meteorLight(vP, N, 0.0) * 0.6);',
  '    float fog = 1.0 - exp(-max(0.0, dist - 350.0) / 6500.0);',
  '    fog = max(fog, 0.60 * exp(-max(vP.y, 0.0) / 26.0) * smoothstep(430.0, 900.0, dist));',
  '    c = mix(c, uHor * uAir * 0.95 + uZen * 0.4, fog);',
  '  } else if (uMat == 1) {',
  '    float in_ = 0.35 + 0.65 * (1.0 - vU.x);',
  '    float rim = pow(1.0 - abs(dot(N, V)), 2.0);',
  '    c = uNeedle * in_ * (sky * (0.6 + 1.0 * rim) + meteorLight(vP, N, 0.35) * 0.9);',
  '    vec3 l = uTent - vP; float d2 = dot(l, l); c += uNeedle * uLamp * in_ * max(0.0, dot(N, l / sqrt(d2)) + 0.1) * 7.0 / (4.0 + d2);',
  '    float fog = smoothstep(300.0, 1000.0, dist) * 0.42 + 0.22 * exp(-vP.y / 7.0) * smoothstep(200.0, 500.0, dist);',
  '    c = mix(c, uHor * uAir * 0.8, fog);',
  '  } else if (uMat == 2) {',
  '    float n0 = fbm2(vP.xz * vec2(1.4, 3.0), 3);',
  '    c = uRock * (0.35 + 0.6 * n0) * (sky * 0.8 + meteorLight(vP, N, 0.2) * 0.8);',
  '    vec3 l = uTent - vP; float d2 = dot(l, l); c += (uRock + 0.02) * uLamp * (0.4 + n0) * max(0.0, dot(N, l / sqrt(d2)) * 0.8 + 0.35) * 5.0 / (1.2 + d2);',
  '  } else if (uMat == 3) {',
  '    float a = vU.x, b = vU.y;',
  '    float pole = 1.0 - smoothstep(0.015, 0.04, abs(abs(a) - abs(b)));',
  '    vec3 q = vP - uTent; float d2 = dot(q, q);',
  '    float g = 0.30 + 0.95 / (0.35 + d2 * d2 * 1.1 + d2 * 0.5);',
  '    float weave = 0.92 + 0.16 * fbm2(vec2(a, b) * 14.0, 3);',
  '    float door = b > abs(a) ? 1.0 - smoothstep(0.012, 0.035, abs(length(vec2(a * 1.5, 1.0 - vP.y * 0.0 - b) ) - 0.62)) : 0.0;',
  '    float hem = smoothstep(0.02, 0.16, min(1.0 - abs(a), 1.0 - abs(b)));',
  '    c = uLamp * g * weave * (1.0 - 0.8 * pole) * (1.0 - 0.45 * door) * (0.45 + 0.55 * hem) * (0.75 + 0.25 * abs(dot(N, V)));',
  '    c += 0.05 * (sky + meteorLight(vP, N, 0.2));',
  '  } else {',
  '    vec3 l = uTent - vP; float d2 = dot(l, l);',
  '    c = uRock * 0.5 * (sky + meteorLight(vP, N, 0.2)) + uLamp * 0.10 * max(0.0, dot(N, l / sqrt(d2))) * 3.0 / (1.0 + d2);',
  '  }',
  '  o = vec4(c, 1.0);',
  '}'].join('\n');

// Mist: a few long curtains standing on the lake.
var VS_MIST = [G_HEAD, G_VIEW, 'out vec2 vU; out vec2 vW; flat out float vL;',
  'void main(){',
  '  float L = float(gl_InstanceID); vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));',
  '  float d = 430.0 - L * 95.0, h = 25.0 - L * 4.6;',
  '  vec3 w = vec3((c.x * 2.0 - 1.0) * 1.8 * d, c.y * h, -d);',
  '  vU = c; vW = vec2(w.x / d, L); vL = L; gl_Position = proj(w);',
  '}'].join('\n');
var FS_MIST = [G_HEAD, 'in vec2 vU; in vec2 vW; flat in float vL; out vec4 o; uniform vec3 uCol; uniform vec4 uM; uniform vec2 uLx[2]; uniform vec3 uLc[2];', GLSL_NOISE,
  'void main(){',
  '  float n = fbm2(vec2(vW.x * (5.0 + vL) + uM.x * (0.016 + 0.007 * vL) + vL * 17.0, vU.y * 1.6 - uM.x * 0.01), 4);',
  '  float top = smoothstep(0.0, 1.0, 1.0 - vU.y), a = smoothstep(0.30, 0.78, n * 0.75 + top * 0.35) * top * top * smoothstep(0.0, 0.12, vU.y + 0.06);',
  '  vec3 c = uCol;',
  '  for (int i = 0; i < 2; i++){ float dx = vW.x - uLx[i].x; c += uLc[i] * 0.09 / (1.0 + dx * dx * 9.0); }',
  '  a *= uM.y; o = vec4(c * a, a);',
  '}'].join('\n');

// --- water ------------------------------------------------------------------
var VS_WATER = [G_HEAD, G_VIEW,
  'void main(){ vec2 c = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, float(gl_VertexID >> 1)); float d = c.y > 0.5 ? 2600.0 : 1.2; gl_Position = proj(vec3(uCam.x + c.x * 3.0 * d, 0.0, -d)); }'].join('\n');
var FS_WATER = [G_HEAD, 'out vec4 o; uniform sampler2D uRef; uniform vec4 uV; uniform vec2 uCam; uniform vec4 uR; uniform vec4 uW;', // uR: 1/size, horizon uv, tan per px   uW: time, ripple, taps, spare
  'uniform vec4 uRt, uRa; uniform vec2 uRo; uniform vec3 uDeep; uniform vec3 uGlow; uniform vec2 uLx[2]; uniform vec3 uLc[2];', GLSL_NOISE,
  'void main(){',
  '  vec2 uv = gl_FragCoord.xy * uR.xy, n = uv * 2.0 - 1.0;',
  '  vec2 p = vec2(n.x / uV.x, min((n.y - uV.z) / uV.y, -1e-4));',
  '  float z = uCam.y / -p.y; vec2 w = vec2(p.x * z + uCam.x, z);',
  '  float foot = z * z / uCam.y * uR.w;',                  // depth covered by one pixel
  '  float t = uW.x, amp = uW.y; vec2 s = vec2(0.0); float lost = 0.0;',
  '  float f = 0.13, a = 0.42;',
  '  for (int i = 0; i < 5; i++){',
  '    float keep = 1.0 - smoothstep(0.18, 0.75, foot * f);',
  '    if (keep > 0.0) { vec2 q = vec2(w.x * f * 0.55 + float(i) * 13.7 + t * 0.10 * f, w.y * f + t * (0.55 + 0.12 * float(i)) * sqrt(f)); q.x += 0.35 * q.y * (i % 2 == 0 ? 1.0 : -1.0);',
  '      s += (vec2(vnoise2(q + 31.0), vnoise2(q)) - 0.5) * a * keep; }',
  '    lost += a * (1.0 - keep); f *= 2.15; a *= 0.86;',
  '  }',
  // Rings: every kick is a stone dropped off the point.
  '  float ringGlow = 0.0; vec2 rv = w - uRo; float rr = length(rv);',
  '  for (int i = 0; i < 4; i++){',
  '    float R = uRt[i] * 9.5, d = rr - R, ww = 0.9 + uRt[i] * 0.55, k = exp(-d * d / (ww * ww)) * uRa[i] * exp(-uRt[i] * 0.75) * smoothstep(0.0, 0.1, uRt[i]);',
  '    k *= 1.0 - smoothstep(0.35, 1.2, foot / ww);',
  '    s.y += sin(d * 4.2 / ww) * k * 1.5 * (rv.y / max(rr, 0.1)); s.x += sin(d * 4.2 / ww) * k * 1.2 * (rv.x / max(rr, 0.1)); ringGlow += k;',
  '  }',
  '  float grz = clamp(-p.y * 7.0, 0.05, 1.0);',
  '  vec2 off = vec2(s.x * 0.30 * grz + s.y * 0.05, s.y) * amp * uV.yy * vec2(uV.x / uV.y, 1.0) * 0.5;',
  '  float spread = (0.10 + lost * 0.42) * amp * uV.y * 0.5;',
  '  int N = int(uW.z); vec3 c = vec3(0.0); float ws = 0.0;',
  '  for (int i = 0; i < N; i++){',
  '    float k = (float(i) + 0.5) / float(N) * 2.0 - 1.0, wt = 1.0 - 0.8 * k * k;',
  '    vec2 q = uv + off + vec2(0.0, k * spread);',
  '    if (q.y > uR.z) q.y = 2.0 * uR.z - q.y;',
  '    c += texture(uRef, vec2(q.x, clamp(q.y, 0.002, uR.z - 0.002))).rgb * wt; ws += wt;',
  '  }',
  '  c /= ws;',
  '  float cosi = -p.y / sqrt(1.0 + dot(p, p)); cosi = clamp(cosi + s.y * amp * 0.8, 0.0, 1.0);',
  '  float F = 0.10 + 0.90 * pow(1.0 - cosi, 4.0);',
  '  c = c * F * 0.92 + uDeep * (1.0 - F) + uGlow * (0.05 * ringGlow + 0.10 * exp(p.y * 55.0));',
  // Glitter: only wavelets tilted just so throw the fireball's light at us.
  '  float lz = log(z), facet = vnoise2(vec2(p.x * 17.0 + lz * 3.0, lz * 44.0 + t * 1.8)) * 0.62 + vnoise2(vec2(p.x * 9.0 - lz * 4.0, lz * 19.0 + t * 1.1)) * 0.38 + s.y * 0.35; facet = smoothstep(0.52, 0.95, facet); facet *= 2.6 / (1.0 - p.y * 5.0);',
  '  for (int i = 0; i < 2; i++){ float dx = p.x - uLx[i].x, wd = 0.020 - p.y * 0.20; c += uLc[i] * exp(-dx * dx / (wd * wd)) * (0.03 + facet) * 0.42 / (1.0 + max(uLx[i].y, 0.0) * 1.5); }',
  '  o = vec4(c, 1.0);',
  '}'].join('\n');

// ===========================================================================
// WebGL renderer
// ===========================================================================
var G = null, glFailed = false, builtGen = -1, gov = govNew({ budgetMs: 8.5 });
var POST = { exposure: 1.5, bloom: 0.75, threshold: 0.85, knee: 0.7, radius: 1, vignette: 0.42, grain: 0.028, aberration: 0, saturation: 1.06, time: 0 };
var Q_STAR = [22000, 17000, 12000, 8000, 5000], Q_TREE = [620, 520, 420, 320, 220], Q_MSAA = [4, 4, 2, 0, 0], Q_TAP = [8, 7, 6, 5, 4];
var NTREE = 620, NNEAR = 9, NGRASS = 420, NBANK = 5;
var nearD = new Float32Array(NNEAR * 8), bankD = new Float32Array(NBANK * 8), grassD = new Float32Array(NGRASS * 8), propD = new Float32Array(16);
var tentP = new Float32Array(3), ringO = new Float32Array(2);

function put(a, i, x, y, z, yaw, sx, sy, sz, seed) { i *= 8; a[i] = x; a[i + 1] = y; a[i + 2] = z; a[i + 3] = yaw; a[i + 4] = sx; a[i + 5] = sy; a[i + 6] = sz; a[i + 7] = seed; }
// Everything near the camera is placed relative to the edges of the frame.
function placeNear() {
  var E = LY.edge, D = 25, tx = -E * D * 0.43, tall = clamp((LY.top - 0.5) / 0.4, 0, 1), k = 1 + 0.35 * tall;
  rs = 77;
  put(bankD, 0, tx + 0.6, 0, -D, 0.1, 6.6, 0.5, 2.6, 0.1);
  put(bankD, 1, -E * 27 - 2.6, 0, -27, 0.5, 7.5, 0.9, 4.5, 0.4);
  put(bankD, 2, E * 24 + 2.0, 0, -24, 2.2, 7.6, 0.8, 4.2, 0.7);
  put(bankD, 3, E * 24 * 0.52, 0, -36, 1.2, 2.6, 0.32, 1.1, 0.8);
  put(bankD, 4, E * 90 * 0.12, 0, -120, 0.4, 16, 1.4, 5, 0.9);
  var h = 11.2 * k;
  put(nearD, 0, -E * 27 + 0.4, 0.55, -27, 1.1, h, h, h, 0.13);
  put(nearD, 1, -E * 29 + 3.4, 0.35, -29, 3.9, h * 0.62, h * 0.66, h * 0.62, 0.52);
  put(nearD, 2, -E * 25 - 1.6, 0.4, -25.4, 5.2, h * 0.78, h * 0.8, h * 0.78, 0.33);
  put(nearD, 3, E * 24 - 0.5, 0.5, -24, 0.4, h * 0.86, h * 0.9, h * 0.86, 0.71);
  put(nearD, 4, E * 26 - 3.3, 0.3, -26, 2.6, h * 0.45, h * 0.5, h * 0.45, 0.92);
  put(nearD, 5, E * 23 + 1.9, 0.4, -22.6, 4.4, h * 1.0, h * 1.1, h * 1.0, 0.22);
  put(nearD, 6, tx - 3.7, 0.3, -D - 0.7, 0.8, 4.7, 5.3, 4.7, 0.61);
  put(nearD, 7, tx - 5.0, 0.12, -D - 0.2, 2.8, 3.1, 3.3, 3.1, 0.82);
  put(nearD, 8, E * 90 * 0.12 + 2, 1.0, -120, 1.8, 9, 10, 9, 0.44);
  put(propD, 0, tx - 1.0, 0.36, -D, 0.35, 1.38, 1.5, 1.3, 0);           // tent
  put(propD, 1, tx + 1.35, 0.4, -D + 0.5, 0.0, 1, 1, 1, 0);              // people
  tentP[0] = tx - 0.9; tentP[1] = 0.85; tentP[2] = -D + 0.25;
  ringO[0] = tx + 5; ringO[1] = D - 6;
  for (var i = 0; i < NGRASS; i++) {
    var b = i < 170 ? 0 : i < 270 ? 1 : i < 370 ? 2 : i < 400 ? 3 : 4, a = rnd() * 6.2832, r = 0.5 + 0.42 * Math.sqrt(rnd()), x = Math.cos(a) * r, z = Math.sin(a) * r, o = b * 8;
    if (b === 0 && z > 0.1 && x > -0.35 && x < 0.55) { z = -z; }
    var hh = bankH(x, z), c = Math.cos(bankD[o + 3]), s = Math.sin(bankD[o + 3]), X = x * bankD[o + 4], Z = z * bankD[o + 6], g = (0.22 + 0.5 * rnd() * rnd()) * (b === 4 ? 3 : 1);
    put(grassD, i, bankD[o] + X * c + Z * s, Math.max(-0.02, hh * bankD[o + 5]) - 0.02, bankD[o + 2] + Z * c - X * s, (rnd() - 0.5) * 2.2 + (rnd() < 0.5 ? 3.1416 : 0), 0.8 * (b === 4 ? 2 : 1), g, 1, rnd());
  }
}
function instBuf(m, data) { return glInstances(m, data, [[4, 4], [5, 4]], 8); }
function reup(buf, data) { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); }

function buildGL() {
  var g = {}, i;
  postInit({ samples: 4, levels: 6 });
  g.mir = rtNew({ hdr: true, small: true, depth: true });
  g.bake = glProgram(GLSL_FULLSCREEN_VS, FS_BAKE, 'milky way');
  g.sky = glProgram(GLSL_FULLSCREEN_VS, FS_SKY, 'sky');
  g.star = glProgram(VS_STAR, FS_STAR, 'stars');
  g.trail = glProgram(VS_TRAIL, FS_TRAIL, 'trails');
  g.head = glProgram(VS_HEAD, FS_HEAD, 'heads');
  g.spark = glProgram(VS_SPARK, FS_SPARK, 'fragments');
  g.solid = glProgram(VS_SOLID, FS_SOLID, 'land');
  g.mist = glProgram(VS_MIST, FS_MIST, 'mist');
  g.water = glProgram(VS_WATER, FS_WATER, 'water');

  g.milky = rtNew({ hdr: true, small: true });
  rtResize(g.milky, 3072, 1024); rtBind(g.milky);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  gl.useProgram(g.bake.prog); glDrawFullscreen();

  g.starVao = gl.createVertexArray(); gl.bindVertexArray(g.starVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  rs = 4242;
  gl.bufferData(gl.ARRAY_BUFFER, buildStars(Q_STAR[0]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);

  g.metVao = gl.createVertexArray(); gl.bindVertexArray(g.metVao);
  g.metBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.metBuf);
  gl.bufferData(gl.ARRAY_BUFFER, metPack, gl.DYNAMIC_DRAW);
  for (i = 0; i < 3; i++) { gl.enableVertexAttribArray(4 + i); gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, MS * 4, i * 16); gl.vertexAttribDivisor(4 + i, 1); }
  gl.bindVertexArray(null);

  g.land = glMesh(buildLand());
  rs = 99;
  g.tree = glMesh(buildTree(8, 7, 0.35));
  var td = new Float32Array(NTREE * 8), n = 0, guard = 0;
  while (n < NTREE && guard++ < 60000) {
    var a = (rnd() * 2 - 1) * 1.62, d = 415 + 330 * rnd() * rnd(), x = a * d, h = landH(x, -d);
    if (h < 0.4 || n2(x / 60 + 40, d / 70) < 0.34) continue;
    var s = (13 + 17 * rnd() * rnd() + 9 * n2(x / 45, 3.3));
    put(td, n++, x, h - 0.4, -d, rnd() * 6.28, s * (0.8 + 0.5 * rnd()), s, s * 0.9, rnd());
  }
  instBuf(g.tree, td);
  g.pine = glMesh(buildTree(24, 15, 0.45));
  g.bank = glMesh(buildBank()); g.blade = glMesh(buildBlade()); g.tent = glMesh(buildTent()); g.people = glMesh(buildPeople());
  placeNear();
  g.pineB = instBuf(g.pine, nearD); g.bankB = instBuf(g.bank, bankD); g.bladeB = instBuf(g.blade, grassD);
  g.asp = LY.asp;
  return g;
}

// Scene colours, derived from the theme whenever it changes.
function v3a() { return new Float32Array(3); }
var C = { zen: v3a(), mid: v3a(), hor: v3a(), core: v3a(), halo: v3a(), neb: v3a(), snow: v3a(), rock: v3a(), needle: v3a(), lamp: v3a(), lampN: v3a(), c0: v3a(), c1: v3a(), c2: v3a(), c3: v3a(), mist: v3a(), deep: v3a(), acc: v3a(), glow: v3a() };
var tints = new Float32Array(9), lp = new Float32Array(6), lc = new Float32Array(6), lx = new Float32Array(4), skyM = new Float32Array(9), mwM = new Float32Array(9), tmpC = v3a();
function unit(o, a, sat) { colSat(o, a, sat); var m = Math.max(o[0], o[1], o[2], 1e-4); o[0] /= m; o[1] /= m; o[2] /= m; return o; }
function colours(f) {
  colTheme(f.theme);
  if (!colT.changed && C.ready) return;
  C.ready = true;
  var u = tmpC;
  unit(u, colT.bg, 1.25); colMix(u, u, colT.accent2, 0.3); colMix(C.zen, u, colT.support, 0.25); unit(C.zen, C.zen, 1.2);
  colScale(C.mid, C.zen, 0.026); colScale(C.zen, C.zen, 0.0085);
  colMix(C.hor, colT.accent2, colT.accent, 0.35); unit(C.hor, C.hor, 0.95); colMix(C.mid, C.mid, C.hor, 0.03);
  unit(u, colT.highlight, 0.75); colMix(C.core, u, colWhite, 0.45);
  unit(C.halo, colT.accent2, 1.05); colMix(C.halo, C.halo, C.core, 0.2);
  unit(C.neb, colT.accent, 1.2);
  unit(C.snow, colT.accent2, 0.35); colScale(C.snow, C.snow, 0.8);
  unit(C.rock, colT.support, 0.3); colScale(C.rock, C.rock, 0.085);
  unit(C.needle, colT.accent, 0.36); colScale(C.needle, C.needle, 0.06);
  unit(C.acc, colT.accent, 1.15); colMix(C.lamp, C.acc, colWhite, 0.16);
  unit(C.c0, colT.accent2, 1.1); C.c1.set(C.acc);
  colScale(C.c2, C.c0, 0.7); unit(u, colT.support, 1.1); colMix(C.c3, C.acc, u, 0.55); colScale(C.c3, C.c3, 0.75);
  colMix(C.mist, C.hor, colWhite, 0.18);
  colScale(C.deep, C.zen, 0.7);
  unit(u, colT.accent2, 0.7); tints.set(u, 0); unit(u, colT.accent, 0.6); tints.set(u, 3); unit(u, colT.highlight, 0.8); tints.set(u, 6);
}
// The sky swings slowly to and fro about a pole high in the frame, so the
// Milky Way never leaves the picture however long it runs.
var rotA = new Float32Array(9), rotB = new Float32Array(9);
function rot3(o, x, y, z, a) {
  var c = Math.cos(a), s = Math.sin(a), t = 1 - c;      // column-major
  o[0] = t * x * x + c; o[1] = t * x * y + s * z; o[2] = t * x * z - s * y;
  o[3] = t * x * y - s * z; o[4] = t * y * y + c; o[5] = t * y * z + s * x;
  o[6] = t * x * z + s * y; o[7] = t * y * z - s * x; o[8] = t * z * z + c;
}
function mul3(o, a, b) { for (var c = 0; c < 3; c++) for (var r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2]; }
function skyTurn() {
  rot3(rotA, skyB[6], skyB[7], skyB[8], -LY.roll);
  rot3(rotB, 0.13, 0.52, -0.844, 0.22 * Math.sin(T * 0.0045));
  mul3(skyM, rotB, rotA);
  // rows of skyB times the inverse (transpose) of skyM
  for (var c = 0; c < 3; c++) for (var r = 0; r < 3; r++) mwM[c * 3 + r] = skyB[r * 3] * skyM[c] + skyB[r * 3 + 1] * skyM[3 + c] + skyB[r * 3 + 2] * skyM[6 + c];
}
function setView(u, mir) { gl.uniform4f(u.uV, 1 / LY.edge, 1 / LY.ta, LY.hy, mir); gl.uniform2f(u.uCam, camX, CAM_H); }
var camX = 0;

function drawWorld(mir, w, h, lvl) {
  var g = G, u, i, air = 0.058 + 0.10 * eBass.v + 0.03 * eLev.v, px = 2 * LY.ta / h;
  // Sky
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
  gl.useProgram(g.sky.prog); u = g.sky.u; setView(u, mir);
  glBindTex(0, g.milky.tex); gl.uniform1i(u.uMilky, 0);
  gl.uniformMatrix3fv(u.uMW, false, mwM);
  gl.uniform3fv(u.uZen, C.zen); gl.uniform3fv(u.uMid, C.mid); gl.uniform3fv(u.uHor, C.hor); gl.uniform3fv(u.uCore, C.core); gl.uniform3fv(u.uHalo, C.halo); gl.uniform3fv(u.uNeb, C.neb);
  gl.uniform4f(u.uAmt, 0.056 + 0.20 * Math.sqrt(eMid.v) * (0.5 + 0.5 * eMid.v) + 0.05 * eLev.v, air, 0, 0);
  gl.uniform2fv(u.uLx, lx); gl.uniform3fv(u.uLc, lc);
  glDrawFullscreen();
  // Stars
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(g.star.prog); u = g.star.u; setView(u, mir);
  gl.uniformMatrix3fv(u.uSky, false, skyM);
  gl.uniform4f(u.uS, T, RM ? 0.1 : clamp(0.25 * eTre.v + 1.1 * hat.pulse, 0, 0.7), clamp(h / 900, 0.72, 2.2) * (mir < 0 ? 1.15 : 1), mir < 0 ? 1.1 : 1.75);
  gl.uniform3fv(u.uTint, tints);
  var lim = 0.045 - 0.032 * clamp(eLev.v * 1.4, 0, 1); gl.uniform2f(u.uLim, lim, lim * 2.4);
  gl.bindVertexArray(g.starVao); gl.drawArrays(gl.POINTS, 0, mir < 0 ? Q_STAR[lvl] >> 2 : Q_STAR[lvl]);
  // Meteors
  if (metCount) {
    gl.useProgram(g.trail.prog); u = g.trail.u; setView(u, mir);
    gl.uniform2f(u.uRad, LY.rx, LY.ry); gl.uniform4f(u.uPx, px, T, 0.012, 1); gl.uniform1f(u.uTm, T);
    gl.uniform3fv(u.uC0, C.c0); gl.uniform3fv(u.uC1, C.c1); gl.uniform3fv(u.uC2, C.c2); gl.uniform3fv(u.uC3, C.c3);
    gl.bindVertexArray(g.metVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEG + 1) * 2, metCount);
    if (!RM) {
      gl.useProgram(g.spark.prog); u = g.spark.u; setView(u, mir);
      gl.uniform2f(u.uRad, LY.rx, LY.ry); gl.uniform4f(u.uPx, px, T, 0, 1); gl.uniform3fv(u.uC1, C.c1); gl.uniform3fv(u.uC3, C.c3);
      gl.bindVertexArray(glEmptyVao());
      for (i = 0; i < metCount; i++) {
        var o = i * MS; if (metPack[o + 8] < 2 || metPack[o + 4] > metPack[o + 5] + 1.4) continue;
        gl.uniform4f(u.mA, metPack[o], metPack[o + 1], metPack[o + 2], metPack[o + 3]); gl.uniform4f(u.mB, metPack[o + 4], metPack[o + 5], metPack[o + 6], metPack[o + 7]); gl.uniform4f(u.mC, metPack[o + 8], metPack[o + 9], metPack[o + 10], metPack[o + 11]);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, metPack[o + 8] === 3 ? 90 : 26);
      }
    }
    gl.useProgram(g.head.prog); u = g.head.u; setView(u, mir);
    gl.uniform2f(u.uRad, LY.rx, LY.ry); gl.uniform4f(u.uPx, px, T, 0, 1); gl.uniform3fv(u.uC0, C.c0); gl.uniform3fv(u.uC1, C.c1);
    gl.bindVertexArray(g.metVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, metCount);
  }
  // Land
  gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
  gl.useProgram(g.solid.prog); u = g.solid.u; setView(u, mir); gl.uniform1f(u.uMir, mir);
  gl.uniform3fv(u.uZen, C.mid); gl.uniform3f(u.uHor, C.hor[0] * air, C.hor[1] * air, C.hor[2] * air); gl.uniform1f(u.uAir, 1);
  gl.uniform3fv(u.uSnow, C.snow); gl.uniform3fv(u.uRock, C.rock); gl.uniform3fv(u.uNeedle, C.needle); gl.uniform3fv(u.uLamp, C.lampN); gl.uniform3fv(u.uTent, tentP);
  gl.uniform3fv(u.uLp, lp); gl.uniform3fv(u.uLc, lc); gl.uniform2f(u.uSway, 0, T);
  one(0, 0); gl.uniform1i(u.uMat, 3); glDraw(g.tent);
  one(1, 0); gl.uniform1i(u.uMat, 4); glDraw(g.people);
  gl.uniform1i(u.uMat, 1); gl.uniform2f(u.uSway, RM ? 0.001 : 0.004 + 0.006 * eBass.v, T); glDraw(g.pine, NNEAR);
  gl.uniform1i(u.uMat, 2); gl.uniform2f(u.uSway, 0.12, T * 2); glDraw(g.blade, NGRASS);
  gl.uniform2f(u.uSway, 0, T); glDraw(g.bank, NBANK);
  gl.uniform1i(u.uMat, 1); glDraw(g.tree, Q_TREE[lvl]);
  one(-1); gl.uniform1i(u.uMat, 0); glDraw(g.land);
}
function one(i) {
  if (i < 0) { gl.vertexAttrib4f(4, 0, 0, 0, 0); gl.vertexAttrib4f(5, 1, 1, 1, 0); return; }
  i *= 8; gl.vertexAttrib4f(4, propD[i], propD[i + 1], propD[i + 2], propD[i + 3]); gl.vertexAttrib4f(5, propD[i + 4], propD[i + 5], propD[i + 6], propD[i + 7]);
}
function drawMist(mir) {
  var u = G.mist.u, a = 0.10 + 0.07 * eBass.v + 0.06 * eMid.v;
  gl.useProgram(G.mist.prog); setView(u, mir);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
  gl.uniform3f(u.uCol, C.mist[0] * a, C.mist[1] * a, C.mist[2] * a); gl.uniform4f(u.uM, mistX, 0.62, 0, 0);
  gl.uniform2fv(u.uLx, lx); gl.uniform3fv(u.uLc, lc);
  gl.bindVertexArray(glEmptyVao()); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 4);
  gl.disable(gl.BLEND); gl.depthMask(true);
}

function drawGL(f, dt) {
  if (layout(glW / glH) && G) G.asp = -1;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('meteors: ' + e.message); return; }
  }
  if (G.asp !== LY.asp) { placeNear(); reup(G.pineB, nearD); reup(G.bankB, bankD); reup(G.bladeB, grassD); G.asp = LY.asp; }
  colours(f);
  camX = RM ? 0 : 0.5 * Math.sin(T * 0.063);
  skyTurn();
  colScale(C.lampN, C.lamp, lamp * 1.25);
  for (var i = 0; i < 2; i++) {
    var k = litI[i] * (i ? 0.055 : 0.085), D = i ? 1250 : 1000, c = i ? C.c0 : C.c1;
    lx[i * 2] = litX[i]; lx[i * 2 + 1] = litY[i];
    lp[i * 3] = litX[i] * D; lp[i * 3 + 1] = litY[i] * D + 60; lp[i * 3 + 2] = -D;
    for (var j = 0; j < 3; j++) lc[i * 3 + j] = (c[j] * 0.7 + 0.3) * k;
  }
  govBegin(gov);
  var lvl = gov.level, sc = Math.min(1, 1440 / glH) * gov.scale, w = Math.max(2, Math.round(glW * sc)), h = Math.max(2, Math.round(glH * sc));
  postSamples(Q_MSAA[lvl]); postResize(w, h);
  rtResize(G.mir, Math.max(2, w >> 1), Math.max(2, h >> 1));
  if (metCount) { gl.bindBuffer(gl.ARRAY_BUFFER, G.metBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, metPack, 0, metCount * MS); }

  var hz = (LY.hy + 1) * 0.5;
  rtBind(G.mir); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, G.mir.w, Math.min(G.mir.h, Math.ceil(G.mir.h * hz) + 3));
  gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
  drawWorld(-1, G.mir.w, G.mir.h, lvl); drawMist(-1);
  gl.disable(gl.SCISSOR_TEST);

  postBegin(); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  drawWorld(1, w, h, lvl);
  gl.useProgram(G.water.prog); var u = G.water.u; setView(u, 1);
  glBindTex(0, G.mir.tex); gl.uniform1i(u.uRef, 0);
  gl.uniform4f(u.uR, 1 / w, 1 / h, hz, 2 * LY.ta / h);
  gl.uniform4f(u.uW, flowT, 0.055 + 0.10 * eBass.v, Q_TAP[lvl], 0);
  gl.uniform4fv(u.uRt, ringT); gl.uniform4fv(u.uRa, ringA); gl.uniform2fv(u.uRo, ringO);
  gl.uniform3fv(u.uDeep, C.deep); colScale(C.glow, C.hor, 0.35); gl.uniform3fv(u.uGlow, C.glow); gl.uniform2fv(u.uLx, lx); gl.uniform3fv(u.uLc, lc);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  drawMist(1);
  POST.time = T;
  postEnd(POST);
  govEnd(gov, dt);
}

// ===========================================================================
// Canvas 2D fallback: the same night, simpler. Same meteors, same timing.
// ===========================================================================
var F = { stars: null, ridge: null };
function css(c, k, a) { return 'rgba(' + (Math.min(255, Math.pow(Math.max(0, c[0] * k), 0.4545) * 255) | 0) + ',' + (Math.min(255, Math.pow(Math.max(0, c[1] * k), 0.4545) * 255) | 0) + ',' + (Math.min(255, Math.pow(Math.max(0, c[2] * k), 0.4545) * 255) | 0) + ',' + a.toFixed(3) + ')'; }
function ridge2d(ctx, w, hz, dir, amp, top, base) {
  ctx.beginPath(); ctx.moveTo(0, hz);
  for (var i = 0; i <= 120; i++) ctx.lineTo(i / 120 * w, hz + dir * F.ridge[i] * amp);
  ctx.lineTo(w, hz); ctx.closePath();
  var g = ctx.createLinearGradient(0, hz + dir * amp * 1.1, 0, hz); g.addColorStop(0, top); g.addColorStop(1, base);
  ctx.fillStyle = g; ctx.fill();
}
function pine2d(ctx, x, y, h, col) {
  ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(x, y - h);
  for (var i = 1; i <= 9; i++) { ctx.lineTo(x + h * 0.022 * i, y - h * (1 - i * 0.105)); ctx.lineTo(x + h * 0.012 * i, y - h * (1.015 - i * 0.105)); }
  ctx.lineTo(x + h * 0.015, y); ctx.lineTo(x - h * 0.015, y);
  for (i = 9; i >= 1; i--) { ctx.lineTo(x - h * 0.012 * i, y - h * (1.015 - i * 0.105)); ctx.lineTo(x - h * 0.022 * i, y - h * (1 - i * 0.105)); }
  ctx.closePath(); ctx.fill();
}
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  layout(w / h); colours(f);
  var i, o, hz = h * (1 - (LY.hy + 1) / 2), S = h / (2 * LY.ta), cx = w / 2, g, x, y;
  if (!F.stars) {
    rs = 5; F.stars = new Float32Array(320 * 4); F.ridge = new Float32Array(121);
    for (i = 0; i < 320; i++) { F.stars[i * 4] = rnd(); F.stars[i * 4 + 1] = Math.pow(rnd(), 1.2); F.stars[i * 4 + 2] = 0.4 + 1.5 * Math.pow(rnd(), 4); F.stars[i * 4 + 3] = rnd() * 6.28; }
    for (i = 0; i <= 120; i++) F.ridge[i] = 0.25 + 0.95 * ridged(i / 19 + 2.2, 3.1);
  }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  g = ctx.createLinearGradient(0, 0, 0, hz);
  g.addColorStop(0, css(C.zen, 0.5, 1)); g.addColorStop(0.6, css(C.mid, 0.6, 1)); g.addColorStop(1, css(C.hor, 0.06 + 0.07 * eBass.v, 1));
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, hz);
  ctx.globalCompositeOperation = 'lighter';
  for (i = 0; i < 9; i++) {
    x = w * (0.12 + i * 0.1); y = hz * (0.78 - i * 0.095); var br = Math.max(h * 0.34, w * 0.13) * (1 + 0.2 * Math.sin(i * 2.1));
    g = ctx.createRadialGradient(x, y, 0, x, y, br);
    g.addColorStop(0, css(C.halo, 0.02 + 0.04 * eMid.v, 0.42)); g.addColorStop(1, css(C.halo, 0.03, 0));
    ctx.fillStyle = g; ctx.fillRect(x - br, y - br, br * 2, br * 2);
  }
  ctx.fillStyle = '#fff';
  for (i = 0; i < 320; i++) {
    o = i * 4; var tw = 0.6 + 0.25 * Math.sin(T * (1 + (i % 7) * 0.5) + F.stars[o + 3]) + 0.4 * hat.pulse;
    ctx.globalAlpha = clamp(tw * (0.35 + 0.35 * F.stars[o + 2]), 0, 1); ctx.beginPath(); ctx.arc(F.stars[o] * w, F.stars[o + 1] * hz, F.stars[o + 2] * 0.75, 0, 6.2832); ctx.fill();
  }
  ctx.globalAlpha = 1; ctx.lineCap = 'round';
  for (i = 0; i < metCount; i++) {
    o = i * MS; var t = metPack[o + 4], B = metPack[o + 5], u = Math.min(t / B, 1), kind = metPack[o + 8], late = Math.max(0, t - B);
    var r0 = metPack[o + 2], r1 = metPack[o + 3], back = kind === 3 ? 0.4 : 0.32;
    var rh = r0 + (r1 - r0) * metQ(u), rt = r0 + (r1 - r0) * metQ(clamp((t - back) / B, 0, 1)), al = Math.exp(-late / 0.25), c = kind > 1 ? C.c1 : C.c0;
    if (al < 0.02) continue;
    var hx = cx + (LY.rx + metPack[o] * rh) * S, hy = hz - (LY.ry + metPack[o + 1] * rh) * S, qx = cx + (LY.rx + metPack[o] * rt) * S, qy = hz - (LY.ry + metPack[o + 1] * rt) * S;
    g = ctx.createLinearGradient(hx, hy, qx, qy);
    g.addColorStop(0, 'rgba(255,255,255,' + (al * 0.95).toFixed(3) + ')'); g.addColorStop(0.25, css(c, 1, al * 0.7)); g.addColorStop(1, css(c, 0.6, 0));
    ctx.strokeStyle = g; ctx.lineWidth = Math.max(1, metPack[o + 6] * S * 1.7); ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(qx, qy); ctx.stroke();
    if (kind > 1) {
      var fr = metPack[o + 6] * S * (8 + late * 40);
      g = ctx.createRadialGradient(hx, hy, 0, hx, hy, fr); g.addColorStop(0, css(c, 1, al * 0.8)); g.addColorStop(1, css(c, 1, 0));
      ctx.fillStyle = g; ctx.fillRect(hx - fr, hy - fr, fr * 2, fr * 2);
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  ridge2d(ctx, w, hz, -1, S * 0.13, css(C.snow, 0.05 + 0.012 * Math.min(6, litI[0]), 1), css(C.hor, 0.03, 1));
  // The lake: the sky, upside down and dimmer, squeezed into the space below.
  g = ctx.createLinearGradient(0, hz, 0, h); g.addColorStop(0, css(C.hor, 0.05 + 0.06 * eBass.v, 1)); g.addColorStop(1, css(C.zen, 0.35, 1));
  ctx.fillStyle = g; ctx.fillRect(0, hz, w, h - hz);
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalCompositeOperation = 'source-over';
  ridge2d(ctx, w, hz, 1, S * 0.12, css(C.snow, 0.018, 0), css(C.snow, 0.03, 0.8));
  ctx.globalCompositeOperation = 'lighter';
  for (i = 0; i < 2; i++) {
    if (litI[i] < 0.05) continue;
    x = cx + litX[i] * S;
    for (var j = 0; j < 14; j++) {
      y = hz + (h - hz) * (j + 0.5) / 14; var ww = (6 + j * 2.5) * (h / 400) * (0.7 + 0.5 * Math.sin(flowT * 3 + j * 1.9));
      ctx.fillStyle = css(i ? C.c0 : C.c1, 0.6, Math.min(0.5, litI[i] * 0.05)); ctx.fillRect(x - ww + Math.sin(flowT * 2 + j) * 3, y, ww * 2, Math.max(1, h / 300));
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  // The tent on its bank.
  x = w * 0.285; y = hz + h * 0.05; var q = h * 0.055;
  ctx.fillStyle = css(C.zen, 0.15, 1); ctx.beginPath(); ctx.ellipse(x + q * 0.4, y, q * 3.2, q * 0.22, 0, 0, 6.2832); ctx.fill();
  var dark = css(C.zen, 0.3, 1);
  pine2d(ctx, x - q * 2.1, y, q * 3.4, dark); pine2d(ctx, w * 0.02, h * 0.8, h * 0.62, dark); pine2d(ctx, w * 0.02 + h * 0.2, h * 0.79, h * 0.4, dark); pine2d(ctx, w * 0.985, h * 0.8, h * 0.56, dark); pine2d(ctx, w * 0.985 - h * 0.2, h * 0.79, h * 0.33, dark);
  g = ctx.createRadialGradient(x, y - q * 0.3, 0, x, y - q * 0.3, q * 1.4); g.addColorStop(0, css(C.lamp, 0.6 * lamp, 1)); g.addColorStop(1, css(C.lamp, 0.16 * lamp, 1));
  ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(x - q * 1.2, y); ctx.quadraticCurveTo(x, y - q * 2.2, x + q * 1.2, y); ctx.closePath(); ctx.fill();
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  if (f.size.width > 0 && f.size.height > 0) layout(gl && !glFailed && glW > 0 ? LY.asp || f.size.width / f.size.height : f.size.width / f.size.height);
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
