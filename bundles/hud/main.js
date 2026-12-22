// Aircraft HUD - a fictional head-up display, flown by the music.
//
// Three layers, back to front:
//   1. the world    a ray-marched cloud deck under a dusk sky, at low resolution
//   2. the target   a real 3D lead aircraft the lock box tracks
//   3. the glass    every line and letter of the display, drawn as anti-aliased
//                   strokes from one shared list (buildHud), so the WebGL and
//                   the Canvas 2D renderers show exactly the same instruments
//
// Accuracy: ALT, KTS, AUX and the 32 spectrum bars use the original formulas on
// the current frame, unsmoothed. Only the moving scales behind the numbers and
// the world outside follow with a lag.
//
// Blocks marked KIT: come from docs/viz-kit/kit.js.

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

// ── State shared by both renderers ──────────────────────────────────────────

var DEG = Math.PI / 180;
var FOCAL = 1.9;                       // focal length in half tile heights
var FU = FOCAL * 50;                   // the same in layout units: the ladder matches the world
var K = 32;
var BASS_N = Math.max(1, Math.floor(K * 0.338));
var MID_END = Math.max(BASS_N + 1, Math.floor(K * 0.669));

var t = 0;                             // the display's own clock (0.04 per 1/60 s, as always)
var T = 0;                             // seconds
var bins = null;
var bass = 0, mid = 0, treble = 0;     // true values of this frame
var alt = 8000, kts = 280;             // true read-outs
var altTape = 8160, ktsTape = 288;     // where the scales are
var altTrend = 0, ktsTrend = 0;
var heading = 0, roll = 0, pitch = 0;  // degrees
var travel = 0, climb = 0;
var posX = 0, posZ = 0;                // where we are above the clouds
var eMid = envNew(0.12, 0.5), eLevel = envNew(0.12, 0.7), eTreb = envNew(0.1, 0.5), eBass = envNew(0.05, 0.3);
var balFast = 0, balSlow = 0;
var kick = beatNew(0.3), snare = beatNew(0.26), hat = beatNew(0.16, 0.07);
var lockT = 9, lockShow = 0;           // seconds since the last kick; how locked the box looks
var burn = springNew(3.2, 0.45);
var idle = idleNew();
var peaks = new Float32Array(K), peakHold = new Float32Array(K);
var bolt = { x: 0, z: 0, v: 0, n: 0, wait: 0 };
var BOLT_GAP = 0.45;                   // seconds: a fast snare roll never flashes the clouds 3 times a second
var still = false;                     // reduced motion
var QUIET = { kick: 0, snare: 0, hat: 0 };

function stepAudio(f, dt) {
  var i, v, b = 0, m = 0, h = 0;
  bins = viz.bins(K);
  for (i = 0; i < K; i++) {
    v = bins[i] || 0;
    if (i < BASS_N) b += v; else if (i < MID_END) m += v; else h += v;
    if (v >= peaks[i]) { peaks[i] = v; peakHold[i] = 0.5; }
    else if (peakHold[i] > 0) peakHold[i] -= dt;
    else peaks[i] = Math.max(v, peaks[i] - dt * 0.45);
  }
  bass = b / BASS_N; mid = m / (MID_END - BASS_N); treble = h / (K - MID_END);
  alt = 8000 + bass * 4000;
  kts = 280 + treble * 200;

  still = f.reducedMotion === true;
  T += dt; t += 2.4 * dt;
  var on = f.onset || QUIET;
  envStep(eMid, mid, dt); envStep(eTreb, treble, dt); envStep(eBass, bass, dt);
  envStep(eLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);

  var a0 = altTape, k0 = ktsTape, tk = expK(dt, 0.14);
  altTape += (alt - altTape) * tk;
  ktsTape += (kts - ktsTape) * tk;
  tk = expK(dt, 0.18);
  altTrend += ((altTape - a0) / dt - altTrend) * tk;
  ktsTrend += ((ktsTape - k0) / dt - ktsTrend) * tk;

  // Bank: bass-heavy passages lean one way, bright ones the other, measured
  // against the song's own recent balance.
  var bal = bass - treble;
  balFast += (bal - balFast) * expK(dt, 1.5);
  balSlow += (bal - balSlow) * expK(dt, 14);
  var lim = still ? 8 : 25;
  var r = (balFast - balSlow) * 150 + Math.sin(T * 0.31) * 5 + Math.sin(T * 0.13 + 1) * 3;
  r = lim * r / Math.sqrt(lim * lim + r * r) * 1.15;
  roll = r > lim ? lim : r < -lim ? -lim : r;
  pitch = Math.sin(t * 0.5) * eMid.v * 13.3 + Math.sin(T * 0.21) * 0.8;
  heading += dt * (2.2 + eLevel.v * 2 + roll * 0.16);
  heading -= Math.floor(heading / 360) * 360;

  // Flight: treble is airspeed, bass is height.
  var sp = (0.35 + eTreb.v * 2.2 + eLevel.v * 0.5) * (still ? 0.5 : 1);
  travel += sp * dt;
  posX = posX + Math.sin(heading * DEG) * sp * dt;
  posZ = posZ + Math.cos(heading * DEG) * sp * dt;
  climb += ((altTape - 8000) / 4000 - climb) * expK(dt, 0.6);

  beatStep(kick, on.kick, dt, 0.28);
  beatStep(snare, on.snare, dt, 0.22);
  beatStep(hat, on.hat, dt, 0.09);
  lockT = kick.hit ? 0 : lockT + dt;
  lockShow = lockT < 0.2 ? 1 : Math.max(0, 1 - (lockT - 0.2) / 0.12);
  if (kick.hit && !still) springKick(burn, 0.95 * kick.strength);
  springStep(burn, eBass.v * 0.9 + eLevel.v * 0.25, dt);
  bolt.v *= Math.exp(-dt / 0.16);
  if (bolt.wait > 0) bolt.wait -= dt;
  if (snare.hit && !still && bolt.wait <= 0) {
    bolt.wait = BOLT_GAP;
    bolt.n++;
    bolt.v = snare.strength;
    bolt.x = Math.sin(bolt.n * 2.399) * 6;
    bolt.z = 6 + 5 * (0.5 + 0.5 * Math.sin(bolt.n * 1.7));
  }
}

// Lead aircraft: where it sits in the window (layout units, y up), at time s.
function leadX(s) { return (Math.sin(s * 0.37) * 3.4 + Math.sin(s * 0.83 + 2) * 1.0) * SWAY; }
function leadY(s) { return Math.sin(s * 0.29 + 1) * 1.6 + Math.sin(s * 0.71) * 0.7; }

// ── The display list ────────────────────────────────────────────────────────
// Everything on the glass is a stroke or a filled box in `L`, eight floats each:
//   x0 y0 x1 y1   layout units from the tile centre, y DOWN (1 unit = 1% of height)
//   halfWidth  brightness  channel (0 accent, 1 accent2, 2 outside world)  kind
// kind: 0 stroke with round caps, 1 flat box, 2 box that brightens toward its top.

var MAXL = 9000;
var L = new Float32Array(MAXL * 8), nL = 0;
var xc = 1, xs = 0, xo = 0, yo = 0;    // current rotation and origin
var clip = false, clipA = 0, clipB = 0;
var pen = 0.15, ink = 1, chan = 0;

function put(a, b, c, d, w, i, ch, k) {
  if (nL >= MAXL || i < 0.012) return;
  var o = nL * 8;
  L[o] = a; L[o + 1] = b; L[o + 2] = c; L[o + 3] = d; L[o + 4] = w; L[o + 5] = i > 1 ? 1 : i; L[o + 6] = ch; L[o + 7] = k;
  nL++;
}
function line(a, b, c, d) {
  if (clip) {
    if (b > d) { var q = a; a = c; c = q; q = b; b = d; d = q; }
    if (d < clipA || b > clipB) return;
    if (b < clipA) { a += (c - a) * (clipA - b) / (d - b); b = clipA; }
    if (d > clipB) { c = a + (c - a) * (clipB - b) / (d - b); d = clipB; }
  }
  var x0 = a * xc - b * xs + xo, y0 = a * xs + b * xc + yo, x1 = c * xc - d * xs + xo, y1 = c * xs + d * xc + yo, i = ink;
  put(x0, y0, x1, y1, pen, i, chan, 0);
}
function smooth(a, b, x) { x = (x - a) / (b - a); x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); }
function fill(x0, y0, x1, y1, i, kind) { put(x0, y0, x1, y1, 0, i * ink, chan, kind || 1); }
function rect(x0, y0, x1, y1) { line(x0, y0, x1, y0); line(x1, y0, x1, y1); line(x1, y1, x0, y1); line(x0, y1, x0, y0); }
function arc(x, y, r, a0, a1, n) {
  var px = x + Math.cos(a0) * r, py = y + Math.sin(a0) * r;
  for (var i = 1; i <= n; i++) {
    var a = a0 + (a1 - a0) * i / n, qx = x + Math.cos(a) * r, qy = y + Math.sin(a) * r;
    line(px, py, qx, qy); px = qx; py = qy;
  }
}
function use(i, p, c) { ink = i; pen = p; chan = c || 0; }
function origin() { xc = 1; xs = 0; xo = 0; yo = 0; }

// The stroke font: polylines on a 4 x 6 grid, "xy" pairs, a space lifts the pen.
var FONT = (function () {
  var src = {
    '0': '011030414536160501', '1': '112026 1636', '2': '01103041420646', '3': '0110304142334445361605 1333',
    '4': '36300444', '5': '400002324345361605', '6': '30100105163645443303', '7': '00404116',
    '8': '13020110304142331304051636454433', '9': '43130201103041453616',
    A: '0602204246 0444', B: '060030414233444536061606 0333', C: '4130100105163645', D: '00304145360600', E: '40000646 0333',
    F: '400006 0333', G: '41301001051636454323', H: '0006 4046 0343', I: '1030 2026 1636', J: '4045361605', K: '0006 400346',
    L: '000646', M: '0600234046', N: '06004640', O: '011030414536160501', P: '06003041423303', Q: '011030414536160501 2446',
    R: '06003041423303 2346', S: '413010010213334445361605', T: '0040 2026', U: '000516364540', V: '002640', W: '0016233640',
    X: '0046 4006', Y: '002340 2326', Z: '00400646', '-': '1333', '+': '1333 2224', '.': '2626', ':': '2222 2525', '/': '4006',
    '^': '06204606', "'": '2021', '!': '2024 2626'
  }, out = [];
  for (var ch in src) {
    var seg = [], runs = src[ch].split(' ');
    for (var r = 0; r < runs.length; r++) {
      for (var i = 0; i + 3 < runs[r].length; i += 2) seg.push(+runs[r][i], +runs[r][i + 1], +runs[r][i + 2], +runs[r][i + 3]);
    }
    out[ch.charCodeAt(0)] = new Float32Array(seg);
  }
  return out;
})();
// One letter, top-left at x, y, `s` tall.
function glyph(code, x, y, s) {
  var g = FONT[code], k = s / 6;
  if (!g) return;
  for (var i = 0; i < g.length; i += 4) line(x + g[i] * k * FW, y + g[i + 1] * k, x + g[i + 2] * k * FW, y + g[i + 3] * k);
}
var FW = 0.92, ADV = 5.35 / 6, GAP = 1.67 / 6;      // advance and letter gap, per unit of size
function textW(n, s) { return n * s * ADV - s * GAP; }
// align: 0 left, 1 right, 0.5 centred on x. y is the top.
function text(str, x, y, s, align) {
  x -= textW(str.length, s) * (align || 0);
  for (var i = 0; i < str.length; i++) glyph(str.charCodeAt(i), x + i * s * ADV, y, s);
}
// A whole number without building a string; `pad` = least digits, zero filled.
function num(v, x, y, s, align, pad) {
  v = Math.max(0, Math.floor(v));
  var n = 1, p = 10;
  while (v >= p) { n++; p *= 10; }
  if (n < pad) n = pad;
  x -= textW(n, s) * (align || 0);
  for (var i = n - 1; i >= 0; i--) { glyph(48 + v % 10, x + i * s * ADV, y, s); v = Math.floor(v / 10); }
  return n;
}

// ── Layout ──────────────────────────────────────────────────────────────────
var U = 1, HW = 50, HH = 50;           // pixels per unit, half tile size in units
var CY = 0;                            // the display centre, units below the tile centre
var LA = 1, LX = 1;                            // width factor of the centre cluster
var LEAD = 15;                         // how far above the centre the lead aircraft flies
var small = false, tall = false, TS = 1;
var tapeX = 60, tapeW = 12, tapeH = 27;
var tapeS = 2.35, tapeBig = 2.75, boxOut = 2.8, notch = 2.9;  // tape lettering; how far the read-out box reaches past the tape, and its point
var CLEAR = 40;                        // half width of the centre that is free of tapes and trend arrows
var SWAY = 1, OPEN = 7;                // how far the lead aircraft wanders; how wide the lock brackets start

function layout(w, h) {
  U = Math.min(h, w * 4 / 3) / 100;
  HW = w / U / 2; HH = h / U / 2;
  small = Math.min(h, w) < 230;
  tall = HW < 62;
  TS = small ? 1.4 : Math.min(h, w) < 420 ? 1.15 : 1;
  tapeW = (tall ? 11 : 13) * TS;
  tapeS = (tall ? 2.1 : 2.35) * TS; tapeBig = (tall ? 2.3 : 2.75) * TS;
  boxOut = tall ? 2.2 : 3.1; notch = tall ? 2 : 2.9;
  tapeX = tall ? HW - 2.6 - boxOut : Math.min(86, 44 + (HW - 44) * 0.6);
  tapeH = small ? 24 : 26;
  CY = small ? -0.5 : 0;
  // Everything in the centre, brackets at their widest included, stays inside CLEAR.
  CLEAR = tapeX - tapeW - 3.4;
  SWAY = tall ? 0.45 : 1; OPEN = tall ? 2.4 : 7;
  LX = Math.min(1, (CLEAR - 3.6) / 30);
  LA = Math.min(1, (CLEAR - 1.8) / (16.6 + 4.4 * SWAY + OPEN));
}

// A scrolling scale under a fixed read-out. side: -1 left, 1 right.
// step = value per tick, every `major`th tick is numbered, gapU = units per tick.
function tape(side, value, scale, step, gapU, trend, label) {
  var out = side * tapeX, inn = side * (tapeX - tapeW), s = tapeS, big = tapeBig, top = CY - tapeH, bot = CY + tapeH;
  use(1, 0.15);
  fill(Math.min(out, inn), top, Math.max(out, inn), bot, 0.022);
  use(0.62, 0.15); line(inn, top, inn, bot);
  use(0.3, 0.12); line(out, top, inn, top); line(out, bot, inn, bot);
  var boxH = big * 1.1, k0 = Math.ceil((scale - tapeH / gapU * step) / step), k1 = Math.floor((scale + tapeH / gapU * step) / step);
  for (var k = k0; k <= k1; k++) {
    if (k < 0) continue;
    var y = CY - (k * step - scale) / step * gapU, d = Math.abs(y - CY), major = k % 2 === 0;
    var fade = 1 - smooth(tapeH * 0.72, tapeH, d);
    use((major ? 0.85 : 0.5) * fade * smooth(boxH, boxH + 0.6, d), 0.15);
    line(inn, y, inn - side * -(major ? 2.4 : 1.4), y);
    if (major) {
      ink = 0.72 * fade * smooth(boxH + s * 0.2, boxH + s * 0.9, d);
      clip = true; clipA = top; clipB = bot;
      num(k * step, side < 0 ? inn - 3.4 : inn + 3.4, y - s / 2, s, side < 0 ? 1 : 0, 1);
      clip = false;
    }
  }
  // Read-out: a box with a notch at the scale. The number is the exact value of
  // this frame and never moves; only the scale behind it scrolls.
  var bx0 = Math.min(out, inn) - (side < 0 ? boxOut : 0), bx1 = Math.max(out, inn) + (side > 0 ? boxOut : 0);
  if (side < 0) bx1 -= notch; else bx0 += notch;
  use(1, 0.15); fill(bx0, CY - boxH, bx1, CY + boxH, 0.05);
  use(1, 0.19);
  line(bx0, CY - boxH, bx1, CY - boxH); line(bx0, CY + boxH, bx1, CY + boxH);
  var near = side < 0 ? bx1 : bx0, far = side < 0 ? bx0 : bx1;
  line(far, CY - boxH, far, CY + boxH);
  line(near, CY - boxH, near, CY - 1.3); line(near, CY + boxH, near, CY + 1.3);
  line(near, CY - 1.3, inn, CY); line(near, CY + 1.3, inn, CY);
  use(1, 0.2);
  num(value, side < 0 ? bx1 - 0.85 * TS : (bx0 + bx1) / 2, CY - big / 2, big, side < 0 ? 1 : 0.5, 1);
  // Trend: which way the value is heading, and how fast.
  var tr = -trend / step * gapU * 0.35, lim = tapeH * 0.7; tr = tr > lim ? lim : tr < -lim ? -lim : tr;
  if (Math.abs(tr) > 1.2) {
    var tx = inn - side * 1.5, dir = tr > 0 ? 1 : -1;
    use(0.9, 0.2, 1); line(tx, CY, tx, CY + tr);
    line(tx, CY + tr, tx - 0.8, CY + tr - dir * 1.3); line(tx, CY + tr, tx + 0.8, CY + tr - dir * 1.3);
  }
  use(0.95, 0.17); text(label, (out + inn) / 2, top - s - 1.3, s, 0.5);
}

function compass() {
  var y = -HH + 3.2, s = 2.35 * TS, big = 2.9 * TS, half = tall ? HW - 5 : Math.min(46, tapeX - 12), ppd = 1.3 * TS, base = y + big + 4.2;
  use(0.5, 0.15); line(-half, base, half, base);
  var k0 = Math.ceil((heading - half / ppd) / 5), k1 = Math.floor((heading + half / ppd) / 5), bw = textW(3, big) / 2 + 1.2;
  for (var k = k0; k <= k1; k++) {
    var x = (k * 5 - heading) * ppd, d = Math.abs(x), fade = 1 - smooth(half * 0.72, half, d), major = k % 2 === 0;
    use((major ? 0.95 : 0.5) * fade, 0.15);
    line(x, base, x, base - (major ? 2.2 : 1.2));
    if (!major) continue;
    var deg = ((k * 5) % 360 + 360) % 360;
    ink = 0.8 * fade * smooth(bw + s * 0.7, bw + s * 1.6, d);
    var ty = base - 2.9 - s;
    if (deg % 90 === 0) { ink *= 1.25; pen = 0.22; text(deg === 0 ? 'N' : deg === 90 ? 'E' : deg === 180 ? 'S' : 'W', x, ty, s, 0.5); }
    else num(deg / 10, x, ty, s, 0.5, 2);
  }
  use(1, 0.15); fill(-bw, y - 0.9, bw, y + big + 0.9, 0.05);
  use(1, 0.18); rect(-bw, y - 0.9, bw, y + big + 0.9);
  num(heading % 360, 0, y, big, 0.5, 3);
  // Lubber line: hats make it twitch.
  var c = base + 0.7 + (still ? 0 : hat.pulse * 1.6), cw = 1.2;
  use(1, 0.2); line(0, c, -cw, c + 1.9); line(-cw, c + 1.9, cw, c + 1.9); line(cw, c + 1.9, 0, c);
}

function ladder(bright) {
  var r = roll * DEG;
  xc = Math.cos(r); xs = -Math.sin(r); xo = 0; yo = CY;
  var gap = 18 * LX, end = 27 * LX, s = 2.1 * TS, k;
  for (k = -9; k <= 9; k++) {
    var y = -Math.tan((k * 5 - pitch) * DEG) * FU;
    if (Math.abs(y) > 34) continue;
    if (k === 0) {
      // The horizon runs out to the tapes, outside the ring.
      var far = Math.max(end, tapeX - tapeW - 7);
      use(0.95 * bright, 0.19);
      line(gap * 0.62, y, end, y); line(-gap * 0.62, y, -end, y);
      for (var h = 0; h < 6; h++) {
        ink = 0.95 * bright * (1 - (h + 1) / 6.5);
        var a = end + (far - end) * h / 6, b = end + (far - end) * (h + 1) / 6;
        line(a, y, b, y); line(-a, y, -b, y);
      }
      continue;
    }
    var vis = bright * (1 - smooth(small ? 20 : k > 0 ? 19 : 23, small ? 25 : k > 0 ? 24.5 : 28.5, Math.abs(y) + end * Math.abs(xs) * 0.7));
    var ten = k % 2 === 0, len = ten ? end : gap + (end - gap) * 0.55, tick = k > 0 ? 1.5 : -1.5;
    if (tall && k > 0) vis *= 1 - 0.85 * lockShow;      // no room beside the lock box: the rungs give way to it
    for (var side = -1; side <= 1; side += 2) {
      // A banked rung swings sideways: it fades before it can reach a tape.
      var out = Math.abs(side * len * xc - y * xs), room = 1 - smooth(CLEAR - 2.5, CLEAR, out);
      use((ten ? 0.82 : 0.5) * vis * room, 0.16);
      if (k > 0) line(side * gap, y, side * len, y);
      else for (var q = 0; q < 4; q++) {
        var p0 = gap + (len - gap) * q / 4, p1 = p0 + (len - gap) * 0.15;
        line(side * p0, y, side * p1, y);
      }
      line(side * gap, y, side * gap, y + tick);
      if (ten && (side < 0 || !tall)) {
        out = Math.abs(side * (len + 1.2 + textW(2, s)) * xc - y * xs);
        ink = 0.85 * vis * (1 - smooth(CLEAR - 1.5, CLEAR, out));
        num(Math.abs(k) * 5, side * (len + 1.2), y - s / 2, s, side < 0 ? 1 : 0, 2);
      }
    }
  }
  origin();
}

var ROLL_TICKS = [10, 20, 30, 45, 60];
function rollScale() {
  var R = 34.6, a, i, k, max = tall ? 30 : 60;
  yo = CY;
  use(0.42, 0.14);
  arc(0, 0, R, (-90 - max) * DEG, (-90 + max) * DEG, 40);
  for (i = -5; i <= 5; i++) {
    k = i === 0 ? 0 : ROLL_TICKS[Math.abs(i) - 1];
    if (k > max) continue;
    a = (-90 + (i < 0 ? -k : k)) * DEG;
    var len = k % 30 === 0 ? 2.1 : 1.2, c = Math.cos(a), s = Math.sin(a);
    use(k === 0 ? 0 : 0.8, 0.16); line(c * R, s * R, c * (R + len), s * (R + len));
  }
  // The pointer hangs from the arc and swings with the bank.
  a = (-90 - roll) * DEG;
  var ca = Math.cos(a), sa = Math.sin(a), r0 = R - 0.5, r1 = R - 3;
  use(1, 0.2);
  line(ca * r0, sa * r0, ca * r1 - sa * 1.3, sa * r1 + ca * 1.3);
  line(ca * r0, sa * r0, ca * r1 + sa * 1.3, sa * r1 - ca * 1.3);
  line(ca * r1 - sa * 1.3, sa * r1 + ca * 1.3, ca * r1 + sa * 1.3, sa * r1 - ca * 1.3);
  origin();
}

function marker() {
  yo = CY;
  use(1, 0.21);
  arc(0, 0, 2.5, 0, Math.PI * 2, 28);
  line(-2.5, 0, -7.2, 0); line(2.5, 0, 7.2, 0); line(0, -2.5, 0, -4.7);
  use(1, 0.3); line(0, 0, 0, 0);
  origin();
}

// The lock: thin corners ride on the lead aircraft; a kick snaps them shut.
function lock() {
  var x = leadX(T) * LA, y = CY - LEAD - leadY(T), w = 16.6 * LA, h = 9 * LA, c = 2.6;
  xo = x; yo = y;
  var open = still ? 0 : lockT < 0.12 ? 1 - lockT / 0.12 : 0;
  open *= open;
  use(0.6 * (1 - lockShow), 0.16);
  corners(w, h, c);
  if (lockShow > 0) {
    use(lockShow, 0.26, 1);
    rect(-w, -h, w, h);
    pen = 0.3;
    corners(w + 1.5 + open * OPEN * LA, h + 1.5 + open * 5, 3.4);
    if (!small) { pen = 0.2; text('LOCK', 0, -h - 1.6 - 2.2 * TS, 2.2 * TS, 0.5); }
  }
  origin();
}
function corners(w, h, c) {
  for (var i = 0; i < 4; i++) {
    var a = i & 1 ? 1 : -1, b = i & 2 ? 1 : -1;
    line(a * w, b * h, a * (w - c), b * h); line(a * w, b * h, a * w, b * (h - c));
  }
}

function trace(wave) {
  if (!wave || wave.length < 64) return;
  var n = 72, half = 13.5 * LX, y0 = CY + 13.5, px = 0, py = 0, k = wave.length / n;
  for (var i = 0; i <= n; i++) {
    var q = i / n, v = (wave[Math.min(wave.length - 1, (i * k) | 0)] - 128) / 128;
    var x = -half + q * 2 * half, y = y0 - v * 5 * Math.sin(q * Math.PI);
    if (i) { use(0.75 * Math.sin((i - 0.5) / n * Math.PI), 0.15); line(px, py, x, y); }
    px = x; py = y;
  }
}

function spectrum() {
  var half = tall ? HW - 4.4 : Math.min(tapeX - 4, 68, HW - 27), h = small ? 12 : 9.5, bot = HH - 4, top = bot - h, bw = 2 * half / K, s = 2.3 * TS, i;
  use(1, 0.14); fill(-half, top, half, bot, 0.018);
  use(0.45, 0.14); rect(-half - 0.6, top - 0.6, half + 0.6, bot + 0.6);
  use(0.13, 0.1); line(-half, bot - h / 2, half, bot - h / 2);
  for (i = 0; i < K; i++) {
    var v = bins[i] || 0, x0 = -half + i * bw + bw * 0.13, x1 = x0 + bw * 0.74, y = bot - (v > 1 ? 1 : v) * h, p = bot - Math.min(1, peaks[i]) * h;
    use(1, 0.17); fill(x0, y, x1, bot, 0.8, 2);
    line(x0, y, x1, y);
    if (peaks[i] > v + 0.02) { use(0.9, 0.16, 1); line(x0, p, x1, p); }
  }
  use(0.95, 0.17); text('SPEC.LOCK', -half - 0.6, top - s - 1.7, s, 0);
  if (!small && !tall) {
    use(0.55, 0.14);
    for (i = 0; i <= 4; i++) { line(half + 0.6, bot - i * h / 4, half + (i % 2 ? 1.7 : 2.4), bot - i * h / 4); }
  }
}

// Level and burner: slim columns outside the tapes.
function column(side, v, label, tickV) {
  var x = side * (tapeX + 6), h = tapeH * 0.82, bot = CY + h, w = 0.9, y;
  use(0.4, 0.14); rect(x - w, CY - h, x + w, bot);
  for (var i = 1; i < 10; i++) { y = bot - i * h / 5; use(i === 5 ? 0.6 : 0.3, 0.13); line(x + side * w, y, x + side * (w + (i === 5 ? 1.4 : 0.8)), y); }
  y = bot - (v > 1 ? 1 : v < 0 ? 0 : v) * 2 * h;
  use(1, 0.2); fill(x - w + 0.35, y, x + w - 0.35, bot, 0.85, 2); line(x - w, y, x + w, y);
  if (tickV > 0.03) { use(tickV * 1.6, 0.24, 1); line(x - w - 1.4, y, x + w + 1.4, y); }
  use(0.8, 0.16); text(label, x, CY - h - 2.2 * TS - 1.3, 2.1 * TS, 0.5);
}

// Song title as a waypoint name. Rebuilt only when the song changes.
var wpFor = null, wpName = '';
function waypoint(track) {
  var title = track && track.title ? String(track.title) : '';
  if (title === wpFor) return;
  wpFor = title;
  var s = title.normalize ? title.normalize('NFD') : title, out = '';
  s = s.toUpperCase();
  for (var i = 0; i < s.length && out.length < 20; i++) {
    var c = s.charCodeAt(i);
    if (FONT[c]) out += s[i]; else if ((c === 32 || (c < 128 && c > 32)) && out && out[out.length - 1] !== ' ') out += ' ';
  }
  wpName = out.trim();
}

function blocks(f) {
  var s = (tall ? 2.15 : 2.4) * TS, l = -HW + 5, r = HW - 5, top = -HH + 4, bot = HH - 4 - s, lh = s * 1.75, i;
  if (tall) { top = -HH + 14.5 + (TS - 1) * 6; bot = HH - 4 - (small ? 12 : 9.5) - 2.3 * TS - 1.7; l = -HW + 4; r = HW - 4; }
  use(0.95, 0.17);
  if (tall && small) { num(Math.round(bass * 100), r, bot, s, 1, 3); return; }
  text('^', l, top, s, 0); text('HUB.001', l + s * 1.35, top, s, 0);
  num(Math.round(bass * 100), r, top, s, 1, 3); text('AUX', r - textW(4, s) - s * GAP, top, s, 1);
  // T+ss.ss
  var c = Math.floor(t * 100 + 0.5), n = num(c % 100, r, bot, s, 1, 2), x = r - n * s * ADV;
  glyph(46, x - s * 0.72, bot, s);
  x -= s * ADV * 0.72; n = num(Math.floor(c / 100), x - s * 0.12, bot, s, 1, 2);
  text('T+', x - s * 0.12 - n * s * ADV, bot, s, 1);
  if (tall || small) return;
  // Mode lamps: each hat walks the light on; the snare lights the last one.
  var names = MODES;
  for (i = 0; i < 3; i++) {
    var on = hat.count % 3 === i ? 0.6 + hat.pulse * 1.4 : 0.42;
    use(on, 0.16); text(names[i], r, top + lh * (i + 1.35), s * 0.92, 1);
    if (hat.count % 3 === i) { ink = 0.9; line(r - textW(3, s * 0.92) - 1.8, top + lh * (i + 1.35) + s * 0.46, r - textW(3, s * 0.92) - 1.8, top + lh * (i + 1.35) + s * 0.46); }
  }
  var pb = f.playback, dur = pb ? +pb.duration : 0;
  if (wpName && HW > 80) {
    var room = Math.floor((HW - 5 - Math.min(tapeX - 4, 68) - 4) / (s * ADV));
    // Too long for the wing: two lines, broken at a word.
    var cut = wpName.length;
    if (cut > room) { cut = wpName.lastIndexOf(' ', room); if (cut < 1) cut = room; }
    if (room > 5) {
      var two = cut < wpName.length;
      use(0.5, 0.16); text('WPT', l, bot - lh * (two ? 3 : 2), s * 0.9, 0);
      use(0.9, 0.17);
      seg(wpName, 0, cut, l, bot - lh * (two ? 2 : 1), s);
      if (two) seg(wpName, wpName.charCodeAt(cut) === 32 ? cut + 1 : cut, Math.min(wpName.length, cut + 1 + room), l, bot - lh, s);
      if (dur > 0) {
        var left = Math.max(0, Math.floor(dur - pb.position)), mm = Math.floor(left / 60);
        use(0.7, 0.16); text('ETE', l, bot, s, 0);
        num(mm, l + s * 4 * ADV, bot, s, 0, 2); glyph(58, l + s * 6 * ADV, bot, s); num(left % 60, l + s * 7 * ADV, bot, s, 0, 2);
      }
    }
  }
}
var MODES = ['NAV', 'VIS', 'ARM'];
function seg(str, a, b, x, y, s) { for (var i = a; i < b; i++) glyph(str.charCodeAt(i), x + (i - a) * s * ADV, y, s); }

// Wide strips have room in the wings: a scope that sweeps the spectrum, and
// three dials for bass, mids and treble.
var DIAL = ['LO', 'MD', 'HI'];
function wings() {
  var x = -(tapeX + 9 + HW - 5) / 2, y = CY - 5, R = 14, i, a, c, s;
  if (HW - tapeX < 44) return;
  xo = x; yo = y;
  use(0.5, 0.14); arc(0, 0, R, 0, Math.PI * 2, 56);
  use(0.2, 0.12); arc(0, 0, R * 0.62, 0, Math.PI * 2, 40);
  use(0.35, 0.13);
  for (i = 0; i < 12; i++) { a = i * 30 * DEG; c = Math.cos(a); s = Math.sin(a); line(c * R, s * R, c * (R + (i % 3 ? 0.9 : 1.7)), s * (R + (i % 3 ? 0.9 : 1.7))); }
  var sweep = (T * 0.22) % 1;
  for (i = 0; i < K; i++) {
    var q = (i + 0.5) / K, back = sweep - q; back -= Math.floor(back);
    a = (q * 360 - 90) * DEG; c = Math.cos(a); s = Math.sin(a);
    var v = Math.min(1, bins[i] || 0), r1 = R * 0.24 + v * R * 0.7;
    use(0.35 + 0.65 * Math.exp(-back * 3.2), 0.24); line(c * R * 0.24, s * R * 0.24, c * r1, s * r1);
  }
  a = (sweep * 360 - 90) * DEG; use(0.8, 0.15); line(Math.cos(a) * R * 0.24, Math.sin(a) * R * 0.24, Math.cos(a) * R, Math.sin(a) * R);
  xo = -x;
  for (i = 0; i < 3; i++) {
    var e = i === 0 ? bass : i === 1 ? mid : treble, r = 14 - i * 4, a0 = 140 * DEG, span = 260 * DEG, a1 = a0 + span * Math.min(1, e);
    use(0.22, 0.13); arc(0, 0, r, a0, a0 + span, 44);
    use(1, 0.42); arc(0, 0, r, a0, a1, 4 + Math.ceil(40 * Math.min(1, e)));
    c = Math.cos(a1); s = Math.sin(a1); use(1, 0.2, 1); line(c * (r - 1.2), s * (r - 1.2), c * (r + 1.2), s * (r + 1.2));
    use(0.7, 0.15); text(DIAL[i], 0, r - 0.9, 1.9, 0.5);
  }
  origin();
}

function buildHud(f) {
  nL = 0; origin(); clip = false;
  waypoint(f.track);
  ladder(0.86 + (still ? 0 : snare.pulse * 0.5));
  if (!small) rollScale();
  lock();
  marker();
  if (!small) trace(f.waveform);
  tape(-1, alt, altTape, 100, 5.2, altTrend, 'ALT');
  tape(1, kts, ktsTape, 10, 5.2, ktsTrend, 'KTS');
  compass();
  spectrum();
  if (!tall && !small) { column(-1, eLevel.v, 'G', snare.pulse); column(1, burn.x, 'AB', kick.pulse); wings(); }
  blocks(f);
}

// ── The lead aircraft ───────────────────────────────────────────────────────
// x right, y up, z forward; about 10 long. An invented twin-engine airframe.
// grid(): a lofted skin over an nu x nv net of points, closed around v.
var mesh = { p: [], n: [], m: [], i: [] };
function grid(nu, nv, mat, fn) {
  var base = mesh.p.length / 3, u, v, P = [];
  for (u = 0; u < nu; u++) for (v = 0; v < nv; v++) P.push(fn(u, v / nv * Math.PI * 2, v));
  function at(a, b) { return P[(a < 0 ? 0 : a >= nu ? nu - 1 : a) * nv + (b + nv) % nv]; }
  for (u = 0; u < nu; u++) for (v = 0; v < nv; v++) {
    var a = at(u - 1, v), b = at(u + 1, v), c = at(u, v - 1), d = at(u, v + 1), p = at(u, v);
    var ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2], bx = d[0] - c[0], by = d[1] - c[1], bz = d[2] - c[2];
    var nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    mesh.p.push(p[0], p[1], p[2]); mesh.n.push(nx / l, ny / l, nz / l); mesh.m.push(mat);
    if (u < nu - 1) {
      var q = base + u * nv + v, r = base + u * nv + (v + 1) % nv;
      mesh.i.push(q, r, q + nv, r, r + nv, q + nv);
    }
  }
}
function sgnPow(c, e) { return (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), e); }
// Stations: z, centre x, centre y, half width, half height, squareness.
function body(st, mat, nv) {
  grid(st.length, nv, mat, function (u, a) {
    var s = st[u], e = 2 / s[5];
    return [s[1] + sgnPow(Math.cos(a), e) * s[3], s[2] + sgnPow(Math.sin(a), e) * s[4], s[0]];
  });
}
// Lifting surface: stations of root..tip [x, y, leading z, trailing z, thickness].
var FOIL = [[0, 0], [0.12, 0.7], [0.4, 1], [0.75, 0.55], [1, 0.04], [0.75, -0.4], [0.4, -0.7], [0.12, -0.5]];
function foil(st, mat, upx, upy) {
  grid(st.length, 8, mat, function (u, a, v) {
    var s = st[u], q = FOIL[v], th = q[1] * s[4];
    return [s[0] + upx * th, s[1] + upy * th, s[2] + (s[3] - s[2]) * q[0]];
  });
}
function buildLead() {
  mesh = { p: [], n: [], m: [], i: [] };
  body([[5.6, 0, 0.02, 0.01, 0.01, 2], [5.2, 0, 0.02, 0.13, 0.11, 2], [4.4, 0, 0.04, 0.33, 0.27, 2], [3.4, 0, 0.06, 0.52, 0.42, 2.1],
    [2.4, 0, 0.06, 0.7, 0.52, 2.4], [1.4, 0, 0.02, 0.98, 0.58, 3], [0.2, 0, 0, 1.24, 0.58, 3.2], [-1.4, 0, 0, 1.34, 0.56, 3],
    [-3, 0, 0, 1.28, 0.52, 2.7], [-4.2, 0, 0, 1.16, 0.46, 2.4], [-4.7, 0, 0, 0.9, 0.3, 2.2]], 0, 32);
  body([[4, 0, 0.3, 0.02, 0.02, 2], [3.6, 0, 0.38, 0.22, 0.2, 2], [2.9, 0, 0.48, 0.33, 0.36, 2], [2, 0, 0.5, 0.34, 0.38, 2],
    [0.8, 0, 0.48, 0.24, 0.22, 2], [-1.6, 0, 0.45, 0.12, 0.13, 2], [-3.2, 0, 0.4, 0.02, 0.02, 2]], 1, 20);
  for (var s = -1; s <= 1; s += 2) {
    foil([[s * 0.9, 0.05, 3, -4.1, 0.2], [s * 1.35, 0.05, 1.5, -4.2, 0.18], [s * 2.3, 0.02, -0.6, -4.3, 0.13], [s * 3.6, -0.02, -2.3, -4.2, 0.075], [s * 4.7, -0.05, -3.4, -4.25, 0.03], [s * 4.72, -0.05, -3.8, -4.2, 0.004]], 0, 0, 1);
    foil([[s * 0.75, 0.22, 3.1, 1.7, 0.08], [s * 1.5, 0.3, 2.3, 1.5, 0.05], [s * 2.15, 0.36, 1.6, 1.25, 0.012]], 0, 0, 1);
    foil([[s * 0.98, 0.35, -1.7, -4.4, 0.13], [s * 1.35, 1.25, -2.7, -4.7, 0.09], [s * 1.75, 2.2, -3.75, -4.95, 0.03], [s * 1.76, 2.23, -4.1, -4.9, 0.004]], 0, s * 0.92, -0.38);
    body([[-4.2, s * 0.6, 0, 0.56, 0.5, 2], [-4.8, s * 0.6, 0, 0.52, 0.5, 2], [-5.5, s * 0.6, 0, 0.41, 0.41, 2], [-5.52, s * 0.6, 0, 0.37, 0.37, 2], [-5.0, s * 0.6, 0, 0.36, 0.36, 2]], 2, 24);
    body([[-5.12, s * 0.6, 0, 0.38, 0.38, 2], [-5.1, s * 0.6, 0, 0.001, 0.001, 2]], 3, 24);
    body([[-3.9, s * 4.72, -0.05, 0.001, 0.001, 2], [-4.05, s * 4.72, -0.05, 0.07, 0.07, 2], [-4.2, s * 4.72, -0.05, 0.001, 0.001, 2]], s < 0 ? 4 : 5, 8);
  }
  return mesh;
}

// ── WebGL: shaders ──────────────────────────────────────────────────────────

// The world: a cloud deck marched through a small repeating 3D noise texture.
var FS_WORLD = [
  '#version 300 es',
  'precision highp float;',
  'precision highp sampler3D;',
  'uniform sampler3D uNoise;',
  'uniform vec4 uView;',       // half width, half height, focal (layout units), centre y
  'uniform vec4 uAtt;',        // cos roll, sin roll, cos pitch, sin pitch
  'uniform vec4 uCam;',        // x, height, z, steps
  'uniform vec2 uYaw;',        // cos, sin of heading
  'uniform vec3 uSun;',
  'uniform vec4 uBolt;',       // x, z, strength
  'uniform vec3 uZen, uHor, uGlow, uShade, uLit, uBoltCol;',
  'uniform float uTime;',
  'uniform sampler2D uPast;',
  'uniform vec4 uAtt0;',
  'uniform vec4 uMix;',        // turn since last frame (cos, sin), share of the new frame, jitter phase
  'in vec2 vUv;',
  'out vec4 o;',
  'vec3 sky(vec3 d){',
  '  float e = d.y, s = max(dot(d, uSun), 0.0);',
  '  vec3 c = mix(uHor, uZen, 1.0 - exp(-max(e, 0.0) * 4.2));',
  '  c += uGlow * (exp(-abs(e) * 13.0) * (0.25 + 0.75 * pow(s, 3.0)) * 0.5 + pow(s, 36.0) * 0.2 + pow(s, 500.0) * 0.7 + smoothstep(0.99955, 0.9997, s) * 2.6);',
  '  return c;',
  '}',
  'float dens(vec3 p, float lod){',
  '  float h = (p.y + 1.5) / 1.9;',
  '  vec2 a = textureLod(uNoise, p * vec3(0.12, 0.2, 0.12), lod).rg;',
  '  vec2 b = textureLod(uNoise, p * 0.42 + vec3(0.0, uTime * 0.004, 0.0), lod).rg;',
  '  float cov = a.r * 1.05 + b.g * 0.46;',
  '  float top = smoothstep(1.02, 0.4, h + (0.55 - a.r) * 1.15);',
  '  float v = (cov * top - 0.44) * 4.2 - max(h - 0.25, 0.0) * 0.5;',
  '  if (v > 0.0 && lod < 2.2) v -= (1.0 - lod / 2.2) * 1.5 * (0.72 - textureLod(uNoise, p * 1.37 + 0.3, lod).g);',
  '  return clamp(v, 0.0, 1.0);',
  '}',
  'void main(){',
  '  vec2 q = (vUv * 2.0 - 1.0) * uView.xy; q.y += uView.w;',
  '  q = vec2(q.x * uAtt.x + q.y * uAtt.y, -q.x * uAtt.y + q.y * uAtt.x);',
  '  vec3 d = normalize(vec3(q, uView.z));',
  '  d = vec3(d.x, d.y * uAtt.z + d.z * uAtt.w, d.z * uAtt.z - d.y * uAtt.w);',
  '  vec3 bg = sky(d), w = vec3(d.x * uYaw.x + d.z * uYaw.y, d.y, d.z * uYaw.x - d.x * uYaw.y);',
  '  vec3 ws = vec3(uSun.x * uYaw.x + uSun.z * uYaw.y, uSun.y, uSun.z * uYaw.x - uSun.x * uYaw.y);',
  // Thin high cloud, only ever seen near the glow.
  '  if (d.y > 0.01) {',
  '    vec2 c = w.xz / (d.y + 0.12) * 0.13 + uCam.xz * 0.012;',
  '    float n = textureLod(uNoise, vec3(c.x, 0.37, c.y * 0.45), 0.0).r + 0.5 * textureLod(uNoise, vec3(c.x * 2.7, 0.71, c.y * 1.3), 0.0).r;',
  '    bg += (uGlow * 0.22 * pow(max(dot(d, uSun), 0.0), 2.0) + uHor * 0.35) * smoothstep(0.72, 1.12, n) * exp(-d.y * 3.0);',
  '  }',
  '  vec3 col = vec3(0.0); float tr = 1.0;',
  '  float t0 = 0.0, t1 = 60.0;',
  '  if (d.y < -0.001) { t0 = max(0.0, (0.4 - uCam.y) / d.y); t1 = min(60.0, (-1.5 - uCam.y) / d.y); }',
  '  else t0 = 1e3;',
  '  if (t0 < 60.0) {',
  '    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uMix.w);',
  '    float n = uCam.w, seg = t1 - t0;',
  '    float hg = 0.35 + 0.65 * pow(max(dot(d, uSun), 0.0), 4.0);',
  '    float ds = max(seg / n, 0.035 + t0 * 0.02), t = t0 + ds * jit;',
  '    for (float i = 0.0; i < 48.0; i++) {',
  '      if (i >= n || t > t1 || tr < 0.03) break;',
  '      vec3 p = vec3(uCam.x, uCam.y, uCam.z) + w * t;',
  '      float lod = clamp(log2(t * 0.16), 0.0, 3.0), v = dens(p, lod);',
  '      if (v > 0.01) {',
  '        float a = 1.0 - exp(-v * ds * 5.0);',
  '        float up = dens(p + ws * 0.14 + vec3(0.0, 0.13, 0.0), lod) * 0.6 + dens(p + ws * 0.45 + vec3(0.0, 0.32, 0.0), lod + 1.0) * 0.8;',
  '        float hh = clamp((p.y + 1.3) / 1.5, 0.0, 1.0);',
  '        vec3 c = uShade * (0.15 + 1.2 * hh * hh) + uLit * exp(-up * 3.4) * hg * (0.12 + 1.1 * hh);',
  '        vec3 bp = vec3(d.x * t - uBolt.x, p.y + 0.7, d.z * t - uBolt.y);',
  '        c += uBoltCol * uBolt.z / (0.35 + dot(bp, bp) * 0.55) * (1.0 - v * 0.55);',
  '        float haze = 1.0 - exp(-t * t * 0.0035);',
  '        c = mix(c, uHor * 0.8 + uGlow * 0.32 * hg, haze);',
  '        col += tr * a * c; tr *= 1.0 - a;',
  '      }',
  '      t += ds; ds = max(ds, t * 0.045);',
  '    }',
  // Below the last layer: dark, hazing out to the horizon.
  '    vec3 deep = mix(uShade * 0.3, uHor * 0.8 + uGlow * 0.32 * hg, exp(d.y * 16.0));',
  '    col += tr * deep; tr = 0.0;',
  '  }',
  '  col += bg * tr;',
  // Blend with the last frame, seen from where the camera points now.
  '  vec3 e = vec3(d.x * uMix.x - d.z * uMix.y, d.y, d.z * uMix.x + d.x * uMix.y);',
  '  e = vec3(e.x, e.y * uAtt0.z - e.z * uAtt0.w, e.z * uAtt0.z + e.y * uAtt0.w);',
  '  vec2 b = e.xy / max(e.z, 0.05) * uView.z; b = vec2(b.x * uAtt0.x - b.y * uAtt0.y, b.x * uAtt0.y + b.y * uAtt0.x);',
  '  b = vec2(b.x, b.y - uView.w) / uView.xy * 0.5 + 0.5;',
  '  float k = (abs(b.x - 0.5) < 0.5 && abs(b.y - 0.5) < 0.5) ? uMix.z : 1.0;',
  '  o = vec4(mix(texture(uPast, b).rgb, col, k), 1.0);',
  '}'
].join('\n');

// World to full size, plus the stars, which must stay sharp.
var FS_BACK = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uWorld;',
  'uniform vec4 uView, uAtt;',
  'uniform vec2 uTexel;',
  'uniform vec3 uStar;',
  'uniform float uTime;',
  'in vec2 vUv;',
  'out vec4 o;',
  'vec3 h3(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yxx) * q.zyx); }',
  'void main(){',
  '  vec2 e = uTexel * 0.75;',
  '  vec3 c = (texture(uWorld, vUv + vec2(e.x, e.y * 0.4)).rgb + texture(uWorld, vUv + vec2(-e.x * 0.4, e.y)).rgb + texture(uWorld, vUv - vec2(e.x, e.y * 0.4)).rgb + texture(uWorld, vUv + vec2(e.x * 0.4, -e.y)).rgb) * 0.25;',
  '  vec2 q = (vUv * 2.0 - 1.0) * uView.xy; q.y += uView.w;',
  '  float px = 2.0 * uView.y * abs(dFdy(vUv.y));',
  '  q = vec2(q.x * uAtt.x + q.y * uAtt.y, -q.x * uAtt.y + q.y * uAtt.x);',
  '  float el = q.y / uView.z + uAtt.w;',
  '  if (el > 0.03) {',
  '    vec2 g = (q + vec2(0.0, uAtt.w * uView.z)) / 4.5, id = floor(g); vec3 r = h3(id + 91.0);',
  '    float dd = length((g - id - 0.15 - 0.7 * r.xy) * 4.5) / max(px, 0.1);',
  '    float tw = 0.75 + 0.25 * sin(uTime * (0.6 + r.x * 1.7) + r.y * 40.0);',
  '    c += uStar * exp(-dd * dd * 0.9) * pow(r.z, 5.0) * min(1.0, 0.22 / px) * tw * smoothstep(0.03, 0.3, el);',
  '  }',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var VS_LEAD = [
  '#version 300 es',
  'layout(location=0) in vec3 aPos;',
  'layout(location=1) in vec3 aNrm;',
  'layout(location=3) in float aMat;',
  'uniform mat3 uRot;',
  'uniform vec3 uAt;',
  'uniform vec4 uView;',
  'uniform vec4 uBurn;',       // length, brightness, flicker phase
  'out vec3 vN, vP, vO; flat out float vM;',
  'void main(){',
  '  vec3 p = aPos;',
  '  if (aMat > 5.5) p.z = -5.05 + aPos.z * uBurn.x;',
  '  vO = aMat > 5.5 ? aPos : p; vM = aMat; vN = uRot * aNrm; vP = uRot * p + uAt;',
  '  gl_Position = vec4(vP.x * uView.z / uView.x, (vP.y * uView.z - uView.w * vP.z) / uView.y, vP.z * 1.02 - 2.0, vP.z);',
  '}'
].join('\n');
var FS_LEAD = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec3 uSunC, uZen, uHor, uGlow, uHot, uInk, uInk2;',
  'uniform vec4 uBurn;',
  'uniform vec3 uUp;',         // the world's up, seen from the camera
  'uniform float uTime;',
  'in vec3 vN, vP, vO; flat in float vM;',
  'out vec4 o;',
  'float seam(float x, float w){ float d = abs(fract(x) - 0.5); return 1.0 - smoothstep(w, w + max(fwidth(x), 0.004) * 1.2, 0.5 - d); }',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(-vP);',
  '  if (vM > 5.5) {',
  '    float z = clamp(-vO.z, 0.0, 1.0), f = abs(dot(N, V));',
  '    float dia = 0.55 + 0.45 * cos(z * uBurn.x * 6.0 - 0.6);',
  '    float core = pow(f, 1.6) * pow(1.0 - z, 1.7);',
  '    vec3 c = mix(uGlow, uHot * 1.4, clamp(core * (0.5 + dia * 0.7), 0.0, 1.0));',
  '    o = vec4(c * core * (0.45 + 0.75 * dia * exp(-z * 2.2)) * uBurn.y * 3.4, 1.0); return;',
  '  }',
  '  if (dot(N, V) < 0.0) N = -N;',
  '  if (vM > 3.5) {',         // wing-tip lamps
  '    float b = pow(0.5 + 0.5 * sin(uTime * 4.2 + vM * 3.14), 8.0);',
  '    o = vec4((vM < 4.5 ? uInk : uInk2) * (0.6 + 3.0 * b), 1.0); return;',
  '  }',
  '  if (vM > 2.5) { o = vec4(mix(uGlow, uHot, 0.6) * (0.35 + uBurn.y * 2.4), 1.0); return; }',
  '  float up = dot(N, uUp);',
  '  vec3 R = reflect(-V, N);',
  '  float fr = pow(1.0 - max(dot(N, V), 0.0), 5.0), rough = vM > 0.5 && vM < 1.5 ? 0.0 : 1.0;',
  '  float el = dot(R, uUp), s = max(dot(R, uSunC), 0.0);',
  '  vec3 env = mix(uHor, uZen, 1.0 - exp(-max(el, 0.0) * 3.0)) * (el < 0.0 ? 0.35 + 0.65 * exp(el * 5.0) : 1.0);',
  '  env += uGlow * (exp(-abs(el) * mix(9.0, 4.5, rough)) * 0.5 * (0.3 + 0.7 * s) + pow(s, mix(90.0, 10.0, rough)) * mix(2.2, 0.8, rough));',
  // Panel lines and a two-tone paint break, in the aircraft's own coordinates.
  '  float ax = abs(vO.x), lines = 0.0, tone = 1.0;',
  '  if (vM < 0.5) {',
  '    lines = max(seam(vO.z * 0.62 + 0.2, 0.012), seam((vO.z + ax * 0.62) * 0.36, 0.01) * step(1.25, ax));',
  '    lines = max(lines, seam(ax * 0.72 + 0.1, 0.011) * step(vO.z, 1.2));',
  '    tone = mix(0.42, 1.0, smoothstep(-0.02, 0.02, sin(vO.z * 1.3 + ax * 1.9) * 0.5 + 0.12));',
  '    float edge = smoothstep(-3.72, -3.76, vO.z) * step(1.5, ax);',   // control surfaces
  '    lines = max(lines, seam((vO.z + 3.74) * 0.5 + 0.5, 0.02) * 0.0 + edge * 0.25);',
  '  }',
  '  vec3 alb = (vM > 1.5 ? vec3(0.05) : mix(vec3(0.24), uHor * 2.0 + 0.1, 0.4)) * tone;',
  '  if (rough < 0.5) alb = vec3(0.01);',
  '  vec3 c = alb * (mix(uHor * 0.5, uZen * 2.0 + uHor * 1.1, up * 0.5 + 0.5) + uGlow * max(dot(N, uSunC), 0.0) * 1.7 + (uHor * 0.6 + uGlow * 0.12) * max(dot(N, normalize(uUp * 0.8 + vec3(-0.45, 0.2, -0.75))), 0.0) * 5.5);',
  '  c += env * mix(rough > 0.5 ? 0.3 : 0.5, 1.4, fr);',
  '  c += (uGlow * 1.5 + uHor * 3.0) * pow(1.0 - abs(dot(N, V)), 2.5) * (0.35 + 0.65 * smoothstep(-0.3, 0.7, up)) * (0.4 + 0.6 * rough);',
  '  c += (uGlow * 0.55 + uHor * 3.5) * smoothstep(0.1, 0.95, up) * alb * 0.6;',
    // The glass tints one flank in the display's own colour.
  '  c += uInk * alb * pow(max(dot(N, normalize(vec3(-0.8, 0.35, -0.45))), 0.0), 1.5) * 0.75;',
  '  if (rough < 0.5) c += (uHot * 0.9 + uGlow) * pow(max(dot(R, normalize(uUp + vec3(-0.35, 0.0, -0.9))), 0.0), 40.0);',
  '  c *= (1.0 - 0.5 * lines) * (0.55 + 0.45 * smoothstep(-0.2, 0.9, up));',
  // Burner light on the tail.
  '  float tail = smoothstep(-2.6, -5.4, vO.z);',
  '  c += uGlow * uBurn.y * tail * (vM > 1.5 ? 0.35 : 0.16) * (0.4 + 0.6 * max(-N.z, 0.0));',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Strokes: every one is a small quad with an exact distance in the shader.
var VS_LINE = [
  '#version 300 es',
  'layout(location=4) in vec4 aSeg;',
  'layout(location=5) in vec4 aPar;',
  'uniform vec4 uPix;',        // width, height, pixels per unit
  'out vec2 vQ; flat out vec3 vS; flat out float vK;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));',
  '  vec2 a = aSeg.xy * uPix.z, b = aSeg.zw * uPix.z, p;',
  '  if (aPar.w > 0.5) {',
  '    p = mix(a - 1.0, b + 1.0, c); vQ = p - (a + b) * 0.5; vS = vec3(abs(b - a) * 0.5, aPar.w); vK = aPar.y;',
  '  } else {',
  '    vec2 d = b - a; float l = length(d); d = l > 1e-4 ? d / l : vec2(1.0, 0.0); vec2 n = vec2(-d.y, d.x);',
  '    float w = aPar.x * uPix.z, wm = max(w, 0.62);',
  '    vec2 q = vec2(mix(-wm - 1.0, l + wm + 1.0, c.x), mix(-wm - 1.0, wm + 1.0, c.y));',
  '    p = a + d * q.x + n * q.y; vQ = q; vS = vec3(l, wm, 0.0); vK = aPar.y * mix(1.0, max(w / wm, 0.6), 0.8);',
  '  }',
  '  vK += floor(aPar.z + 0.5) * 2.0;',
  '  gl_Position = vec4(p.x / uPix.x * 2.0, -p.y / uPix.y * 2.0, 0.0, 1.0);',
  '}'
].join('\n');
var FS_LINE = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ; flat in vec3 vS; flat in float vK;',
  'out vec4 o;',
  'void main(){',
  '  float ch = floor(vK * 0.5), b = vK - ch * 2.0, a;',
  '  if (vS.z > 0.5) {',
  '    vec2 e = clamp(vS.xy - abs(vQ) + 0.5, 0.0, 1.0); a = e.x * e.y;',
  '    if (vS.z > 1.5) a *= mix(0.92, 0.3, clamp((vQ.y + vS.y) / 60.0, 0.0, 1.0)) * (0.86 + 0.14 * step(1.5, mod(vS.y - vQ.y, 4.0)));',
  '  } else {',
  '    vec2 d = vec2(vQ.x - clamp(vQ.x, 0.0, vS.x), vQ.y);',
  '    a = clamp(vS.y - length(d) + 0.5, 0.0, 1.0);',
  '  }',
  '  a *= b;',
  '  o = vec4(ch < 0.5 ? a : 0.0, ch > 0.5 && ch < 1.5 ? a : 0.0, ch > 1.5 ? a : 0.0, 1.0);',
  '}'
].join('\n');

// The glass: symbology, its faint double image, reflections, the rounded plate.
var FS_GLASS = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uSym;',
  'uniform vec4 uView;',
  'uniform vec4 uPix;',        // width, height, pixels per unit, brightness
  'uniform vec3 uInk, uInk2, uAir, uTint;',
  'uniform vec4 uTape;',       // inner edge, outer edge, half height, how much the world dims there
  'in vec2 vUv;',
  'out vec4 o;',
  'void main(){',
  '  vec3 s = texture(uSym, vUv).rgb, g = texture(uSym, vUv + vec2(-0.3, 0.5) * uPix.z / uPix.xy).rgb;',
  '  float scan = 0.95 + 0.05 * cos(gl_FragCoord.y * 2.0944);',
  '  vec2 p = (vUv * 2.0 - 1.0) * uView.xy, b = uView.xy - 1.1;',
  // The world is held back behind the tapes, so no sun or cloud washes them out.
  '  vec2 tp = vec2(abs(p.x), abs(p.y + uView.w));',
  '  float held = smoothstep(uTape.x - 3.0, uTape.x + 0.5, tp.x) * (1.0 - smoothstep(uTape.y, uTape.y + 3.0, tp.x)) * (1.0 - smoothstep(uTape.z, uTape.z + 5.0, tp.y)) * uTape.w;',
  '  vec3 c = (uInk * (s.r * scan + g.r * 0.04) + uInk2 * (s.g * scan + g.g * 0.04)) * uPix.w + uAir * s.b * (1.0 - held);',
  '  vec2 q = abs(p) - b + 5.0; float r = 5.0, d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;',
  '  float aa = 1.2 / uPix.z;',
  '  float inside = 1.0 - smoothstep(-aa, aa, d);',
  '  float up = p.y / uView.y;',
  // Bevel: a bright hairline, strongest at the top, and a soft inner sheen.
  '  float hair = 1.0 - smoothstep(0.0, aa * 1.4, abs(d + 0.35));',
  '  c += uTint * (hair * (0.18 + 0.5 * smoothstep(-0.2, 1.0, up)) + exp(d * 0.55) * inside * 0.05 * (0.6 + 0.4 * up));',
  '  float dia = p.x + p.y * 0.55;',
  '  float bands = smoothstep(-uView.x * 0.62, -uView.x * 0.62 + 9.0, dia) * smoothstep(-uView.x * 0.62 + 27.0, -uView.x * 0.62 + 26.0, dia) + 0.6 * smoothstep(uView.x * 0.5, uView.x * 0.5 + 5.0, dia) * smoothstep(uView.x * 0.5 + 9.0, uView.x * 0.5 + 8.4, dia);',
  '  c += uTint * inside * (bands * 0.012 + 0.03 * smoothstep(0.35, 1.0, up));',
  '  float dark = mix(0.93, 0.0, inside);',
  '  dark = max(dark, inside * 0.42 * smoothstep(-14.0, 0.0, d));',
  '  dark = 1.0 - (1.0 - dark) * (1.0 - held);',
  '  o = vec4(c * (0.12 + 0.88 * inside), dark);',
  '}'
].join('\n');

// ── WebGL: set-up ───────────────────────────────────────────────────────────

function noiseVolume() {
  // 48^3, tiles in every direction. R: billowing value noise. G: rounded cells.
  var N = 48, data = new Uint8Array(N * N * N * 2), seed = 7, i, x, y, z;
  function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  function lattice(n, k) { var a = new Float32Array(n * n * n * k); for (var j = 0; j < a.length; j++) a[j] = rnd(); return a; }
  var A = [lattice(4, 1), lattice(8, 1), lattice(16, 1)], P = [4, 8, 16], W = [0.56, 0.29, 0.15], C = lattice(8, 3), M = 8;
  var i0 = [], i1 = [], fr = [];
  for (i = 0; i < 3; i++) {
    i0[i] = new Int32Array(N); i1[i] = new Int32Array(N); fr[i] = new Float32Array(N);
    for (x = 0; x < N; x++) { var q = x / N * P[i], b = Math.floor(q), e = q - b; i0[i][x] = b; i1[i][x] = (b + 1) % P[i]; fr[i][x] = e * e * (3 - 2 * e); }
  }
  function mixv(a, b, k) { return a + (b - a) * k; }
  var at = 0;
  for (z = 0; z < N; z++) for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
    var s = 0;
    for (i = 0; i < 3; i++) {
      var l = A[i], n = P[i], X0 = i0[i][x], X1 = i1[i][x], Y0 = i0[i][y] * n, Y1 = i1[i][y] * n, Z0 = i0[i][z] * n * n, Z1 = i1[i][z] * n * n, fx = fr[i][x], fy = fr[i][y];
      s += W[i] * mixv(mixv(mixv(l[X0 + Y0 + Z0], l[X1 + Y0 + Z0], fx), mixv(l[X0 + Y1 + Z0], l[X1 + Y1 + Z0], fx), fy),
        mixv(mixv(l[X0 + Y0 + Z1], l[X1 + Y0 + Z1], fx), mixv(l[X0 + Y1 + Z1], l[X1 + Y1 + Z1], fx), fy), fr[i][z]);
    }
    var gx = x / N * M, gy = y / N * M, gz = z / N * M, cx = Math.floor(gx), cy = Math.floor(gy), cz = Math.floor(gz), best = 9;
    for (var dz = -1; dz <= 1; dz++) for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
      var c = (((cz + dz + M) % M * M + (cy + dy + M) % M) * M + (cx + dx + M) % M) * 3;
      var ux = cx + dx + C[c] - gx, uy = cy + dy + C[c + 1] - gy, uz = cz + dz + C[c + 2] - gz, dd = ux * ux + uy * uy + uz * uz;
      if (dd < best) best = dd;
    }
    s = (s - 0.5) * 1.7 + 0.5;
    data[at++] = s <= 0 ? 0 : s >= 1 ? 255 : s * 255;
    best = 1 - Math.sqrt(best); data[at++] = best <= 0 ? 0 : best * 255;
  }
  var t3 = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, t3);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, N, N, N, 0, gl.RG, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
  gl.generateMipmap(gl.TEXTURE_3D);
  gl.bindTexture(gl.TEXTURE_3D, null);
  return t3;
}

function upload(m) {
  var vao = gl.createVertexArray(), i, data = [[0, m.p, 3], [1, m.n, 3], [3, m.m, 1]];
  gl.bindVertexArray(vao);
  for (i = 0; i < 3; i++) {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data[i][1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(data[i][0]);
    gl.vertexAttribPointer(data[i][0], data[i][2], gl.FLOAT, false, 0, 0);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(m.i), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao: vao, count: m.i.length };
}

function buildGL() {
  postInit({ samples: 4, levels: 5, depth: true });
  var g = {
    world: glProgram(GLSL_FULLSCREEN_VS, FS_WORLD, 'world'), back: glProgram(GLSL_FULLSCREEN_VS, FS_BACK, 'back'),
    lead: glProgram(VS_LEAD, FS_LEAD, 'lead'), line: glProgram(VS_LINE, FS_LINE, 'line'), glass: glProgram(GLSL_FULLSCREEN_VS, FS_GLASS, 'glass'),
    noise: noiseVolume(), worldRt: rtNew({ hdr: true }), pastRt: rtNew({ hdr: true }), symRt: rtNew({ hdr: false })
  };
  buildLead(); g.jet = upload(mesh);
  mesh = { p: [], n: [], m: [], i: [] };
  for (var s = -1; s <= 1; s += 2) {
    body([[0, s * 0.6, 0, 0.34, 0.34, 2], [-0.12, s * 0.6, 0, 0.37, 0.37, 2], [-0.3, s * 0.6, 0, 0.32, 0.32, 2], [-0.55, s * 0.6, 0, 0.22, 0.22, 2], [-0.8, s * 0.6, 0, 0.12, 0.12, 2], [-1, s * 0.6, 0, 0.03, 0.03, 2]], 6, 24);
  }
  g.plume = upload(mesh);
  mesh = null;
  g.buf = gl.createBuffer();
  g.vao = gl.createVertexArray();
  gl.bindVertexArray(g.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.buf);
  gl.bufferData(gl.ARRAY_BUFFER, L.byteLength, gl.DYNAMIC_DRAW);
  for (s = 0; s < 2; s++) { gl.enableVertexAttribArray(4 + s); gl.vertexAttribPointer(4 + s, 4, gl.FLOAT, false, 32, s * 16); gl.vertexAttribDivisor(4 + s, 1); }
  gl.bindVertexArray(null);
  return g;
}

// ── WebGL: the frame ────────────────────────────────────────────────────────

var G = null, glFailed = false, builtGen = -1, gov = govNew({ budgetMs: 8 });
var STEPS = [30, 26, 22, 18, 14], MSAA = [4, 4, 2, 0, 0], WORLD = [2.2, 2.6, 3, 3.6, 4.4];
var POST = { exposure: 1, bloom: 0.85, threshold: 0.75, knee: 0.5, radius: 1, vignette: 0.12, grain: 0.022, aberration: 0, saturation: 1, time: 0 };
var cZen = new Float32Array(3), cHor = new Float32Array(3), cGlow = new Float32Array(3), cShade = new Float32Array(3), cLit = new Float32Array(3), cBolt = new Float32Array(3);
var cInk = new Float32Array(3), cInk2 = new Float32Array(3), cTmp = new Float32Array(3), cAir = new Float32Array(3), cStar = new Float32Array(3);
var sun = new Float32Array(3), sunC = new Float32Array(3), upC = new Float32Array(3), rot = new Float32Array(9), at = new Float32Array(3);

var past = { cr: 1, sr: 0, cp: 1, sp: 0, h: 0, T: -9 }, frameN = 0;

function tones() {
  // The sky is the album's accent and the glow its second colour, both quietened.
  colSat(cTmp, colT.accent, 0.75); colCap(cTmp, 0.4);
  var a = 1 / Math.max(colLuma(cTmp), 0.05);
  colScale(cZen, cTmp, 0.002 * a); colScale(cHor, cTmp, 0.014 * a); colScale(cShade, cTmp, 0.0045 * a);
  colMix(cTmp, colT.accent2, colT.highlight, 0.25); colSat(cTmp, cTmp, 1.15);
  a = 1 / Math.max(colLuma(cTmp), 0.05);
  var lift = 0.7 + eLevel.v * 1.1;
  colScale(cGlow, cTmp, 0.2 * a * lift); colScale(cLit, cTmp, 0.15 * a * lift); colScale(cBolt, cTmp, 0.32 * a);
  cInk.set(colT.accent); colLift(cInk, 0.34); colScale(cInk, cInk, 1.3 * Math.min(1.5, 0.5 / colLuma(cInk)));
  cInk2.set(colT.accent2); colLift(cInk2, 0.34); colScale(cInk2, cInk2, 1.7 * Math.min(1.5, 0.5 / colLuma(cInk2)));
  colMix(cTmp, colT.hot, colWhite, 0.3); colScale(cAir, cTmp, 0.5); colScale(cStar, cTmp, 0.9);
}

// Ice crystals streaming past, and the lead aircraft's wing-tip vapour.
var AIRN = 110, air = (function () { var a = new Float32Array(AIRN * 3), s = 11; for (var i = 0; i < a.length; i++) { s = (s * 16807) % 2147483647; a[i] = s / 2147483647; } return a; })();
function outside(dist) {
  var i, c = Math.cos(roll * DEG), s = Math.sin(roll * DEG), len = 0.25 + eTreb.v * 3.2, glow = 0.1 + eTreb.v * 1.1;
  for (i = 0; i < AIRN; i++) {
    var x = (air[i * 3] - 0.5) * 56, y = (air[i * 3 + 1] - 0.5) * 24, z = 2 + 46 * ((air[i * 3 + 2] + 1e4 - travel * 0.42) % 1), z1 = z + len;
    if (x * x + y * y < 9) continue;
    var X = x * c - y * s, Y = x * s + y * c, k0 = FU / z, k1 = FU / z1;
    if (Math.abs(X * k1) > HW) continue;
    // None may cross the compass or the spectrum: a streak there reads as a stroke.
    var ya = CY - Y * k0, clear = Math.abs(X * k0) > 75 ? 1 : smooth(-HH + 11, -HH + 15, ya) * smooth(HH - 17, HH - 21, ya);
    put(X * k0, ya, X * k1, CY - Y * k1, Math.min(0.2, 0.7 / z), clear * glow * smooth(48, 30, z) * smooth(2, 6, z), 2, 0);
  }
  // Each vapour point sits where the wing tip was a moment ago.
  for (var side = -1; side <= 1; side += 2) {
    var px = 0, py = 0;
    for (i = 0; i <= 26; i++) {
      var lag = i * 0.04, zz = dist - i * 1.15;
      var bx = at[0] + (leadX(T - lag) - leadX(T)) * LA * dist / FU * 1.6, by = at[1] + (leadY(T - lag) - leadY(T)) * dist / FU * 1.6 - i * 0.2;
      var wx = side * 4.72, sx = (bx + rot[0] * wx + rot[6] * -4.2) / zz * FU, sy = CY - (by + rot[1] * wx + rot[7] * -4.2) / zz * FU;
      if (i && zz > 12) put(px, py, sx, sy, 0.07 + i * 0.012, (0.2 + eLevel.v * 0.25) * Math.pow(1 - i / 27, 2.2) * Math.min(1, i / 3), 2, 0);
      px = sx; py = sy;
    }
  }
}

function drawGL(f) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('hud: ' + e.message); return; }
  }
  colTheme(f.theme); tones();
  var p, dpr = glW / f.size.width;
  layout(f.size.width, f.size.height);
  govBegin(gov);
  var q = Math.min(1, 1440 / glH) * gov.scale, w = Math.max(1, Math.round(glW * q)), h = Math.max(1, Math.round(glH * q)), ppu = U * dpr * q;
  postSamples(MSAA[gov.level]);
  postResize(w, h);
  var ws = Math.max(WORLD[gov.level], Math.sqrt(w * h / 420000));
  var swap = G.worldRt; G.worldRt = G.pastRt; G.pastRt = swap;
  var fresh = rtResize(G.worldRt, Math.ceil(w / ws), Math.ceil(h / ws)); fresh = rtResize(G.pastRt, Math.ceil(w / ws), Math.ceil(h / ws)) || fresh || T - past.T > 0.4;
  rtResize(G.symRt, w, h);

  var cr = Math.cos(roll * DEG), sr = Math.sin(roll * DEG), cp = Math.cos(pitch * DEG), sp = Math.sin(pitch * DEG);
  // The sun stays ahead of us, wandering a little against our heading.
  var az = (0.16 * Math.sin(T * 0.05 + 0.7) + 0.1) * Math.min(1, CLEAR / 42), el = 0.022;
  sun[0] = Math.sin(az) * Math.cos(el); sun[1] = Math.sin(el); sun[2] = Math.cos(az) * Math.cos(el);
  // Into the camera: undo pitch, then bank.
  var sy = sun[1] * cp - sun[2] * sp, sz = sun[2] * cp + sun[1] * sp;
  sunC[0] = sun[0] * cr - sy * sr; sunC[1] = sun[0] * sr + sy * cr; sunC[2] = sz;
  upC[0] = -cp * sr; upC[1] = cp * cr; upC[2] = sp;

  // Lead aircraft: climbing ahead of us, so its back is turned to the camera.
  var dist = 9.45 * FU / (28 * LA);
  at[0] = leadX(T) * LA / FU * dist; at[1] = (LEAD + leadY(T)) / FU * dist; at[2] = dist;
  var bank = roll * DEG * 0.55 - (leadX(T + 0.25) - leadX(T - 0.25)) * 0.2, nose = 0.42 + (leadY(T + 0.25) - leadY(T - 0.25)) * 0.05 + eBass.v * 0.08, yaw = 0.1 + (leadX(T + 0.25) - leadX(T - 0.25)) * 0.07;
  var cb = Math.cos(bank), sb = Math.sin(bank), cn = Math.cos(nose), sn = Math.sin(nose), cw = Math.cos(yaw), sw = Math.sin(yaw);
  // columns of Rz(bank) * Rx(nose) * Ry(yaw)
  var m1x = 0, m1y = cn, m1z = -sn, m0x = cw, m0y = -sn * sw, m0z = -cn * sw, m2x = sw, m2y = sn * cw, m2z = cn * cw;
  rot[0] = m0x * cb - m0y * sb; rot[1] = m0x * sb + m0y * cb; rot[2] = m0z;
  rot[3] = m1x * cb - m1y * sb; rot[4] = m1x * sb + m1y * cb; rot[5] = m1z;
  rot[6] = m2x * cb - m2y * sb; rot[7] = m2x * sb + m2y * cb; rot[8] = m2z;

  buildHud(f);
  if (!small) outside(dist);

  // 1. World.
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  rtBind(G.worldRt);
  p = G.world; gl.useProgram(p.prog);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, G.noise); gl.uniform1i(p.u.uNoise, 0);
  gl.uniform4f(p.u.uView, HW, HH, FU, CY);
  gl.uniform4f(p.u.uAtt, cr, sr, cp, sp);
  gl.uniform4f(p.u.uCam, posX, 0.95 + climb * 1.6, posZ, STEPS[gov.level]);
  gl.uniform2f(p.u.uYaw, Math.cos(heading * DEG), Math.sin(heading * DEG));
  gl.uniform4f(p.u.uBolt, bolt.x, bolt.z, bolt.v, 0);
  gl.uniform1f(p.u.uTime, T);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, G.pastRt.tex); gl.uniform1i(p.u.uPast, 1); gl.activeTexture(gl.TEXTURE0);
  gl.uniform4f(p.u.uAtt0, past.cr, past.sr, past.cp, past.sp);
  var dh = (heading - past.h) * DEG; frameN = (frameN + 1) % 64;
  gl.uniform4f(p.u.uMix, Math.cos(dh), Math.sin(dh), fresh ? 1 : expK(T - past.T, 0.085), frameN * 0.618034);
  past.cr = cr; past.sr = sr; past.cp = cp; past.sp = sp; past.h = heading; past.T = T;
  gl.uniform3fv(p.u.uSun, sun); gl.uniform3fv(p.u.uZen, cZen); gl.uniform3fv(p.u.uHor, cHor); gl.uniform3fv(p.u.uGlow, cGlow);
  gl.uniform3fv(p.u.uShade, cShade); gl.uniform3fv(p.u.uLit, cLit); gl.uniform3fv(p.u.uBoltCol, cBolt);
  glDrawFullscreen();
  gl.bindTexture(gl.TEXTURE_3D, null);

  // 2. Symbology coverage. MAX blending: joints and crossings never double up.
  rtBind(G.symRt);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
  p = G.line; gl.useProgram(p.prog);
  gl.uniform4f(p.u.uPix, w, h, ppu, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.buf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, L, 0, nL * 8);
  gl.bindVertexArray(G.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nL);
  gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);

  // 3. The scene: world, aircraft, glass.
  postBegin();
  gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.depthMask(false);
  p = G.back; gl.useProgram(p.prog);
  gl.bindTexture(gl.TEXTURE_2D, G.worldRt.tex); gl.uniform1i(p.u.uWorld, 0);
  gl.uniform4f(p.u.uView, HW, HH, FU, CY); gl.uniform4f(p.u.uAtt, cr, sr, cp, sp);
  gl.uniform2f(p.u.uTexel, 1 / G.worldRt.w, 1 / G.worldRt.h); gl.uniform3fv(p.u.uStar, cStar); gl.uniform1f(p.u.uTime, T);
  glDrawFullscreen();

  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
  p = G.lead; gl.useProgram(p.prog);
  var fire = Math.max(0, burn.x), flick = still ? 1 : 0.94 + 0.06 * Math.sin(T * 41);
  gl.uniformMatrix3fv(p.u.uRot, false, rot); gl.uniform3fv(p.u.uAt, at);
  gl.uniform4f(p.u.uView, HW, HH, FU, CY);
  gl.uniform4f(p.u.uBurn, (2 + fire * 9) * flick, 0.3 + fire * 2.1, 0, 0);
  gl.uniform3fv(p.u.uSunC, sunC); gl.uniform3fv(p.u.uUp, upC); gl.uniform3fv(p.u.uZen, cZen); gl.uniform3fv(p.u.uHor, cHor); gl.uniform3fv(p.u.uGlow, cGlow);
  gl.uniform3fv(p.u.uHot, colT.hot); gl.uniform3fv(p.u.uInk, cInk); gl.uniform3fv(p.u.uInk2, cInk2); gl.uniform1f(p.u.uTime, still ? 0 : T);
  gl.bindVertexArray(G.jet.vao); gl.drawElements(gl.TRIANGLES, G.jet.count, gl.UNSIGNED_SHORT, 0);
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindVertexArray(G.plume.vao); gl.drawElements(gl.TRIANGLES, G.plume.count, gl.UNSIGNED_SHORT, 0);

  gl.disable(gl.DEPTH_TEST); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  p = G.glass; gl.useProgram(p.prog);
  gl.bindTexture(gl.TEXTURE_2D, G.symRt.tex); gl.uniform1i(p.u.uSym, 0);
  gl.uniform4f(p.u.uView, HW, HH, FU, CY);
  gl.uniform4f(p.u.uTape, tapeX - tapeW, tapeX + boxOut, tapeH, tall ? 0.72 : 0.4);
  gl.uniform4f(p.u.uPix, w, h, ppu, 0.84 + 0.2 * Math.min(1, eLevel.v * 1.6));
  gl.uniform3fv(p.u.uInk, cInk); gl.uniform3fv(p.u.uInk2, cInk2); gl.uniform3fv(p.u.uAir, cAir); gl.uniform3fv(p.u.uTint, cInk);
  glDrawFullscreen();
  gl.disable(gl.BLEND); gl.depthMask(true);

  POST.time = T % 97;
  postEnd(POST);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same display list over a painted sky, three cloud banks and a silhouette.

var SHAPE = [[0, 5.6], [0.5, 3.2], [1.3, 1.5], [2.3, -0.6], [4.7, -3.4], [4.7, -4.2], [1.4, -4.2], [1, -5.5], [0.2, -5.5]];
function css(c, k, a) {
  function ch(v) { v = Math.min(1, Math.max(0, v * k)); return Math.round(255 * Math.pow(v, 1 / 2.2)); }
  return 'rgba(' + ch(c[0]) + ',' + ch(c[1]) + ',' + ch(c[2]) + ',' + a + ')';
}
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, j;
  if (!(w > 0 && h > 0)) return;
  colTheme(f.theme); tones(); layout(w, h); buildHud(f);
  var cx = w / 2, cy = h / 2, R = Math.sqrt(w * w + h * h) / 2 + 20, hy = Math.tan(pitch * DEG) * FU * U + CY * U;
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(-roll * DEG);
  var g = ctx.createLinearGradient(0, hy - 60 * U, 0, hy);
  g.addColorStop(0, css(cZen, 1, 1)); g.addColorStop(0.75, css(cHor, 1, 1)); g.addColorStop(1, css(cGlow, 0.55, 1));
  ctx.fillStyle = g; ctx.fillRect(-R, -R - 40 * U, 2 * R, R + 40 * U + hy + 1);
  ctx.fillStyle = css(cHor, 0.7, 1); ctx.fillRect(-R, hy, 2 * R, 2 * R);
  for (j = 0; j < 3; j++) {
    var y0 = hy + (1.5 + j * j * 6 + j * 3) * U * (1 + climb * 0.6), amp = (0.8 + j * 1.6) * U;
    ctx.fillStyle = css(cShade, 2.6 - j * 0.9, 1);
    ctx.beginPath(); ctx.moveTo(-R, R * 2);
    for (i = 0; i <= 40; i++) {
      var q = i / 40, ph = travel * (0.5 + j * 0.5);
      ctx.lineTo(-R + q * 2 * R, y0 - amp * (Math.sin(q * 23 + ph + j * 2) + 0.6 * Math.sin(q * 51 - ph * 0.7) + 0.4 * Math.sin(q * 87 + ph * 1.3)));
    }
    ctx.lineTo(R, R * 2); ctx.closePath(); ctx.fill();
  }
  ctx.restore();

  ctx.save();
  ctx.translate(cx + leadX(T) * LA * U, cy + (CY - LEAD - leadY(T)) * U);
  ctx.rotate(-roll * DEG * 0.55);
  var k = 28 / 9.45 * LA * U;
  ctx.fillStyle = css(cShade, 1.5, 1); ctx.strokeStyle = css(cGlow, 1.6, 0.9); ctx.lineWidth = Math.max(0.7, 0.16 * U);
  ctx.beginPath();
  for (i = 0; i < SHAPE.length; i++) ctx[i ? 'lineTo' : 'moveTo'](SHAPE[i][0] * k, -SHAPE[i][1] * k * 0.42);
  for (i = SHAPE.length - 1; i >= 0; i--) ctx.lineTo(-SHAPE[i][0] * k, -SHAPE[i][1] * k * 0.42);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = css(cGlow, 3, 0.9);
  for (i = -1; i <= 1; i += 2) { ctx.beginPath(); ctx.arc(i * 0.6 * k, 5.5 * k * 0.42, (0.3 + Math.max(0, burn.x) * 0.4) * k, 0, Math.PI * 2); ctx.fill(); }
  ctx.restore();

  // The same dimming behind the tapes as on the glass.
  ctx.fillStyle = 'rgba(0,0,0,' + (tall ? 0.6 : 0.35) + ')';
  for (i = -1; i <= 1; i += 2) ctx.fillRect(cx + (i < 0 ? -tapeX : tapeX - tapeW) * U, cy + (CY - tapeH) * U, tapeW * U, 2 * tapeH * U);

  var a = css(cInk, 0.75, 1), b = css(cInk2, 0.75, 1);
  ctx.lineCap = 'round';
  for (i = 0; i < nL; i++) {
    var o = i * 8, col = L[o + 6] === 1 ? b : a, x0 = cx + L[o] * U, yy = cy + L[o + 1] * U, x1 = cx + L[o + 2] * U, y1 = cy + L[o + 3] * U;
    ctx.globalAlpha = L[o + 7] === 1 ? Math.pow(L[o + 5], 0.6) : L[o + 5] * (L[o + 7] === 2 ? 0.7 : 1);
    if (L[o + 7] > 0) { ctx.fillStyle = col; ctx.fillRect(x0, yy, x1 - x0, y1 - yy); continue; }
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, L[o + 4] * 2 * U);
    ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x1 + (x0 === x1 && yy === y1 ? 0.01 : 0), y1); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame() && f.size.width > 0 && f.size.height > 0) { drawGL(f); if (!glFailed) govEnd(gov, dt); }
    if (!glFailed) return;
  }
  draw2d(f);
});
