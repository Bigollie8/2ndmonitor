// Pulse / Audio telemetry. Original monitor composition.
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

// Fixed-time sample clock: exactly .28 sweep widths per second at every FPS.
var N = 2048, RATE = N * .28, time = 0, sampleClock = 0, sampleNo = 0, pen = 0;
var trace = new Float32Array(N * 4), kickTimes = new Float64Array(12), kickStrength = new Float32Array(12);
var snareTimes = new Float64Array(12), snareStrength = new Float32Array(12), ki = 0, si = 0;
var kick = beatNew(.30, .18), snare = beatNew(.30, .12);
var bass = envNew(.035, .32), mid = envNew(.05, .3), high = envNew(.025, .2), level = envNew(.045, .40), idle = idleNew(), hats = envNew(.012,.10);
idle.v=1;idle.quiet=2;
var lastBeat = -100, bpm = 0, beatIntervals = new Float32Array(6), intervalCount = 0, intervalAt = 0, sortedIntervals = new Float32Array(6);
var reduced = false, G = null, builtGen = -1, failed = false;
var channels = [new Float32Array(3), new Float32Array(3), new Float32Array(3)];
var L = { w:0,h:0,m:0,s:1,x:0,y:0,rw:0,rh:0,side:0,top:0,tall:false,compact:false };
var rows = new Float32Array(12), bgRect = new Float32Array(4), packedColors=new Float32Array(9);
var gov = govNew({budgetMs:6});
var POST = {exposure:1,bloom:.3,threshold:.95,knee:.5,radius:.65,vignette:.2,grain:.012,aberration:0,saturation:1,time:0};
var fallbackColors=['#acdfd7','#c0b4df','#d4dddd'];
var digits = [], readBpm='--', readLevel='00', readBass='00';
for (var z=0;z<301;z++) digits.push(String(z));
for (var z=0;z<12;z++) {kickTimes[z]=-100;snareTimes[z]=-100;}
function gauss(x,c,w){x=(x-c)/w;return Math.exp(-x*x);}
function stepAudio(f,dt){
  var b=f.bands||{}, o=f.onset||{};
  time+=dt; reduced=!!f.reducedMotion;var prevBass=bass.v,prevLevel=level.v;
  envStep(bass,b.bass||0,dt);envStep(mid,b.mid||0,dt);envStep(high,b.treble||0,dt);envStep(level,f.level||0,dt);
  audSpectrum(f,dt,.025,.22);idleStep(idle,f.level||0,dt);envStep(hats,o.hat||0,dt);
  if(beatStep(kick,o.kick||0,dt,.2)){
    var gap=time-lastBeat;
    if(gap>=.25&&gap<=2){
      beatIntervals[intervalAt]=gap;intervalAt=(intervalAt+1)%6;intervalCount=Math.min(6,intervalCount+1);
      for(var q=0;q<intervalCount;q++)sortedIntervals[q]=beatIntervals[q];
      for(var q=1;q<intervalCount;q++){var iv=sortedIntervals[q],j=q-1;while(j>=0&&sortedIntervals[j]>iv){sortedIntervals[j+1]=sortedIntervals[j];j--;}sortedIntervals[j+1]=iv;}
      var med=intervalCount%2?sortedIntervals[(intervalCount-1)/2]:(sortedIntervals[intervalCount/2-1]+sortedIntervals[intervalCount/2])*.5;
      var next=60/med;bpm=bpm?bpm+(next-bpm)*.25:next;
    }else if(gap>3){bpm=0;intervalCount=0;intervalAt=0;}
    lastBeat=time;kickTimes[ki]=time;kickStrength[ki]=Math.min(1,(o.kick||0)*1.6);ki=(ki+1)%12;
  }
  if(beatStep(snare,o.snare||0,dt,.22)){snareTimes[si]=time;snareStrength[si]=(o.snare||0)*.7;si=(si+1)%12;}
  var end=Math.floor(time*RATE+1e-7), wf=f.waveform;
  while(sampleNo<end){
    sampleNo++;sampleClock=sampleNo/RATE;
    var a=(.018+.07*idle.v)*Math.sin(sampleClock*1.35), low=0;
    // The low-gain real waveform remains in the rhythm lead.
    if(wf&&wf.length)a+=(wf[(sampleNo*3)%wf.length]-128)/128*.055;
    a+=Math.sin(sampleClock*190)*hats.v*.045;
    for(var j=0;j<12;j++){
      var t=sampleClock-kickTimes[j];
      if(t>=0&&t<.55){
        var v=kickStrength[j];
        a+=v*(.1*gauss(t,.014,.010)-.16*gauss(t,.037,.009)+.98*gauss(t,.063,.012)-.40*gauss(t,.096,.018));
        var ramp=Math.min(1,t/.04);ramp=ramp*ramp*(3-2*ramp);
        low+=v*ramp*(.7*gauss(t,.12,.073)+.23*gauss(t,.27,.11));
      }
      t=sampleClock-snareTimes[j];if(t>=0&&t<.65)a+=snareStrength[j]*.45*gauss(t,.25,.095);
    }
    var frac=Math.max(0,Math.min(1,(sampleClock-time+dt)/dt));
    var sampleBass=prevBass+(bass.v-prevBass)*frac,sampleLevel=prevLevel+(level.v-prevLevel)*frac;
    var p=pen*4;
    trace[p]=Math.max(-.45,Math.min(1.1,a));
    trace[p+1]=Math.min(1.1,low*(.5+sampleBass*.6)+sampleBass*.32+idle.v*(.07+.045*Math.sin(sampleClock*1.1)));
    trace[p+2]=Math.pow(Math.max(0,sampleLevel),2)*1.15+idle.v*(.075+.05*Math.sin(sampleClock*.95+.8));
    trace[p+3]=sampleClock;
    pen=(pen+1)%N;
  }
  readBpm=time-lastBeat>3||!bpm?'--':digits[Math.min(300,Math.round(bpm))];
  readLevel=digits[Math.min(100,Math.max(0,Math.round((f.level||0)*100)))];
  readBass=digits[Math.min(100,Math.max(0,Math.round(bass.v*100)))];
  colTheme(f.theme);
  channels[0].set(colT.accent);colLift(channels[0],.36);
  channels[1].set(colT.accent2);colLift(channels[1],.26);
  channels[2].set(colT.highlight);colLift(channels[2],.22);
  if(colT.changed)for(var j=0;j<3;j++){var c=channels[j];fallbackColors[j]='rgb('+Math.round(Math.pow(c[0],1/2.2)*255)+','+Math.round(Math.pow(c[1],1/2.2)*255)+','+Math.round(Math.pow(c[2],1/2.2)*255)+')';}
}
function layout(w,h){
 L.w=w;L.h=h;L.s=Math.max(h<220?.58:.8,Math.min(1.7,h/720,w/1000));L.m=Math.max(14,Math.min(w,h)*.045);
 L.tall=w/h<1.05;L.compact=h<220;L.top=L.m+48*L.s;
 L.x=L.m+12*L.s;L.y=L.top+14*L.s;
 L.side=L.tall?w-L.m: w-Math.max(160*L.s,w*.23);
 if(L.tall)L.y+=148*L.s;
 L.rw=(L.tall?w-L.m:L.side-25*L.s)-L.x;L.rh=h-L.y-L.m-26*L.s;
 if(L.compact){L.top=L.m+22*L.s;L.y=L.top+10;L.rh=h-L.y-L.m-8;}
 rows[0]=L.y;rows[1]=L.rh*(L.compact?1:.49);rows[2]=rows[0]+rows[1]*.70;rows[3]=rows[1]*.68;
 rows[4]=L.y+L.rh*.51;rows[5]=L.rh*.24;rows[6]=rows[4]+rows[5]*.78;rows[7]=rows[5]*.77;
 rows[8]=L.y+L.rh*.77;rows[9]=L.rh*.23;rows[10]=rows[8]+rows[9]*.8;rows[11]=rows[9]*.80;
 bgRect[0]=L.x;bgRect[1]=L.y;bgRect[2]=L.rw;bgRect[3]=L.rh;
}
var BG_FS=`#version 300 es
precision highp float;
in vec2 vUv;out vec4 outColor;
uniform vec2 uSize;uniform vec4 uRect;uniform vec3 uAccent,uBg;
uniform float uSide,uMargin,uTop,uTall,uPen,uBeatAge,uCompact,uMid,uTreble,uReduced;
uniform sampler2D uTrace;uniform vec4 uRows[3];uniform vec3 uColors[3];
float line(float p,float period){float d=abs(mod(p+period*.5,period)-period*.5);return 1.-smoothstep(.25,1.1,d);}
void main(){
 vec2 p=vec2(vUv.x,1.-vUv.y)*uSize;
 vec3 c=uBg*.27+vec3(.0035,.0045,.0055);
 float edge=min(min(p.x,uSize.x-p.x),min(p.y,uSize.y-p.y));
 float rim=edge-uMargin*.42;
 c+=uAccent*(.045*exp(-rim*rim/2.)+.009*exp(-rim*rim/50.));
 c*=.65+.35*smoothstep(uMargin*.4,uMargin,edge);
 vec2 q=p-uRect.xy;float inR=step(0.,q.x)*step(0.,q.y)*step(q.x,uRect.z)*step(q.y,uRect.w);
 float cell=max(15.,uRect.w/35.);
 float grid=max(line(q.x,cell),line(q.y,cell));
 float minor=max(line(q.x,cell/5.),line(q.y,cell/5.));
 c+=uAccent*(grid*.012+minor*.002)*inR;
 float ix=clamp(q.x/uRect.z,0.,1.)*2047.;
 int ti=int(ix);vec4 sampleValue=mix(texelFetch(uTrace,ivec2(ti,0),0),texelFetch(uTrace,ivec2(min(2047,ti+1),0),0),fract(ix));
 float age=mod(uPen-ix+2048.,2048.)/2048.;
 float visible=step(124.,mod(ix+1.-uPen+2048.,2048.))*inR;
 for(int ch=0;ch<3;ch++){
  if(ch>0&&uCompact>.5)break;
  vec4 r=uRows[ch];float cy=r.z-sampleValue[ch]*r.w;
  float d=abs(p.y-cy), lane=step(r.x,p.y)*step(p.y,r.x+r.y);
  float freshness=.15+.85*pow(1.-age,1.8);
  float pool=exp(-d*d/max(35.,r.y*r.y*.0025));
  c+=uColors[ch]*pool*(.026+grid*.07)*freshness*visible*lane;
  if(ch>0){
   float fill=step(cy,p.y)*step(p.y,r.z)*pow(max(0.,1.-(p.y-cy)/max(1.,r.z-cy)),1.4);
   c+=uColors[ch]*fill*(.08+.11*freshness)*(ch==1?1.+uMid:1.)*visible*lane;
  }
 }
 // A localized phosphor excitation expands from the pen, never the whole display.
 vec2 penPos=vec2(uRect.x+uPen/2048.*uRect.z,uRows[0].z);
 vec2 dp=p-penPos;dp.y*=.75;
 float ageBeat=clamp(uBeatAge,0.,.35), radius=max(18.,uRect.w*.022)+ageBeat*uRect.w*.15;
 float shock=exp(-dot(dp,dp)/(radius*radius))*pow(max(0.,1.-uBeatAge/.35),1.5)*(1.-uReduced);
 c+=uAccent*shock*(.075+grid*.22+minor*.045)*inR;
 float comet=exp(-pow((p.x-penPos.x)/max(6.,uRect.w*.016),2.));
 c+=uAccent*comet*.009*(.7+uTreble)*inR;
 c+=uAccent*.003*exp(-pow((q.y/uRect.w-.2)*3.,2.))*inR;
 float division=exp(-abs(p.x-uSide)*1.5)*step(uTop,p.y)*step(p.y,uSize.y-uMargin)*(1.-uTall);
 c+=uAccent*division*.1;
 float header=exp(-abs(p.y-uTop)*1.5)*step(uMargin,p.x)*step(p.x,uSize.x-uMargin);
 c+=uAccent*header*.1;
 // Fine screen texture, fixed in place rather than noisy with every frame.
 c*=.985+.015*cos(p.y*3.14159);
 float glass=exp(-pow((p.y/uSize.y+p.x/uSize.x*.16-.1)*12.,2.));
 c+=mix(uAccent,vec3(1.),.7)*.009*glass;
 c+=uAccent*.003*exp(-pow((p.y/uSize.y+p.x/uSize.x*.3-.8)*8.,2.));
 outColor=vec4(c,1.);
}`;
var TRACE_VS=`#version 300 es
precision highp float;precision highp sampler2D;
uniform sampler2D uTrace;uniform vec2 uSize;uniform vec4 uLine;
uniform int uChannel;uniform float uWidth,uPen;
out vec2 vPos;flat out vec2 vA,vB;flat out float vAge,vHide;
vec2 point(int i){vec4 d=texelFetch(uTrace,ivec2(i,0),0);return vec2(uLine.x+float(i)/2047.*uLine.z,uLine.y-d[uChannel]*uLine.w);}
void main(){
 int i=gl_InstanceID;vec2 a=point(i),b=point(i+1);
 vec2 dir=normalize(b-a+vec2(.00001,0.)),n=vec2(-dir.y,dir.x);
 float along=float(gl_VertexID/2),side=float(gl_VertexID%2)*2.-1.;
 vec2 p=mix(a,b,along)+dir*(along*2.-1.)*uWidth+n*side*uWidth;
 vPos=p;vA=a;vB=b;vAge=mod(uPen-float(i)+2048.,2048.)/2048.;
 vHide=mod(float(i)+1.-uPen+2048.,2048.)<124.?1.:0.;
 gl_Position=vec4(p/uSize*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
}`;
var TRACE_FS=`#version 300 es
precision highp float;
in vec2 vPos;flat in vec2 vA,vB;flat in float vAge,vHide;
uniform vec3 uColor;uniform float uWeight,uGlow;out vec4 outColor;
void main(){if(vHide>.5)discard;vec2 ba=vB-vA,pa=vPos-vA;
 float d=length(pa-ba*clamp(dot(pa,ba)/max(dot(ba,ba),.000001),0.,1.));
 float core=1.-smoothstep(uWeight,uWeight+1.,d);
 float halo=exp(-d*d/24.)*.20*uGlow;
 float age=mix(.16,1.,pow(1.-vAge,1.2));
 float hot=exp(-vAge*45.);
 vec3 c=uColor*(core*1.65+halo)*age;
 c+=mix(uColor,vec3(1.),.85)*core*(.08+hot*.85);
 outColor=vec4(c,1.);
}`;
var UI_VS=`#version 300 es
precision highp float;
layout(location=0)in vec4 aRect;layout(location=1)in vec4 aUV;layout(location=2)in vec4 aColor;
uniform vec2 uSize;out vec2 vUV;out vec4 vColor;
void main(){vec2 q=vec2(float(gl_VertexID/2),float(gl_VertexID%2));vec2 p=aRect.xy+q*aRect.zw;
 gl_Position=vec4(p/uSize*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);vUV=aUV.xy+q*aUV.zw;vColor=aColor;}`;
var UI_FS=`#version 300 es
precision highp float;
in vec2 vUV;in vec4 vColor;uniform sampler2D uAtlas;out vec4 outColor;
void main(){float a=texture(uAtlas,vUV).a*vColor.a;outColor=vec4(pow(max(vColor.rgb,vec3(0.)),vec3(1./2.2)),a);}`;
var uiData=new Float32Array(1024*12),uiCount=0;
var uiWhite=new Float32Array([.72,.79,.79]),uiMuted=new Float32Array([.36,.44,.45]);
function quad(x,y,w,h,u,v,uw,vh,c,a){
 if(uiCount>=1024)return;var k=uiCount++*12;
 uiData[k]=x;uiData[k+1]=y;uiData[k+2]=w;uiData[k+3]=h;
 uiData[k+4]=u;uiData[k+5]=v;uiData[k+6]=uw;uiData[k+7]=vh;
 uiData[k+8]=c[0];uiData[k+9]=c[1];uiData[k+10]=c[2];uiData[k+11]=a;
}
function rect(x,y,w,h,c,a){quad(x,y,w,h,.968,.86,.001,.001,c,a);}
function text(s,x,y,size,c,a,spacing){
 size=Math.max(11,size);x=Math.round(x);y=Math.round(y);
 var step=size*.60+(spacing||0);
 for(var j=0;j<s.length;j++){
  var n=s.charCodeAt(j)-32;if(n<0||n>94)n=31;
  quad(x+j*step-size*.05,y-size*.2,size*64/48,size*80/48,(n%16)/16,Math.floor(n/16)*80/512,1/16,80/512,c,a);
 }
}
function textWidth(s,size,spacing){
 size=Math.max(11,size);return Math.max(0,s.length-1)*(size*.60+(spacing||0))+size*(G.inkRight[s.charCodeAt(s.length-1)-32]||.6);
}
function rightText(s,x,y,size,c,a,spacing){text(s,x-textWidth(s,size,spacing),y,size,c,a,spacing);}
function glowQuad(x,y,w,h,c,a){quad(x-w/2,y-h/2,w,h,900/1024,404/512,56/1024,72/512,c,a);}
function buildGL(){
 postInit({samples:0,levels:3,depth:false});
 var g={bg:glProgram(GLSL_FULLSCREEN_VS,BG_FS,'pulse glass'),line:glProgram(TRACE_VS,TRACE_FS,'pulse traces'),ui:glProgram(UI_VS,UI_FS,'pulse typography')};
 g.data=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,g.data);gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,N,1);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 var canvas=document.createElement('canvas');canvas.width=2048;canvas.height=1024;var c=canvas.getContext('2d');
 c.scale(2,2);c.fillStyle='#fff';c.font='500 48px monospace';c.textBaseline='top';
 g.inkRight=new Float32Array(95);
 for(var i=0;i<95;i++){var glyph=String.fromCharCode(i+32);c.fillText(glyph,i%16*64+2,Math.floor(i/16)*80+8);g.inkRight[i]=(c.measureText(glyph).actualBoundingBoxRight+2)/48-.05;}
 c.fillRect(15*64,5*80,64,80);
 c.clearRect(14*64,5*80,64,80);
 var glow=c.createRadialGradient(14*64+32,5*80+40,1,14*64+32,5*80+40,30);
 glow.addColorStop(0,'#fff');glow.addColorStop(.15,'rgba(255,255,255,.9)');glow.addColorStop(.4,'rgba(255,255,255,.2)');glow.addColorStop(1,'rgba(255,255,255,0)');
 c.fillStyle=glow;c.fillRect(14*64,5*80,64,80);
 g.atlas=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,g.atlas);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
 gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAX_LEVEL,4);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 g.vao=gl.createVertexArray();g.buf=gl.createBuffer();gl.bindVertexArray(g.vao);gl.bindBuffer(gl.ARRAY_BUFFER,g.buf);gl.bufferData(gl.ARRAY_BUFFER,uiData.byteLength,gl.DYNAMIC_DRAW);
 for(var i=0;i<3;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,4,gl.FLOAT,false,48,i*16);gl.vertexAttribDivisor(i,1);}
 return g;
}
function makeUI(f){
 uiCount=0;var s=L.s,m=L.m,x=L.x,y=L.y,w=L.rw;
 var a=channels[0],b=channels[1],c=channels[2],label=Math.max(11,11*s);
 text('PULSE',m,L.compact?m-4:m,22*s,uiWhite,1,3*s);
 if(!L.compact&&L.w>760)text('AUDIO TELEMETRY',m+122*s,m+7*s,label,uiMuted,.85,1*s);
 rightText(time-lastBeat>3?'STANDBY':'SIGNAL LIVE',L.w-m,m+(L.compact?0:7*s),label,a,.95,.5*s);
 if(!L.compact){
  text('01  RHYTHM',x,y+5*s,label,a,.95,.8*s);
  text('02  LOW END',x,rows[4]+3*s,label,b,.95,.8*s);
  text('03  ENVELOPE',x,rows[8]+3*s,label,c,.95,.8*s);
  rect(x,rows[4]-5*s,w,.7,uiMuted,.35);rect(x,rows[8]-5*s,w,.7,uiMuted,.35);
  if(L.h>420&&!L.tall){
   text('3.57 s WINDOW',x,L.h-m-5*s,label,uiMuted,.85,.4*s);
   rightText('CONTINUOUS SWEEP',x+w,L.h-m-5*s,label,uiMuted,.85,.4*s);
  }
 }
 var vx=L.tall?x:L.side+20*s,vy=L.tall?L.top+18*s:L.y+5*s;
 var vw=L.tall?L.rw:L.w-m-vx;
 var big=Math.min(L.tall?65*s:94*s,vw/(L.tall?4.6:2.0));
 if(L.compact)big=Math.min(40,vw/2.05);
 var beatLight=reduced?0:Math.pow(Math.max(0,1-(time-lastBeat)/.35),1.5);
 glowQuad(vx+big*.86,vy+24+big*.5,big*2.5,big*1.6,a,beatLight*.22);
 text('BEAT RATE',vx,vy,label,a,.95,.5*s);
 text(readBpm,vx-2*s,vy+19*s,big,a,1,-2*s);
 text('KICK / MIN',vx,vy+19*s+big*1.04,label,uiMuted,.95,.3*s);
 if(!L.tall)rect(vx+vw-5,vy+3,4,4,a,reduced?(time-lastBeat<3?.8:.18):.2+kick.pulse*.8);
 var ly=L.tall?vy:L.compact?vy+82:rows[4]+3*s;
 var lx=L.tall?vx+vw*.39:vx,ls=L.compact?26:43*s;
 var bw=L.tall?vw*.23:vw;
 text('LVL',lx,ly,label,c,.95,.5*s);
 text(readLevel,L.compact?lx+34:lx,L.compact?ly-3:ly+20*s,ls,c,1,-s);
 var barY=L.compact?ly+30:ly+72*s;
 for(var i=0;i<24;i++)rect(lx+i*bw/24,barY,Math.max(1,bw/24-1.5*s),4*s,c,i/24<(f.level||0)?.85:.13);
 if(!L.compact){
  var sx=L.tall?vx+vw*.71:vx,sw=L.tall?vw*.29:vw;
  var sy=L.tall?vy:rows[8]+3*s;
  text('SPECTRUM',sx,sy,label,c,.85,.35*s);
  var yy=L.tall?vy+78*s:rows[8]+rows[9]-14*s;
  var maxH=Math.max(8,yy-sy-label-9*s);
  for(var i=0;i<16;i++){
   var bh=Math.max(2,audSpec[i*4]*maxH),bc=i<6?b:i<11?a:c;
   rect(sx+i*sw/16,yy-bh,Math.max(1,sw/16-3*s),bh,bc,.5+audSpec[i*4]*.4);
   rect(sx+i*sw/16,yy-bh-3*s,Math.max(1,sw/16-3*s),1,bc,.95);
  }
  if(!L.tall&&rows[9]>115){text('LOW',sx,yy+7*s,label,uiMuted,.85,0);rightText('HIGH',sx+sw,yy+7*s,label,uiMuted,.85,0);}
 }
 // Three distinct band meters make mid and treble energy visible at a glance.
 if(!L.compact&&!L.tall&&rows[1]>185){
  var meterY=vy+big+60*s,meterW=(vw-20*s)/3;
  for(var j=0;j<3;j++){
   var en=j===0?bass.v:j===1?mid.v:Math.min(1,high.v+hats.v),mc=channels[j],mx=vx+j*(meterW+10*s);
   text(j===0?'BASS':j===1?'MIDS':'AIR',mx,meterY,label,mc,.85,0);
   rect(mx,meterY+21*s,meterW,4*s,mc,.13);rect(mx,meterY+21*s,meterW*en,4*s,mc,.8);
  }
 }
 var px=x+((pen+N-1)%N)/(N-1)*w;
 for(var ch=0;ch<(L.compact?1:3);ch++){
  var py=rows[ch*4+2]-trace[((pen+N-1)%N)*4+ch]*rows[ch*4+3];
  var r=(reduced?15:18+high.v*12+hats.v*18)*s;
  glowQuad(px,py,r*2,r*2,channels[ch],.65);glowQuad(px,py,10*s,12*s,uiWhite,1);
 }
}
function drawGL(f,dt){
 if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;failed=true;console.error('pulse: '+e.message);return;}}
 var w=f.size.width,h=f.size.height;layout(w,h);govBegin(gov);
 var scale=Math.min(1,1440/glH)*gov.scale;postResize(Math.round(glW*scale),Math.round(glH*scale));postBegin();
 gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
 gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G.data);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,N,1,gl.RGBA,gl.FLOAT,trace);
 var u=G.bg.u;gl.useProgram(G.bg.prog);gl.uniform2f(u.uSize,w,h);gl.uniform4fv(u.uRect,bgRect);gl.uniform3fv(u.uAccent,channels[0]);gl.uniform3fv(u.uBg,colT.bg);
 gl.uniform1f(u.uSide,L.side);gl.uniform1f(u.uMargin,L.m);gl.uniform1f(u.uTop,L.top);gl.uniform1f(u.uTall,L.tall?1:0);
 gl.uniform1i(u.uTrace,0);gl.uniform1f(u.uPen,pen);gl.uniform1f(u.uBeatAge,time-lastBeat);gl.uniform1f(u.uCompact,L.compact?1:0);
 gl.uniform1f(u.uMid,mid.v);gl.uniform1f(u.uTreble,high.v);gl.uniform1f(u.uReduced,reduced?1:0);
 packedColors.set(channels[0],0);packedColors.set(channels[1],3);packedColors.set(channels[2],6);
 gl.uniform4fv(u.uRows,rows);gl.uniform3fv(u.uColors,packedColors);glDrawFullscreen();
 gl.useProgram(G.line.prog);u=G.line.u;gl.uniform1i(u.uTrace,0);gl.uniform2f(u.uSize,w,h);gl.uniform1f(u.uPen,pen);gl.uniform1f(u.uWidth,8*L.s);
 gl.enable(gl.BLEND);gl.blendEquation(gl.MAX);gl.blendFunc(gl.ONE,gl.ONE);gl.bindVertexArray(glEmptyVao());
 for(var ch=0;ch<(L.compact?1:3);ch++){
  gl.uniform1i(u.uChannel,ch);gl.uniform4f(u.uLine,L.x,rows[ch*4+2],L.rw,rows[ch*4+3]);gl.uniform3fv(u.uColor,channels[ch]);
  gl.uniform1f(u.uWeight,(ch===0?1.:.75+(ch===1?mid.v*.8:0))*L.s);gl.uniform1f(u.uGlow,reduced?.8:.85+high.v*.5+(ch===1?mid.v*.5:0));
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,N-1);
 }
 gl.blendEquation(gl.FUNC_ADD);gl.disable(gl.BLEND);POST.time=time;postEnd(POST);
 makeUI(f);gl.useProgram(G.ui.prog);u=G.ui.u;gl.uniform2f(u.uSize,w,h);gl.uniform1i(u.uAtlas,0);
 gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G.atlas);gl.bindVertexArray(G.vao);gl.bindBuffer(gl.ARRAY_BUFFER,G.buf);
 gl.bufferSubData(gl.ARRAY_BUFFER,0,uiData,0,uiCount*12);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,uiCount);gl.disable(gl.BLEND);
 govEnd(gov,dt);
}
function draw2d(f){
 var ctx=fallbackCtx(f);if(!ctx)return;var w=f.size.width,h=f.size.height;layout(w,h);
 var theme=f.theme||{},accent=theme.accent||'#b1c1d0';
 ctx.globalAlpha=1;ctx.fillStyle='#080d10';ctx.fillRect(0,0,w,h);
 ctx.strokeStyle=accent;ctx.globalAlpha=.07;ctx.lineWidth=1;ctx.beginPath();
 var cell=Math.max(16,L.rw/30);
 for(var xx=L.x;xx<L.x+L.rw;xx+=cell){ctx.moveTo(xx,L.y);ctx.lineTo(xx,L.y+L.rh);}
 for(var yy=L.y;yy<L.y+L.rh;yy+=cell){ctx.moveTo(L.x,yy);ctx.lineTo(L.x+L.rw,yy);}ctx.stroke();
 for(var ch=0;ch<(L.compact?1:3);ch++){
  ctx.strokeStyle=fallbackColors[ch];ctx.shadowColor=fallbackColors[ch];ctx.shadowBlur=5*(f.dpr||1);
  ctx.lineWidth=ch===0?1.7:1.3;ctx.globalAlpha=.8;ctx.beginPath();var started=false;
  for(var i=0;i<N;i++){
   if((i-pen+N)%N<123){started=false;continue;}
   var px=L.x+i/(N-1)*L.rw,py=rows[ch*4+2]-trace[i*4+ch]*rows[ch*4+3];
   if(started)ctx.lineTo(px,py);else{ctx.moveTo(px,py);started=true;}
  }ctx.stroke();ctx.shadowBlur=0;
  var head=(pen+N-1)%N;ctx.fillStyle=fallbackColors[ch];ctx.beginPath();ctx.arc(L.x+head/(N-1)*L.rw,rows[ch*4+2]-trace[head*4+ch]*rows[ch*4+3],2,0,Math.PI*2);ctx.fill();
  if(!L.compact){ctx.font='10px monospace';ctx.textAlign='left';ctx.fillText(ch===0?'01  RHYTHM':ch===1?'02  LOW END':'03  ENVELOPE',L.x,rows[ch*4]+10);}
 }
 ctx.globalAlpha=1;ctx.fillStyle=fallbackColors[0];ctx.textAlign='left';ctx.font='14px monospace';ctx.fillText('PULSE',L.m,L.m+14);
 ctx.textAlign='right';ctx.fillStyle=fallbackColors[2];ctx.fillText('LVL '+readLevel,w-L.m,L.m+14);ctx.fillStyle=fallbackColors[0];
 ctx.font=Math.max(24,50*L.s)+'px monospace';ctx.fillText(readBpm,w-L.m,L.tall?L.top+50*L.s:L.y+65*L.s);
 ctx.font='10px monospace';ctx.fillText('KICK / MIN',w-L.m,L.tall?L.top+70*L.s:L.y+85*L.s);
 ctx.textAlign='left';
}
viz.on('frame',function(f){
 if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=1/60;else if(dt>.25)dt=.25;
 stepAudio(f,dt);if(!(f.size.width>0&&f.size.height>0))return;
 if(gl&&!failed){if(glFrame())drawGL(f,dt);if(!failed)return;}draw2d(f);
});
