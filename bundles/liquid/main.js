// Liquid: the inside of a lava lamp. Seven blobs of molten wax rise out of a
// glowing pool, stretch, touch, fuse and pinch apart in tinted liquid.
//
// WebGL2: the wax is one ray-marched distance field (an exponential smooth
// union, so normals and colour blending come free with every sample), shaded
// as translucent wax lit by the lamp underneath. Bubbles and glitter are point
// sprites tested against the wax depth. Without WebGL2 the same simulation is
// drawn as 2D metaballs. No settings, no network, no assets.
//
// The KIT: blocks are pasted from docs/viz-kit/kit.js.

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
  '  c = pow(max(c, 0.0), vec3(1.0 / 2.2));',   // saturation above 1 can push a channel below zero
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

// ── Simulation (shared by both renderers) ───────────────────────────────────
// World space: the tile is 2*hw wide and 2*hh high, y up, z toward the viewer.
// Each blob follows a slow convection cycle (rise hot, cool at the top, sink,
// melt back into the pool) and hangs on a soft spring from that path, so music
// can shove it about and it always finds its way home. All seven share one
// clock with even offsets: the lamp can never end up empty or bunched.
// Neighbours are 3/7 of a lap apart, so one climbs while the next one sinks.
var N = 7;
//            r     lane  phase  depth  class (0 = large/accent, 1 = small/accent2)
var DEF = [
  [0.350, 0, 0.000, 0.10, 0],
  [0.215, 1, 0.429, 0.22, 1],
  [0.330, 2, 0.857, -0.12, 0],
  [0.375, 3, 0.286, 0.02, 0],
  [0.225, 4, 0.714, 0.26, 1],
  [0.340, 5, 0.143, -0.08, 0],
  [0.235, 6, 0.571, 0.18, 1]
];
var bx = new Float32Array(N), by = new Float32Array(N), bz = new Float32Array(N);
var vx = new Float32Array(N), vy = new Float32Array(N), heat = new Float32Array(N);
var uBlob = new Float32Array(N * 4);   // xyz, radius
var uShape = new Float32Array(N * 4);  // 1/sx, 1/sy, heat, class
var FRONTS = 3, fronts = new Float32Array(FRONTS * 2), frontAt = 0;   // y, strength
var POOL = 16, pool = new Float32Array(POOL + 1);

var envBass = envNew(0.06, 0.5), envMid = envNew(0.08, 0.45), envTreb = envNew(0.03, 0.3), envLevel = envNew(0.2, 0.9);
var kick = beatNew(), snare = beatNew(), hat = beatNew(0.18);
var punch = springNew(2.6, 0.38), wobble = springNew(3.4, 0.16), idle = idleNew();
var S = { t: 0, clock: 0.03, rise: 0, ripple: 0, glow: 0, glint: 0, hw: 3, hh: 1, placed: false, k: 0.1, calm: 0 };

// Fewer lanes fit in a narrow tile, so the blobs shrink a little there.
var size = 1;
function pathY(i, hh) {
  var ph = S.clock + DEF[i][2] + 0.05 * Math.sin(S.t * 0.09 + i * 2.1);
  var s = 0.5 - 0.5 * Math.cos(ph * Math.PI * 2);
  s += (Math.acos(1 - 2 * s) / Math.PI - s) * 0.6;       // steady climb, soft turns
  return -hh * 0.84 + s * (hh * 1.84 - DEF[i][0] * size * 1.3);
}
function laneX(i, hw) {
  var span = hw - 0.30 - 0.12 * Math.min(1, hw / 2);
  return (DEF[i][1] / (N - 1) * 2 - 1) * span + 0.16 * Math.sin(S.t * 0.13 + i * 1.7) + 0.06 * Math.sin(S.t * 0.31 + i * 4.1);
}

function stepSim(f, dt) {
  var w = f.size.width, h = f.size.height, i, j;
  var asp = w > 0 && h > 0 ? w / h : 3;
  var hh = asp < 1 ? Math.min(1.7, 1 / asp) : 1, hw = hh * asp;
  var calm = f.reducedMotion ? 1 : 0;
  size = Math.max(0.78, Math.min(1.12, 0.62 + 0.17 * hw));
  S.calm = calm;
  envStep(envBass, f.bands.bass, dt);
  envStep(envMid, f.bands.mid, dt);
  envStep(envTreb, f.bands.treble, dt);
  envStep(envLevel, f.level, dt);
  idleStep(idle, f.level, dt);
  beatStep(kick, f.onset.kick, dt, 0.22);
  beatStep(snare, f.onset.snare, dt, 0.2);
  beatStep(hat, f.onset.hat, dt, 0.16);
  audSpectrum(f, dt, 0.05, 0.35);
  S.t += dt;
  S.clock += dt * (0.021 + 0.022 * envLevel.v);          // one lap: about 48 s idle, 28 s loud
  S.rise += dt * (0.10 + 0.22 * envLevel.v);
  S.ripple = (S.ripple + dt * (0.7 + 2.6 * envMid.v)) % (Math.PI * 20);   // wraps where every wave repeats
  S.glow += (kick.pulse - S.glow) * expK(dt, calm ? 0.35 : 0.025);
  S.glint += (hat.pulse - S.glint) * expK(dt, calm ? 0.3 : 0.015);

  if (kick.hit) {
    springKick(punch, (calm ? 0.05 : 0.22) * kick.strength);
    fronts[frontAt * 2] = -hh * 1.15;
    fronts[frontAt * 2 + 1] = kick.strength * (calm ? 0.35 : 1);
    frontAt = (frontAt + 1) % FRONTS;
    if (!calm) for (i = 0; i < N; i++) vy[i] += 1.5 * kick.strength * Math.max(0.12, Math.min(1, 0.55 - by[i] / hh * 0.6));
  }
  if (snare.hit && !calm) springKick(wobble, 0.24 * snare.strength);
  springStep(punch, 0, dt);
  springStep(wobble, 0, dt);
  for (i = 0; i < FRONTS; i++) {
    fronts[i * 2] += dt * (calm ? 1.3 : 3.4) * hh;
    fronts[i * 2 + 1] *= Math.exp(-dt / 0.55);
  }
  // The pool's surface swells under each part of the spectrum: bass in the
  // middle, treble toward both edges. Only what stands out of the average counts.
  var mean = 0;
  for (i = 0; i < 64; i++) mean += audSpec[i] / 64;
  for (i = 0; i <= POOL; i++) {
    var c = Math.abs(i / POOL * 2 - 1) * 56, a = c | 0, v = (audSpec[a] + audSpec[a + 1] + audSpec[a + 2] + audSpec[a + 3] + audSpec[a + 4]) * 0.2;
    v = Math.max(0, v - mean * 0.55 - 0.03);
    pool[i] += (Math.min(0.32, v * 0.5) - pool[i]) * expK(dt, 0.09);
  }

  // A narrow tile squeezes the same nodes together: smooth them so it stays wax.
  if (hw < 2.4) for (j = 0; j < 2; j++) {
    var prev = pool[0];
    for (i = 1; i < POOL; i++) { var cur = pool[i]; pool[i] += ((prev + pool[i + 1]) * 0.5 - cur) * expK(dt, 0.03 * hw); prev = cur; }
  }

  // Blobs: critically soft spring to the path, mutual push, sub-stepped.
  if (!S.placed || hw !== S.hw || hh !== S.hh) {
    var first = !S.placed;
    for (i = 0; i < N; i++) {
      bx[i] = first ? laneX(i, hw) : bx[i] * hw / S.hw;
      by[i] = first ? pathY(i, hh) : by[i] * hh / S.hh;
      bz[i] = DEF[i][3];
    }
    S.hw = hw; S.hh = hh; S.placed = true;
  }
  var n = Math.max(1, Math.ceil(dt * 119)), hs = dt / n, damp = Math.exp(-2.6 * hs);
  while (n-- > 0) {
    for (i = 0; i < N; i++) {
      var fx = (laneX(i, hw) - bx[i]) * 3.2, fy = (pathY(i, hh) - by[i]) * 5.5;
      for (j = 0; j < N; j++) {
        if (j === i) continue;
        var dx = bx[i] - bx[j], dy = by[i] - by[j], d = Math.sqrt(dx * dx + dy * dy) + 1e-3, reach = (DEF[i][0] + DEF[j][0]) * size * 0.98;
        if (d < reach) { var p = (reach - d) * 2.2 / d; fx += dx * p; fy += dy * p * 0.5; }
      }
      vx[i] = (vx[i] + fx * hs) * damp;
      vy[i] = (vy[i] + fy * hs) * damp;
    }
    for (i = 0; i < N; i++) { bx[i] += vx[i] * hs; by[i] += vy[i] * hs; }
  }

  var bass = envBass.v, swell = 1 + 0.42 * bass + punch.x;
  S.k = 0.055 + 0.13 * bass;                             // how far the wax reaches
  for (i = 0; i < N; i++) {
    var sm = DEF[i][4], r = DEF[i][0] * size, top = hh * 0.97;
    // Hot at the bottom, cooling as it climbs, plus the pulse as it passes.
    var pulse = 0;
    for (j = 0; j < FRONTS; j++) { var q = (by[i] - fronts[j * 2]) / 0.4; pulse += fronts[j * 2 + 1] * Math.exp(-q * q); }
    var target = clamp01(0.62 - by[i] / hh * 0.42) + pulse * 0.9;
    heat[i] += (target - heat[i]) * expK(dt, target > heat[i] ? 0.05 : 0.5);
    var st = Math.max(-0.2, Math.min(0.34, Math.abs(vy[i]) * 0.34));
    var gap = (top - by[i]) / (r * swell);
    if (gap < 1.15) st -= (1.15 - gap) * 0.5;            // flatten against the top
    st += wobble.x * (i & 1 ? 1 : -1) + 0.035 * Math.sin(S.t * 0.9 + i * 2.3);
    if (st < -0.32) st = -0.32;
    var sy = 1 + st, sx = 1 / Math.sqrt(sy);
    uBlob[i * 4] = bx[i]; uBlob[i * 4 + 1] = by[i];
    uBlob[i * 4 + 2] = bz[i] + 0.06 * Math.sin(S.t * 0.21 + i * 3.3);
    uBlob[i * 4 + 3] = r * swell * (sm ? 1 + 0.10 * envMid.v : 1);
    uShape[i * 4] = 1 / sx; uShape[i * 4 + 1] = 1 / sy; uShape[i * 4 + 2] = heat[i]; uShape[i * 4 + 3] = sm;
  }
}
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

// ── Colours ─────────────────────────────────────────────────────────────────
var cA = new Float32Array(3), cB = new Float32Array(3), cLiq = new Float32Array(3), cLamp = new Float32Array(3), cTmp = new Float32Array(3);
var EMBER = [1.0, 0.55, 0.22];
function stepColour(theme) {
  colTheme(theme);
  if (!colT.changed) return;
  colSat(cA, colT.accent, 1.1); colLift(cA, 0.24);
  colSat(cB, colT.accent2, 1.3); colLift(cB, 0.2);
  colCap(cA, 0.46); colCap(cB, 0.36);
  // The lamp: the accent, pushed warm. The liquid: the second colour, dark.
  colScale(cTmp, EMBER, 0.95);
  colMix(cLamp, cA, cTmp, 0.16); colMix(cLamp, cLamp, colWhite, 0.10);
  colMix(cLiq, colT.main, cB, 0.8);
  colSat(cLiq, cLiq, 1.35);
  colLift(cLiq, 0.2); colCap(cLiq, 0.2);
}

// ── WebGL2 ──────────────────────────────────────────────────────────────────
var FS_WAX = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec4 uBlob[7];',
  'uniform vec4 uShape[7];',
  'uniform float uPool[17];',
  'uniform vec2 uFront[3];',
  'uniform vec4 uView;',      // hw, hh, world size of a pixel, march steps
  'uniform vec4 uMus;',       // bass, mid, treble, level
  'uniform vec4 uHit;',       // kick glow, hat glint, smooth-union k, ripple phase
  'uniform vec4 uTime;',      // time, sway x, idle, calm
  'uniform vec3 uA, uB, uLiq, uLamp;',
  'in vec2 vUv;',
  'out vec4 o;',
  GLSL_NOISE,
  'float gPool, gSlope;',     // pool height and slope under this ray
  'float ripA, k1;',
  'vec4 acc; vec3 grad;',     // weighted (weight, heat, class, pool) and gradient
  'float poolAt(float x){',
  '  float u = clamp(x / uView.x * 0.5 + 0.5, 0.0, 0.9999) * 16.0; int i = int(u); float f = u - float(i); f = f * f * (3.0 - 2.0 * f);',
  '  float h = mix(uPool[i], uPool[i + 1], f);',
  '  return -uView.y + 0.17 + h + 0.035 * sin(x * 1.7 + uTime.x * 0.35) + 0.022 * sin(x * 3.9 - uTime.x * 0.5);',
  '}',
  // Exponential smooth union of seven stretched spheres and the pool.
  'float map(vec3 p){',
  '  float s = 0.0;',
  '  for (int i = 0; i < 7; i++) {',
  '    vec3 q = (p - uBlob[i].xyz) * uShape[i].xyx;',
  '    s += exp(-(length(q) - uBlob[i].w) * k1);',
  '  }',
  '  vec2 c = vec2(p.z * 0.8, p.y - gPool + 0.8 - gSlope * p.x);',
  '  s += exp(-(length(c) - 0.8) * k1);',
  '  vec3 w = p * vec3(7.0, 6.0, 7.0) + vec3(0.0, -uHit.w, uHit.w * 0.6);',
  '  return -log(s + 1e-20) / k1 + ripA * sin(w.x + 1.3 * sin(w.y * 0.5)) * sin(w.y) * cos(w.z);',
  '}',
  // The same field, keeping the blend weights and the analytic gradient.
  'void mapFull(vec3 p){',
  '  acc = vec4(0.0); grad = vec3(0.0);',
  '  for (int i = 0; i < 7; i++) {',
  '    vec3 q = (p - uBlob[i].xyz) * uShape[i].xyx; float l = length(q);',
  '    float w = exp(-(l - uBlob[i].w) * k1);',
  '    acc += w * vec4(1.0, uShape[i].z, uShape[i].w, 0.0);',
  '    grad += w * q * uShape[i].xyx / l;',
  '  }',
  '  vec2 c = vec2(p.z * 0.8, p.y - gPool + 0.8 - gSlope * p.x); float l = length(c);',
  '  float w = exp(-(l - 0.8) * k1);',
  '  acc += w * vec4(1.0, 1.0 + 0.8 * uHit.x, 0.5 + 0.5 * sin(p.x * 1.1 + uTime.x * 0.05), 1.0);',
  '  grad += w * vec3(-gSlope * c.y, c.y, c.x * 0.8) / l;',
  '  acc.yzw /= acc.x; grad /= acc.x;',
  '  vec3 r = p * vec3(7.0, 6.0, 7.0) + vec3(0.0, -uHit.w, uHit.w * 0.6);',
  '  float ph = r.x + 1.3 * sin(r.y * 0.5);',
  '  grad += ripA * vec3(7.0 * cos(ph) * sin(r.y) * cos(r.z), 6.0 * (sin(ph) * cos(r.y) + 0.65 * cos(r.y * 0.5) * cos(ph) * sin(r.y)) * cos(r.z), -7.0 * sin(ph) * sin(r.y) * sin(r.z));',
  '}',
  'float band(float y){ float b = 0.0; for (int i = 0; i < 3; i++) { float q = (y - uFront[i].x) / (0.30 * uView.y); b += uFront[i].y * exp(-q * q); } return b; }',
  // A photographer's soft box, as seen in the reflection direction r.
  'float box(vec2 r, vec2 c, vec2 h, float s){ vec2 d = abs(r - c) - h; return (1.0 - smoothstep(-s, s, d.x)) * (1.0 - smoothstep(-s, s, d.y)); }',
  'float ridge(vec2 p){ return 1.0 - abs(vnoise2(p) * 2.0 - 1.0); }',
  'void main(){',
  '  float hw = uView.x, hh = uView.y, T = uTime.x;',
  '  vec2 s = (vUv * 2.0 - 1.0);',
  // Curved glass: the picture is squeezed where the vessel turns away.
  '  float edge = smoothstep(1.0 - 0.45 / hw, 1.0, abs(s.x));',
  '  vec2 xy = vec2(s.x * hw + sign(s.x) * edge * edge * 0.22, s.y * hh);',
  '  vec3 ro = vec3(uTime.y, 0.35, 8.5), rd = normalize(vec3(xy, 0.0) - ro);',
  '  k1 = 1.0 / uHit.z; ripA = 0.0035 + 0.016 * uMus.y;',
  '  gSlope = (poolAt(xy.x + 0.04) - poolAt(xy.x - 0.04)) / 0.08; gPool = poolAt(xy.x) - gSlope * xy.x;',
  '  float yn = xy.y / hh, low = 0.5 - 0.5 * yn;',
  '  float hot = band(xy.y), power = 0.55 + 0.50 * uMus.w + 0.50 * uHit.x;',

  // ── the liquid
  '  float lampX = exp(-s.x * s.x * 0.7225);',
  '  float fall = exp(-(1.0 - low) * 2.6);',
  '  vec3 bg = uLiq * (0.03 + 0.09 * low * low) * (0.7 + 0.9 * uMus.w);',
  '  bg += mix(uLiq, uLamp, 0.15 + 0.6 * low * low) * fall * (0.35 + 0.65 * lampX) * 0.30 * power;',
  // Shafts of lamp light, cut by the wax that hangs below each point.
  '  float sh = 1.0; vec3 halo = vec3(0.0);',
  '  for (int i = 0; i < 7; i++) { float r = uBlob[i].w; float d = (xy.x - uBlob[i].x * (1.0 + 0.10 * (xy.y - uBlob[i].y))) / (r * (1.0 + 0.25 * max(0.0, xy.y - uBlob[i].y))); sh *= 1.0 - 0.62 * exp(-d * d * 1.6) * smoothstep(-0.1, 0.5, xy.y - uBlob[i].y); float e = max(0.0, length((xy - uBlob[i].xy) * uShape[i].xy) - r * 0.85); halo += mix(uA, uB, uShape[i].w) * exp(-e * 5.0) * (0.03 + 0.11 * uShape[i].z); }',
  '  float ray = vnoise2(vec2(xy.x * (2.6 - 0.5 * yn) + T * 0.05, T * 0.11)) * 0.6 + vnoise2(vec2(xy.x * (7.0 - 1.2 * yn) - T * 0.07, 9.0 + T * 0.16)) * 0.4;',
  '  bg += mix(uLiq, uLamp, 0.35) * pow(ray, 2.2) * exp(-(1.0 - low) * 1.5) * 0.42 * power;',
  '  bg *= sh;',
  // Caustic net on the back wall.
  '  vec2 cq = xy * 1.9 + vec2(T * 0.05, -T * 0.09); cq += 0.35 * vec2(sin(cq.y * 1.7 + T * 0.3), cos(cq.x * 1.5 - T * 0.24));',
  '  float ca = max(0.0, min(ridge(cq), ridge(cq * 1.37 + 7.3))); ca = pow(ca, 5.0);',
  '  bg += uLiq * ca * (0.05 + 0.55 * uMus.y) * (0.25 + low) * sh;',
  // Far wax, out of focus: slow company behind the seven.
  '  float far = 0.0;',
  '  for (int i = 0; i < 6; i++) { float fi = float(i); vec2 c = vec2((fi / 5.0 * 2.0 - 1.0) * hw * 0.92 + 0.2 * sin(T * 0.07 + fi * 2.0), sin(T * (0.055 + 0.006 * fi) + fi * 2.4) * hh * 0.85); float d = length((xy - c) * vec2(1.0, 0.85)) - 0.17 - 0.05 * sin(fi * 5.0) - 0.05 * uMus.x; far += exp(-d * 9.0); }',
  '  far = smoothstep(0.35, 2.2, far);',
  '  bg = mix(bg, mix(uA, uB, 0.5 + 0.5 * sin(xy.x * 1.3)) * (0.03 + 0.17 * fall + 0.03 * uMus.w) * power, far * 0.75);',
  '  bg += mix(uLamp, uA, 0.3) * hot * (0.10 + 0.22 * low) * (0.6 + 0.4 * ray);',

  // ── march the wax
  '  float t = (ro.z - 1.02) / -rd.z, tEnd = (ro.z + 0.85) / -rd.z, dm = 1e3, tm = t, px = uView.z;',
  '  int steps = int(uView.w);',
  '  for (int i = 0; i < 40; i++) {',
  '    if (i >= steps) break;',
  '    float d = map(ro + rd * t);',
  '    if (d < dm) { dm = d; tm = t; }',
  '    if (d < px * 0.4 || t > tEnd) break;',
  '    t += d * 0.92;',
  '  }',
  '  float cov = 1.0 - smoothstep(px * 0.4, px * 1.7, dm);',
  '  vec3 p = ro + rd * tm;',
  '  mapFull(p);',
  '  vec3 base = mix(uA, uB, smoothstep(0.1, 0.9, acc.z));',
  // Wax lights the liquid around it.
  '  bg += halo * power;',
  '  vec3 col = bg; float depth = 1.0;',
  '  if (cov > 0.0) {',
  '    vec3 n = normalize(grad), V = -rd;',
  '    float nv = clamp(dot(n, V), 0.0, 1.0);',
  // How much wax lies between this skin and the lamp, and behind the skin.
  '    vec3 L = normalize(vec3(-p.x * 0.12, -1.0, 0.25)), q = p - n * 0.04;',
  '    float th = max(0.0, -map(q + L * 0.10)) + max(0.0, -map(q + L * 0.26)) * 1.3 + max(0.0, -map(q + L * 0.48)) * 1.5;',
  '    float tv = max(0.0, -map(p + rd * 0.14)) + max(0.0, -map(p + rd * 0.36)) * 1.4;',
  '    float lit = exp(-th * 7.0), thin = exp(-tv * 5.0);',
  '    float yl = clamp(0.5 - 0.5 * p.y / hh, 0.0, 1.0);',
  '    float lamp = (0.32 + 0.68 * yl * yl) * power;',
  '    float wrap = clamp(dot(n, L) * 0.6 + 0.4, 0.0, 1.0);',
  // Marbling: folds of lighter wax seen slightly below the surface.
  '    vec3 m3 = p - V * 0.05; vec2 mq = vec2(m3.x * 2.1 + m3.z * 1.4, m3.y * 2.1 - m3.z) - vec2(0.0, T * 0.05);',
  '    mq += 0.9 * vec2(vnoise2(mq * 1.3 + T * 0.04), vnoise2(mq * 1.3 + 19.0 - T * 0.03));',
  '    float mar = ridge(mq * 2.0); float mar2 = smoothstep(0.35, 0.75, vnoise2(mq * 1.6 + 4.0)); mar = smoothstep(0.62, 1.0, mar) * nv;',
  '    float heatv = acc.y + band(p.y) * 0.7;',
  '    vec3 deep = base * base * 0.5 + base * 0.05, skin = base * (0.55 + base), glow = mix(base, uLamp, 0.18) + base * base * 0.9;',
  '    float face = smoothstep(-0.05, 1.0, nv);',
  '    vec3 c = deep * (0.16 + 0.16 * uMus.w) * (0.35 + 0.65 * face);',
  '    c += mix(deep, skin, lit) * (wrap * wrap * 1.0 + 0.05) * lamp * 0.95;',
  '    c += glow * lit * lit * lit * lamp * (0.5 + (1.3 + 0.9 * uMus.w) * heatv) * wrap * face;',
  '    c += skin * thin * (0.10 + 0.35 * heatv) * lamp;',
  // Light and dark folds, brighter where the wax is hot.
  '    c *= 0.34 + 0.70 * face - 0.34 * mar2 * face;',
  '    c += (skin + glow) * mar * (0.05 + 0.20 * heatv) * lamp;',
  '    c += skin * pow(clamp(dot(n, vec3(-0.42, 0.62, 0.66)), 0.0, 1.0), 2.5) * (0.13 + 0.10 * uMus.w) * (1.0 - 0.6 * acc.w);',     // weak cool fill from the cap
  '    c += glow * band(p.y) * (0.12 + 0.55 * wrap);',
  // The pool is the hottest wax: it glows from inside.
  '    c += glow * acc.w * (0.05 + 0.50 * yl) * (1.0 - smoothstep(-0.25, 0.30, p.y - gPool - gSlope * p.x + 0.16)) * power * 0.8;',
  // Wet skin: a soft box and a strip above, the lamp below, a rim where the glass is.
  '    vec3 R = reflect(rd, n); float F = 0.04 + 0.95 * pow(1.0 - nv, 3.0);',
  '    float sb = box(R.xy, vec2(-0.40, 0.66), vec2(0.20, 0.09), 0.13) + box(R.xy, vec2(0.70, 0.42), vec2(0.03, 0.26), 0.16) * 0.4;',
  '    sb = sb * sb * (1.0 - 0.75 * acc.w);',
  '    float hotspot = pow(max(dot(R, normalize(vec3(-0.40, 0.68, 0.62))), 0.0), 260.0) * (1.0 - acc.w);',
  '    vec3 white = mix(vec3(1.0), base, 0.25);',
  '    float sp = 0.45 + 0.35 * uMus.w + 1.3 * uMus.z + 0.8 * uHit.y;',
  '    c += (glow + skin * 0.4) * pow(1.0 - nv, 1.6) * (1.0 - smoothstep(-0.85, -0.1, n.y)) * (0.5 + 1.1 * heatv) * lamp * (1.0 - acc.w);',
  '    float fine = ridge(mq * 5.5 + 11.0); c += skin * smoothstep(0.55, 1.0, fine) * face * (0.02 + 0.09 * heatv) * lamp;',
  '    c += white * (sb * 0.42 + hotspot * 1.6) * smoothstep(0.0, 0.2, R.z) * sp;',
  '    c += mix(uLamp, uLiq, clamp(R.y * 0.5 + 0.5, 0.0, 1.0)) * (0.35 + 1.6 * base) * F * (0.5 + 0.9 * power) * (0.25 + 0.75 * (1.0 - smoothstep(-0.9, 0.3, R.y)) + 0.35 * smoothstep(0.2, 0.9, R.y));',
  // Depth: wax further back sinks into the liquid.
  '    float fog = clamp((0.45 - p.z) * 0.32, 0.0, 0.55) * (1.0 - 0.5 * uMus.w);',
  '    c = mix(c, bg * 0.8 + uLiq * 0.02, fog);',
  '    col = mix(bg, c, cov);',
  '    if (cov > 0.5) depth = clamp((1.2 - p.z) / 2.4, 0.0, 1.0);',
  '  }',

  // ── the vessel: cap shadow, long reflections on the glass
  '  col *= mix(0.55, 1.0, 1.0 - smoothstep(0.45, 1.02, s.y));',
  '  float g = (1.0 - abs(s.x)) * hw;',
  '  vec2 gq = vec2((g - 0.13) / 0.022, (g - 0.205) / 0.007); gq = exp(-gq * gq);',
  '  float gl1 = gq.x * 0.8 + gq.y * 0.5;',
  '  gl1 *= smoothstep(-0.95, -0.2, s.y) * (1.0 - smoothstep(0.55, 1.0, s.y));',
  '  col += mix(vec3(0.5), uLiq, 0.5) * gl1 * (0.035 + 0.06 * uMus.w + 0.05 * uHit.x);',
  '  col *= mix(1.0, 0.45, 1.0 - smoothstep(0.0, 0.10, g));',
  '  o = vec4(col, 1.0);',
  '  gl_FragDepth = depth;',
  '}'
].join('\n');

// Bubbles and glitter, no buffers: everything comes from gl_VertexID.
var BUBBLES = 70, GLITTER = 260;
var VS_PART = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec4 uView, uMus, uHit, uTime;',   // uView.z = pixels per world unit
  'uniform float uRise; uniform vec2 uFront[3];',
  'out vec4 vP;',       // kind, brightness, size in pixels, seed
  'vec3 h3(float n){ vec3 p = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973) + 0.137); p += dot(p, p.yzx + 33.33); return fract((p.xxy + p.yzz) * p.zyx); }',
  'void main(){',
  '  float id = float(gl_VertexID), hw = uView.x, hh = uView.y, T = uTime.x;',
  '  vec3 a = h3(id * 1.37 + 3.1), b = h3(id * 2.11 + 41.7);',
  '  bool bub = gl_VertexID < ' + BUBBLES + ';',
  '  float sp = bub ? 0.7 + 1.5 * b.x : 0.10 + 0.22 * b.x;',
  '  float L = 2.3 * hh, y = mod(a.y * L + uRise * sp, L) - 1.1 * hh;',
  '  float wob = bub ? 0.035 * sin(y * 7.0 + a.x * 40.0) : 0.10 * sin(T * 0.23 + a.x * 50.0);',
  '  vec3 p = vec3((a.x * 2.0 - 1.0) * hw + wob, y, mix(-0.7, 0.95, a.z));',
  '  float lap = floor((a.y * L + uRise * sp) / L);',
  '  float r, br, kind;',
  '  if (bub) {',
  // More of them are awake when the top end is busy; two or three always are.
  '    float gate = fract(b.y + lap * 0.618), open = 0.10 + 1.1 * uMus.z + 0.5 * uHit.y;',
  '    float on = 1.0 - smoothstep(open - 0.12, open, gate);',
  '    r = (0.012 + 0.030 * b.z * b.z) * (0.6 + 0.4 * smoothstep(-hh, hh, y)) * on;',
  '    br = on * (0.7 + 0.8 * uMus.w + 1.6 * uHit.y * step(0.6, b.x)); kind = 0.0;',
  '  } else {',
  '    float tw = pow(0.5 + 0.5 * sin(T * (1.2 + 2.2 * b.y) + b.z * 40.0), 10.0);',
  '    r = 0.007 + 0.006 * b.x; kind = 1.0;',
  '    br = (0.10 + tw * (0.5 + 3.2 * uMus.z)) * (0.35 + 0.65 * (1.0 - smoothstep(-hh, hh, y)));',
  '    for (int i = 0; i < 3; i++) { float q = (y - uFront[i].x) / (0.25 * hh); br += 0.9 * uFront[i].y * exp(-q * q) * b.y; }',
  '  }',
  '  vec3 ro = vec3(uTime.y, 0.35, 8.5); float k = ro.z / (ro.z - p.z);',
  '  vec2 s = ro.xy + (p.xy - ro.xy) * k;',
  '  gl_Position = vec4(s / vec2(hw, hh), clamp((1.2 - p.z) / 2.4, 0.0, 1.0) * 2.0 - 1.0, 1.0);',
  '  float px = 2.0 * r * k * uView.z;',
  '  float grow = max(px, 2.0); br *= min(1.0, px / 2.0) ;',
  '  if (r <= 0.0005) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }',
  '  gl_PointSize = grow + 2.0;',
  '  vP = vec4(kind, br, grow, b.z);',
  '}'
].join('\n');
var FS_PART = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec3 uA, uB, uLamp;',
  'in vec4 vP; out vec4 o;',
  'void main(){',
  '  vec2 q = (gl_PointCoord * 2.0 - 1.0) * (vP.z + 2.0) / vP.z; q.y = -q.y;',
  '  float r = length(q), aa = 2.0 / vP.z;',
  '  if (vP.x > 0.5) { float g = exp(-r * r * 2.2); o = vec4(mix(uLamp, uB, vP.w) * g * vP.y * 1.3 + g * g * vP.y * 0.25, 0.0); return; }',
  '  float in1 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa * 0.5, r);',
  '  float rim = smoothstep(0.45, 0.95, r) * in1;',
  '  float lamp = clamp(-q.y * 0.6 + 0.35, 0.0, 1.0);',
  '  vec3 pale = mix(uB, vec3(1.0), 0.45);',
  '  vec3 c = pale * rim * (0.16 + 0.10 * vP.y) + uLamp * rim * lamp * 1.3 * vP.y;',
  '  c += vec3(1.0) * exp(-dot(q - vec2(-0.35, 0.42), q - vec2(-0.35, 0.42)) * 16.0) * vP.y * in1;',
  '  c += uLamp * exp(-dot(q - vec2(0.1, -0.55), q - vec2(0.1, -0.55)) * 7.0) * 0.6 * vP.y * in1;',
  '  o = vec4(c, in1 * 0.22);',
  '}'
].join('\n');

var gov = govNew({ budgetMs: 8 });
var STEPS = [34, 32, 28, 26, 24];
var POST = { exposure: 0.92, bloom: 0.5, threshold: 0.85, knee: 0.5, radius: 1.1, vignette: 0.3, grain: 0.022, aberration: 0, saturation: 1.07, time: 0 };
var G = null, glFailed = false, builtGen = -1;
function buildGL() {
  postInit({ samples: 0, levels: 5, depth: true });
  return { wax: glProgram(GLSL_FULLSCREEN_VS, FS_WAX, 'wax'), part: glProgram(VS_PART, FS_PART, 'bubbles') };
}
function commonUniforms(u, z, w) {
  gl.uniform4f(u.uView, S.hw, S.hh, z, w);
  gl.uniform4f(u.uMus, envBass.v, envMid.v, envTreb.v, envLevel.v);
  gl.uniform4f(u.uHit, S.glow, S.glint, S.k, S.ripple);
  gl.uniform4f(u.uTime, S.t, S.calm ? 0 : 0.28 * Math.sin(S.t * 0.11), idle.v, S.calm);
  gl.uniform2fv(u.uFront, fronts);
  gl.uniform3fv(u.uA, cA); gl.uniform3fv(u.uB, cB); gl.uniform3fv(u.uLamp, cLamp);
}
function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('liquid: ' + e.message); return; }
  }
  govBegin(gov);
  var sc = Math.min(1, 1080 / glH) * gov.scale;          // wax is soft: 1080 lines is plenty
  postResize(Math.round(glW * sc), Math.round(glH * sc));
  postBegin();
  var ph = post.scene.h;
  gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); gl.depthMask(true);
  gl.useProgram(G.wax.prog);
  commonUniforms(G.wax.u, 2 * S.hh / ph, STEPS[gov.level]);
  gl.uniform3fv(G.wax.u.uLiq, cLiq);
  gl.uniform4fv(G.wax.u.uBlob, uBlob); gl.uniform4fv(G.wax.u.uShape, uShape); gl.uniform1fv(G.wax.u.uPool, pool);
  glDrawFullscreen();
  gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(G.part.prog);
  commonUniforms(G.part.u, ph / (2 * S.hh), 0);
  gl.uniform1f(G.part.u.uRise, S.rise * 1.6);
  gl.drawArrays(gl.POINTS, 0, ph < 160 ? 24 : BUBBLES + (gov.level > 2 ? GLITTER >> 1 : GLITTER));
  POST.time = S.t;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// Same simulation, drawn as flat metaballs: every close pair gets a waisted
// neck, then the seven gradients go on top.
function css(c, k, a) {
  var r = Math.min(1, c[0] * k), g = Math.min(1, c[1] * k), b = Math.min(1, c[2] * k);
  return 'rgba(' + Math.round(255 * Math.pow(r, 1 / 2.2)) + ',' + Math.round(255 * Math.pow(g, 1 / 2.2)) + ',' + Math.round(255 * Math.pow(b, 1 / 2.2)) + ',' + a.toFixed(3) + ')';
}
function neck(ctx, x1, y1, r1, x2, y2, r2, reach) {
  var dx = x2 - x1, dy = y2 - y1, d = Math.sqrt(dx * dx + dy * dy) + 1e-3, gap = d - r1 - r2;
  if (gap > reach) return;
  var w = 1 - Math.max(0, gap) / reach, ux = dx / d, uy = dy / d, e1 = r1 * (0.35 + 0.45 * w), e2 = r2 * (0.35 + 0.45 * w);
  var c1 = Math.sqrt(Math.max(0, r1 * r1 - e1 * e1)), c2 = Math.sqrt(Math.max(0, r2 * r2 - e2 * e2));
  var ax = x1 + ux * c1, ay = y1 + uy * c1, bx2 = x2 - ux * c2, by2 = y2 - uy * c2;
  var mx = (ax + bx2) / 2, my = (ay + by2) / 2, m = Math.min(e1, e2) * w * w * 0.9;
  ctx.beginPath();
  ctx.moveTo(ax - uy * e1, ay + ux * e1);
  ctx.quadraticCurveTo(mx - uy * m, my + ux * m, bx2 - uy * e2, by2 + ux * e2);
  ctx.lineTo(bx2 + uy * e2, by2 - ux * e2);
  ctx.quadraticCurveTo(mx + uy * m, my - ux * m, ax + uy * e1, ay - ux * e1);
  ctx.closePath();
  ctx.fill();
}
function draw2d(f) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, j;
  if (!(w > 0 && h > 0)) return;
  var u = h / (2 * S.hh), power = 0.55 + 0.7 * envLevel.v + 0.35 * S.glow;
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  var bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, css(cLiq, 0.015, 1));
  bg.addColorStop(0.6, css(cLiq, 0.07 * power, 1));
  bg.addColorStop(1, css(cLamp, 0.42 * power, 1));
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  // Heat pulses climbing through the liquid.
  ctx.globalCompositeOperation = 'lighter';
  for (i = 0; i < FRONTS; i++) {
    var fy = h / 2 - fronts[i * 2] * u, fr = 0.45 * S.hh * u, fg = ctx.createLinearGradient(0, fy - fr, 0, fy + fr), fa = Math.min(0.5, fronts[i * 2 + 1] * 0.4);
    fg.addColorStop(0, css(cLamp, 0.8, 0)); fg.addColorStop(0.5, css(cLamp, 0.8, fa)); fg.addColorStop(1, css(cLamp, 0.8, 0));
    ctx.fillStyle = fg;
    ctx.fillRect(0, fy - fr, w, fr * 2);
  }
  // Halos.
  for (i = 0; i < N; i++) {
    var hx = w / 2 + uBlob[i * 4] * u, hy = h / 2 - uBlob[i * 4 + 1] * u, hr = uBlob[i * 4 + 3] * u, hc = DEF[i][4] ? cB : cA;
    var hg = ctx.createRadialGradient(hx, hy, hr * 0.7, hx, hy, hr * 1.9);
    hg.addColorStop(0, css(hc, 0.6, 0.35 * power)); hg.addColorStop(1, css(hc, 0.6, 0));
    ctx.fillStyle = hg;
    ctx.beginPath(); ctx.arc(hx, hy, hr * 1.9, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  // Necks between neighbours, then the blobs.
  for (i = 0; i < N; i++) for (j = i + 1; j < N; j++) {
    ctx.fillStyle = css(DEF[i][4] && DEF[j][4] ? cB : cA, 0.5 * power, 1);
    neck(ctx, w / 2 + uBlob[i * 4] * u, h / 2 - uBlob[i * 4 + 1] * u, uBlob[i * 4 + 3] * u, w / 2 + uBlob[j * 4] * u, h / 2 - uBlob[j * 4 + 1] * u, uBlob[j * 4 + 3] * u, S.k * 2.4 * u);
  }
  for (i = 0; i < N; i++) {
    var px = w / 2 + uBlob[i * 4] * u, py = h / 2 - uBlob[i * 4 + 1] * u, r = uBlob[i * 4 + 3] * u, c = DEF[i][4] ? cB : cA, ht = heat[i];
    var rg = ctx.createRadialGradient(px, py + r * 0.75, r * 0.1, px, py, r * 1.15);
    rg.addColorStop(0, css(c, (1.0 + 0.9 * ht) * power, 1));
    rg.addColorStop(0.45, css(c, (0.55 + 0.35 * ht) * power, 1));
    rg.addColorStop(1, css(c, 0.26 * power, 1));
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(px, py, r / uShape[i * 4], r / uShape[i * 4 + 1], 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,' + (0.28 + 0.3 * envTreb.v + 0.25 * S.glint).toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(px - r * 0.36, py - r * 0.5, r * 0.2, r * 0.09, -0.6, 0, Math.PI * 2);
    ctx.fill();
  }
  // The pool, in front: blobs sink into it.
  var pg = ctx.createLinearGradient(0, h - 0.6 * u, 0, h);
  pg.addColorStop(0, css(cA, 0.5 * power, 0.96)); pg.addColorStop(1, css(cLamp, 1.3 * power, 1));
  ctx.fillStyle = pg;
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (i = 0; i <= 48; i++) {
    var pu = i / 48 * POOL, a = Math.min(POOL - 1, pu | 0), pf = pu - a, x = (i / 24 - 1) * S.hw;
    pf = pf * pf * (3 - 2 * pf);
    var ph = 0.17 + pool[a] + (pool[a + 1] - pool[a]) * pf + 0.035 * Math.sin(x * 1.7 + S.t * 0.35) + 0.022 * Math.sin(x * 3.9 - S.t * 0.5);
    ctx.lineTo(i / 48 * w, h - ph * u);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
  // Bubbles.
  ctx.lineWidth = Math.max(1, u * 0.006);
  for (i = 0; i < 26; i++) {
    var s1 = (i * 0.618) % 1, s2 = (i * 0.755 + 0.3) % 1, L = 2.3 * S.hh;
    var y = (s2 * L + S.rise * 1.6 * (0.7 + 1.5 * s1)) % L - 1.1 * S.hh;
    var al = clamp01((0.15 + 1.1 * envTreb.v - ((i * 0.37) % 1)) * 6) * 0.5;
    ctx.strokeStyle = css(cB, 1.6, al);
    ctx.beginPath();
    ctx.arc(w / 2 + ((s1 * 2 - 1) * S.hw + 0.035 * Math.sin(y * 7 + i)) * u, h / 2 - y * u, (0.012 + 0.02 * s2) * u, 0, Math.PI * 2);
    ctx.stroke();
  }
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  if (!(f.size.width > 0 && f.size.height > 0)) return;
  stepSim(f, dt);
  stepColour(f.theme);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
