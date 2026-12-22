// Silk 2.0 — a continuous ribbon of woven satin.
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

// ── Silk: analytic, fixed-length arc trail, tessellated across the cloth ──
// A bounded analytic history avoids per-frame point insertion: density and
// trail length are identical at 15 and 144 Hz, and there is cloth on frame one.
var LONG = 896, CROSS = 12, STRIDE = 11;
var fit=1, stretchX=1, silkReverse=new Float32Array(3);
var cloth = new Float32Array((LONG + 1) * (CROSS + 1) * STRIDE);
var centres = new Float32Array((LONG + 1) * 3);
var edge2 = new Float32Array((LONG + 1) * 4);
var frames = new Float32Array((LONG + 1) * 9), widthLimit = new Float32Array(LONG + 1);
var pulseAges = new Float32Array(3).fill(10), pulseStrengths = new Float32Array(3), pulseSlot=0;
var envBass = envNew(.08,.4), envMid = envNew(.12,.5), envTreble = envNew(.06,.35), envLevel = envNew(.18,.8);
var eKick = envNew(.025,.24), eSnare = envNew(.025,.25), eHat = envNew(.02,.18);
var kick = beatNew(.24), hatBeat=beatNew(.075,.06), hatSeed=0, time = 0, phase = 1.2, roll = 0;
var reduced = false, length = 8, G = null, builtGen = -1, failed = false;
var gov = govNew({budgetMs:7});
var POST = {exposure:1.05,bloom:.3,threshold:1.05,knee:.6,radius:1,vignette:.38,grain:.014,aberration:0,saturation:1.05,time:0};
var zeroBands = {bass:0,mid:0,treble:0}, zeroOnset = {kick:0,snare:0,hat:0};
function stepAudio(f,dt){
  var b=f.bands||zeroBands,o=f.onset||zeroOnset;
  reduced=!!f.reducedMotion;
  audSpectrum(f,dt,.08,.4);
  envStep(envBass,(audSpec[2]+(b.bass||0))*.5,dt);
  envStep(envTreble,(audSpec[38]+(b.treble||0))*.5,dt);
  envStep(envMid,b.mid||0,dt); envStep(envLevel,f.level||0,dt);
  envStep(eKick,o.kick||0,dt); envStep(eSnare,o.snare||0,dt); envStep(eHat,o.hat||0,dt);
  for(var p=0;p<3;p++)pulseAges[p]+=dt;
  if(beatStep(kick,o.kick||0,dt,.3)){
    pulseAges[pulseSlot]=0;pulseStrengths[pulseSlot]=Math.min(1,(o.kick||0)*1.6);pulseSlot=(pulseSlot+1)%3;
  }
  if(beatStep(hatBeat,o.hat||0,dt,.16))hatSeed=(hatSeed+1)%997;
  time+=dt; phase+=dt*(.65+envLevel.v*.7)*(reduced?.22:1);
  roll+=dt*(.18+envMid.v*.48)*(reduced?.25:1);
  length=7.4+envLevel.v*12.6;
}
function path(a,i){
  var r1=1.04+envBass.v*.48;
  // Keep the secondary loop's maximum XY speed below the primary loop's
  // minimum speed; even extreme treble cannot form a near-stationary cusp.
  var r2=Math.min(.18+envTreble.v*.14,r1*.20);
  centres[i]=Math.cos(a)*r1+Math.cos(3.2*a)*r2;
  centres[i+1]=(Math.sin(a)*r1+Math.sin(2.6*a)*r2)*.72;
  centres[i+2]=Math.sin(1.7*a)*.52+Math.cos(4.1*a)*.16;
}
function geometry(f){
  var i,j,k,u,a;
  stretchX=1+.1*Math.max(0,Math.min(1,(f.size.width/f.size.height-1.8)/1.2));
  fit=Math.min(1,1.68/(1.3+envBass.v*.48+envTreble.v*.25+(.115+envLevel.v*.08+eKick.v*.075)*.5));
  for(i=0;i<=LONG;i++) path(phase-length+i/LONG*length,i*3);
  // Rebuilt parallel-transport frame: never accumulates numerical drift.
  var nx=0,ny=0,nz=1,tx=0,ty=0,tz=0;
  for(i=0;i<=LONG;i++){
    u=i/LONG;a=phase-length+u*length;k=i*3;
    var ia=Math.max(0,i-1)*3,ib=Math.min(LONG,i+1)*3;
    tx=centres[ib]-centres[ia];ty=centres[ib+1]-centres[ia+1];tz=centres[ib+2]-centres[ia+2];
    var d=Math.hypot(tx,ty,tz)||1;tx/=d;ty/=d;tz/=d;
    var dot=nx*tx+ny*ty+nz*tz;nx-=dot*tx;ny-=dot*ty;nz-=dot*tz;
    d=Math.hypot(nx,ny,nz)||1;nx/=d;ny/=d;nz/=d;
    var bx=ty*nz-tz*ny,by=tz*nx-tx*nz,bz=tx*ny-ty*nx;
    var twist=a*.63+Math.sin(a*1.4)*.48+roll;
    var c=Math.cos(twist),s=Math.sin(twist);
    var wx=nx*c+bx*s,wy=ny*c+by*s,wz=nz*c+bz*s;
    var vx=ty*wz-tz*wy,vy=tz*wx-tx*wz,vz=tx*wy-ty*wx;
    var fi=i*9;
    frames[fi]=tx;frames[fi+1]=ty;frames[fi+2]=tz;
    frames[fi+3]=wx;frames[fi+4]=wy;frames[fi+5]=wz;
    frames[fi+6]=vx;frames[fi+7]=vy;frames[fi+8]=vz;
  }
  // Limit the offset curve before it can fold through the centreline. Include
  // curvature normal to the cloth too, reserving room for its small folds.
  for(i=0;i<=LONG;i++){
    var lo=Math.max(0,i-1),hi=Math.min(LONG,i+1),fi=i*9;
    var ds=Math.hypot(centres[hi*3]-centres[lo*3],centres[hi*3+1]-centres[lo*3+1],centres[hi*3+2]-centres[lo*3+2])||1e-6;
    var cx=(frames[hi*9]-frames[lo*9])/ds,cy=(frames[hi*9+1]-frames[lo*9+1])/ds,cz=(frames[hi*9+2]-frames[lo*9+2])/ds;
    var curvature=Math.max(Math.abs(cx*frames[fi+3]+cy*frames[fi+4]+cz*frames[fi+5]),Math.hypot(cx,cy,cz)*.7);
    widthLimit[i]=Math.min(.3,.50/Math.max(.001,curvature));
  }
  // Forward/backward slope limit only reduces widths, so smoothing cannot
  // invalidate the radius constraint at a tight turn. Arrays are reused.
  for(i=1;i<=LONG;i++)widthLimit[i]=Math.min(widthLimit[i],widthLimit[i-1]+length/LONG*.09);
  for(i=LONG-1;i>=0;i--)widthLimit[i]=Math.min(widthLimit[i],widthLimit[i+1]+length/LONG*.09);
  for(i=0;i<=LONG;i++){
    u=i/LONG;a=phase-length+u*length;k=i*3;fi=i*9;
    tx=frames[fi];ty=frames[fi+1];tz=frames[fi+2];
    wx=frames[fi+3];wy=frames[fi+4];wz=frames[fi+5];
    vx=frames[fi+6];vy=frames[fi+7];vz=frames[fi+8];
    var taper=Math.min(1,u/.28);taper=taper*taper*(3-2*taper);
    var tip=Math.sqrt(Math.min(1,(1-u)*65));
    var baseWidth=.115+envLevel.v*.08+eKick.v*(reduced?.018:.075);
    var bend=Math.min(1,widthLimit[i]/baseWidth);
    var width=baseWidth*bend*taper*tip;
    var wave=f.waveform&&f.waveform.length ? (f.waveform[(u*(f.waveform.length-1))|0]-128)/128:0;
    var flutter=(Math.sin(a*7-time*2)*.012+wave*.015*u)*(reduced?.15:1);
    var ripple=(reduced?0:eSnare.v*.035)*Math.sin(a*13-time*7);
    for(j=0;j<=CROSS;j++){
      var q=j/CROSS*2-1;
      var pleat=(Math.sin(q*7+a*1.4-time*.3)*.0045+Math.sin(q*13-a*.9)*.0018)*(.5+envMid.v);
      var arch=(1-q*q)*.018;
      var z=(arch+pleat+q*(flutter+ripple*bend))*bend*tip;
      var deriv=(-q*.036+(Math.cos(q*7+a*1.4-time*.3)*.0315+Math.cos(q*13-a*.9)*.0234)*(.5+envMid.v)+flutter+ripple*bend)*bend*tip;
      var px=centres[k]+wx*q*width+vx*z*taper,py=centres[k+1]+wy*q*width+vy*z*taper,pz=centres[k+2]+wz*q*width+vz*z*taper;
      var nnx=vx*width-wx*deriv*taper,nny=vy*width-wy*deriv*taper,nnz=vz*width-wz*deriv*taper;
      d=Math.hypot(nnx,nny,nnz)||1;
      var at=(i*(CROSS+1)+j)*STRIDE;
      cloth[at]=px;cloth[at+1]=py;cloth[at+2]=pz;
      cloth[at+3]=nnx/d;cloth[at+4]=nny/d;cloth[at+5]=nnz/d;
      cloth[at+6]=u;cloth[at+7]=q;cloth[at+8]=tx;cloth[at+9]=ty;cloth[at+10]=tz;
      if(j===0||j===CROSS){var e=i*4+(j===0?0:2),persp=4.8/(4.8-pz);edge2[e]=px*.43*persp*fit*stretchX;edge2[e+1]=py*.62*persp*fit;}
    }
  }
  // Independent bass/treble extremes need a final projected fit, not only
  // a radius estimate. Leave another percent for the arched cloth interior.
  var extent=0;
  for(i=0;i<edge2.length;i++)extent=Math.max(extent,Math.abs(edge2[i]));
  if(extent>.87){var correction=.87/extent;fit*=correction;for(i=0;i<edge2.length;i++)edge2[i]*=correction;}
}
var VS_SILK=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aN;
layout(location=2) in vec2 aUV;
layout(location=3) in vec3 aT;
out vec3 vP; out vec3 vN; out vec3 vT; centroid out vec2 vUV;
uniform float uFit,uStretch,uGhost;
void main(){
 vP=aPos; vN=aN; vT=aT; vUV=aUV;
 float p=4.8/(4.8-aPos.z);
 vec2 xy=vec2(aPos.x*.43*uStretch,aPos.y*.62)*p*uFit;
 if(uGhost>.5)xy=xy*.91+vec2(.018,-.065);
 gl_Position=vec4(xy,uGhost>.5?.8:-aPos.z*.15,1.);
}`;
var FS_SILK=`#version 300 es
precision highp float;
in vec3 vP; in vec3 vN; in vec3 vT; centroid in vec2 vUV;
uniform vec3 uA,uB,uHot,uBG;
uniform vec4 uMusic; uniform float uTime,uGhost,uHatSeed;
uniform vec3 uPulseAges,uPulseStrengths;
out vec4 o;
void main(){
 vec2 uv=clamp(vUV,vec2(0.,-1.),vec2(1.));
 float edgeAA=max(fwidth(vUV.y),.0001);
 float coverage=1.-smoothstep(1.-edgeAA,1.,abs(uv.y));
 if(uGhost>.5){
   float soft=pow(max(0.,1.-uv.y*uv.y),2.)*smoothstep(0.,.25,uv.x);
   o=vec4(mix(uA,uB,.5)*.24,soft*.085);return;
 }
 vec3 V=normalize(vec3(0.,0.,4.8)-vP);
 vec3 N=normalize(vN); if(!gl_FrontFacing)N=-N;
 if(dot(N,V)<0.)N=-N;
 vec3 T=normalize(vT);
 float face=gl_FrontFacing?0.:1.;
 float grazing=pow(1.-max(0.,dot(N,V)),2.);
 vec3 dye=mix(uA,uB,clamp(face*.7+grazing*.38+.12*sin(uv.x*7.),0.,1.));
 vec3 L=normalize(vec3(-2.,3.,4.)-vP);
 vec3 H=normalize(V+L);
 float diff=.12+.52*max(0.,dot(N,L));
 // Satin has a broad lobe across its fibres and a finer travelling glint.
 float spec=pow(max(0.,dot(N,H)),28.)*.72;
 float aniso=pow(max(0.,1.-pow(dot(T,H),2.)),32.)*pow(max(0.,dot(N,H)),5.);
 float weft=uv.y*145.;
 float filtering=1.-smoothstep(.4,1.8,fwidth(weft));
 float weave=1.+sin(weft*6.283)*.10*filtering;
 float warp=uv.x*1550.;
 weave*=1.+sin(warp*6.283)*.045*(1.-smoothstep(.4,1.5,fwidth(warp)));
 float edge=pow(min(1.,abs(uv.y)),12.);
 float pulse=0.;
 for(int i=0;i<3;i++){
   float age=uPulseAges[i];
   pulse+=exp(-pow((1.-uv.x-age/.8)/.065,2.))*uPulseStrengths[i]*(1.-smoothstep(.55,.98,age));
 }
 pulse=min(1.,pulse)*uMusic.x;
 // Hat glints occupy a few antialiased patches in cloth coordinates. A new
 // hat selects different threads, but there is no shimmer in silence.
 vec2 cell=vec2(uv.x*71.,uv.y*11.);
 vec2 tile=floor(cell);
 float seed=fract(sin(dot(tile,vec2(127.1,311.7))+uHatSeed*17.3)*43758.5453);
 vec2 spot=(fract(cell)-.5)/max(vec2(.025,.12),fwidth(cell)*.6);
 float glint=(1.-smoothstep(.5,1.5,length(spot)))*step(.93,seed);
 glint*=smoothstep(.22,.7,dot(N,L))*(1.-edge)*uMusic.z;
 vec3 col=dye*diff*weave+uHot*(spec+aniso*.52)*(1.+pulse*.75);
 col+=mix(dye,uHot,.35)*edge*.045;
 col+=uHot*glint*1.2;
 col+=dye*(pulse*.18+grazing*.055);
 float depth=clamp((.65-vP.z)/1.35,0.,1.);
 col*=1.-depth*.28;
 float fog=depth*.24;col=mix(col,uBG,fog);
 float alpha=smoothstep(0.,.22,uv.x)*coverage*(.98-grazing*.12);
 col=mix(dye*.24,col,smoothstep(.03,.22,uv.x));
 o=vec4(clamp(col,vec3(0.),vec3(4.)),alpha);
}`;
var FS_BG=`#version 300 es
precision highp float;
in vec2 vUv; uniform vec3 uA,uB,uBG; out vec4 o;
void main(){
 vec2 p=vUv-.5;
 float halo=exp(-dot(p*vec2(1.2,1.7),p*vec2(1.2,1.7))*7.);
 vec3 col=uBG*.35+mix(uA,uB,vUv.x)*halo*.014;
 col+=mix(uA,uB,.7)*exp(-pow((vUv.y-.25)*12.,2.))*exp(-p.x*p.x*12.)*.006;
 o=vec4(col,1.);
}`;
function buildGL(){
 postInit({samples:4,levels:4});
 var prog=glProgram(VS_SILK,FS_SILK,'silk satin'),bg=glProgram(GLSL_FULLSCREEN_VS,FS_BG,'silk atmosphere');
 var vao=gl.createVertexArray(),buf=gl.createBuffer();gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,cloth.byteLength,gl.DYNAMIC_DRAW);
 var sizes=[3,3,2,3],offsets=[0,3,6,8];
 for(var a=0;a<4;a++){gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,sizes[a],gl.FLOAT,false,STRIDE*4,offsets[a]*4);}
 var idx=new Uint16Array(LONG*CROSS*6),at=0;
 for(var i=0;i<LONG;i++)for(var j=0;j<CROSS;j++){
   var p=i*(CROSS+1)+j,q=p+CROSS+1;
   idx[at++]=p;idx[at++]=q;idx[at++]=p+1;idx[at++]=p+1;idx[at++]=q;idx[at++]=q+1;
 }
 var ib=gl.createBuffer();gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ib);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,idx,gl.STATIC_DRAW);
 return {prog:prog,bg:bg,vao:vao,buf:buf,count:idx.length,tailCount:Math.ceil(LONG*.22)*CROSS*6};
}
function colours(u){gl.uniform3fv(u.uA,colT.accent);gl.uniform3fv(u.uB,silkReverse);gl.uniform3fv(u.uHot,colT.hot);gl.uniform3fv(u.uBG,colT.bg);}
function drawGL(f,dt){
 if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;failed=true;console.error('silk: '+e.message);return;}}
 govBegin(gov);
 var scale=Math.min(1,1200/glH)*gov.scale;
 postSamples(gov.level<2?4:2);postResize(Math.round(glW*scale),Math.round(glH*scale));postBegin();
 gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.depthMask(true);
 gl.clearColor(0,0,0,1);gl.clearDepth(1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
 gl.useProgram(G.bg.prog);colours(G.bg.u);glDrawFullscreen();
 gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
 gl.useProgram(G.prog.prog);var u=G.prog.u;colours(u);
 gl.uniform4f(u.uMusic,reduced?.2:1,envMid.v,reduced?eHat.v*.2:eHat.v,envLevel.v);gl.uniform1f(u.uFit,fit);gl.uniform1f(u.uStretch,stretchX);gl.uniform1f(u.uTime,time);
 gl.uniform3fv(u.uPulseAges,pulseAges);gl.uniform3fv(u.uPulseStrengths,pulseStrengths);gl.uniform1f(u.uHatSeed,hatSeed);
 gl.bindVertexArray(G.vao);gl.bindBuffer(gl.ARRAY_BUFFER,G.buf);gl.bufferSubData(gl.ARRAY_BUFFER,0,cloth);
 gl.depthMask(false);gl.uniform1f(u.uGhost,1);
 gl.drawElements(gl.TRIANGLES,G.count,gl.UNSIGNED_SHORT,0);
 gl.depthMask(true);gl.uniform1f(u.uGhost,0);
 gl.drawElements(gl.TRIANGLES,G.count-G.tailCount,gl.UNSIGNED_SHORT,G.tailCount*2);
 // Blend the fading tail after the solid cloth, without writing invisible
 // depth that would punch black slivers through a later, deeper layer.
 gl.depthMask(false);gl.drawElements(gl.TRIANGLES,G.tailCount,gl.UNSIGNED_SHORT,0);gl.depthMask(true);
 POST.time=time;postEnd(POST);govEnd(gov,dt);
}
var fallbackGradient=null,fw=0,fh=0,fa='',fb='';
function draw2d(f){
 var c=fallbackCtx(f);if(!c)return;
 var w=f.size.width,h=f.size.height,theme=f.theme||zeroBands;
 var a=theme.accent||'#8daca9',b=theme.accent2||'#b2a1bc';
 c.globalAlpha=1;c.fillStyle='#080a0e';c.fillRect(0,0,w,h);
 if(!fallbackGradient||fw!==w||fh!==h||fa!==a||fb!==b){
  fallbackGradient=c.createLinearGradient(0,h,w,0);fallbackGradient.addColorStop(0,a);fallbackGradient.addColorStop(.5,b);fallbackGradient.addColorStop(1,a);fw=w;fh=h;fa=a;fb=b;
 }
 c.fillStyle=fallbackGradient;c.strokeStyle=a;c.lineJoin='round';
 for(var i=0;i<LONG;i+=4){
   var p=i*4,q=Math.min(LONG,i+4)*4;
   c.globalAlpha=Math.min(1,i/LONG*4)*.82;
   c.beginPath();c.moveTo((.5+edge2[p]*.5)*w,(.5-edge2[p+1]*.5)*h);
   c.lineTo((.5+edge2[q]*.5)*w,(.5-edge2[q+1]*.5)*h);
   c.lineTo((.5+edge2[q+2]*.5)*w,(.5-edge2[q+3]*.5)*h);
   c.lineTo((.5+edge2[p+2]*.5)*w,(.5-edge2[p+3]*.5)*h);c.closePath();c.fill();
 }
 c.globalAlpha=.6;c.lineWidth=.8;c.strokeStyle=b;c.beginPath();
 for(var j=0;j<=LONG;j+=4){var k=j*4,x=(.5+(edge2[k]+edge2[k+2])*.25)*w,y=(.5-(edge2[k+1]+edge2[k+3])*.25)*h;if(j===0)c.moveTo(x,y);else c.lineTo(x,y);}c.stroke();c.globalAlpha=1;
}
viz.on('frame',function(f){
 if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=1/60;dt=Math.min(.25,dt);
 stepAudio(f,dt);if(!(f.size.width>0&&f.size.height>0))return;
 colTheme(f.theme);
 var distance=Math.abs(colT.accent[0]-colT.accent2[0])+Math.abs(colT.accent[1]-colT.accent2[1])+Math.abs(colT.accent[2]-colT.accent2[2]);
 if(distance<.12)colMix(silkReverse,colT.accent2,colWhite,.27);else silkReverse.set(colT.accent2);
 geometry(f);
 if(gl&&!failed){if(glFrame())drawGL(f,dt);if(!failed)return;}draw2d(f);
});
