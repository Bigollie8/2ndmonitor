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

// STAINED GLASS / Lumen chamber
// The seed and pane-band assignments are permanent. Only incident light moves.
var seed = 424242, sites = [], siteUniform = new Float32Array(52), cells = [];
function randomPane() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
for (var si = 0; si < 26; si++) {
  var sx = -0.72 + ((si % 4) + 0.18 + randomPane() * 0.64) * 1.44 / 4;
  var sy = 1 + ((si / 4 | 0) + 0.15 + randomPane() * 0.7) * 4.3 / 7;
  sites.push([sx, sy]); siteUniform[si * 2] = sx; siteUniform[si * 2 + 1] = sy;
}
// Exact polygon clipping, shared with the no-WebGL renderer. Built once.
for (var ci = 0; ci < 26; ci++) {
  var poly = [[-0.72, 1], [0.72, 1], [0.72, 5.3], [-0.72, 5.3]];
  for (var cj = 0; cj < 26; cj++) {
    if (ci === cj) continue;
    var nx = sites[cj][0] - sites[ci][0], ny = sites[cj][1] - sites[ci][1];
    var limit = (sites[cj][0] * sites[cj][0] + sites[cj][1] * sites[cj][1] - sites[ci][0] * sites[ci][0] - sites[ci][1] * sites[ci][1]) * 0.5;
    var clipped = [];
    for (var cp = 0; cp < poly.length; cp++) {
      var a = poly[cp], b = poly[(cp + 1) % poly.length];
      var da = a[0] * nx + a[1] * ny - limit, db = b[0] * nx + b[1] * ny - limit;
      if (da <= 0) clipped.push(a);
      if ((da <= 0) !== (db <= 0)) { var q = da / (da - db); clipped.push([a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q]); }
    }
    poly = clipped;
  }
  cells.push(poly);
}

var bands8 = new Float32Array(8), bandAverage = new Float32Array(8), colours = new Float32Array(21);
var bass = envNew(0.06, 0.4), mid = envNew(0.08, 0.5), treble = envNew(0.05, 0.3), loud = envNew(0.18, 0.8);
var kick = beatNew(0.24, 0.2), snare = envNew(0.06, 0.3), hat = envNew(0.025, 0.2);
var landing = envNew(0.055, 0.29);
var T = 0, cloudTime = 0, sweep = 9, reduced = false, empty = {};
function stepAudio(f, dt) {
  var b = f.bands || empty, o = f.onset || empty;
  reduced = !!f.reducedMotion;
  envStep(bass, b.bass || 0, dt); envStep(mid, b.mid || 0, dt);
  envStep(treble, b.treble || 0, dt); envStep(loud, f.level || 0, dt);
  envStep(snare, reduced ? 0 : o.snare || 0, dt); envStep(hat, reduced ? 0 : o.hat || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.3);
  envStep(landing, reduced ? kick.pulse * .12 : kick.pulse, dt);
  if (kick.hit && sweep > 1.5) sweep = -0.25;
  if (sweep <= 1.5) sweep += dt * (reduced ? 0.25 : 0.95);
  var bins = viz.bins(8);
  for (var i = 0; i < 8; i++) {
    var raw = Math.max(0, (bins[i] || 0) - .04);
    bandAverage[i] += (raw - bandAverage[i]) * expK(dt, 1.8);
    // Relative rises retain the melody inside a sustained loud mix. The gate
    // preserves a real silence floor instead of normalising quiet noise to full light.
    var relative = Math.max(0, raw - bandAverage[i] * .84);
    var x = Math.min(1.5, Math.pow(relative / (.07 + bandAverage[i] * .56), 1.65) * .74 + raw * .12);
    bands8[i] += (x - bands8[i]) * expK(dt, reduced ? .65 : x > bands8[i] ? .035 : .23 - i * .018);
  }
  T += dt * (reduced ? 0.25 : 1);
  cloudTime += dt * (0.045 + mid.v * 0.16) * (reduced ? 0.3 : 1);
}
function themeColours(theme) {
  colTheme(theme);
  if (!colT.changed) return;
  colours.set(colT.accent, 0); colours.set(colT.accent2, 3);
  colours.set(colT.main, 6); colours.set(colT.contrast, 9);
  colours.set(colT.support, 12); colours.set(colT.highlight, 15); colours.set(colT.bg, 18);
  for (var i = 0; i < 7; i++) {
    var j = i * 3, mx = Math.max(colours[j], colours[j + 1], colours[j + 2], 0.02);
    for (var k = 0; k < 3; k++) colours[j + k] = Math.max(0.025, colours[j + k] / mx) * (0.48 + (i % 3) * 0.16);
    // A low-chroma cover retains its quiet character, with a restrained split.
    var mn = Math.min(colours[j], colours[j + 1], colours[j + 2]);
    if (Math.max(colours[j], colours[j + 1], colours[j + 2]) - mn < 0.12) {
      colours[j + i % 3] *= 1.18; colours[j + (i + 1) % 3] *= 0.78;
    }
  }
}

var FS_BAKE = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o; uniform vec2 uSites[26];
void main(){
 vec2 p=vec2(vUv.x*1.44-.72,1.+vUv.y*4.3); float d=1e5; int id=0;
 for(int i=0;i<26;i++){ vec2 q=p-uSites[i]; float v=dot(q,q); if(v<d){d=v;id=i;} }
 float edge=1e5; vec2 a=uSites[id];
 for(int i=0;i<26;i++){ if(i==id)continue; vec2 b=uSites[i]; edge=min(edge,dot((a+b)*.5-p,normalize(b-a))); }
 o=vec4(edge*3.,float(id)/25.,0.,1.);
}`;
var SCENE_COMMON = `
uniform sampler2D uPanes;
uniform vec3 uColours[7]; uniform float uBands[8];
uniform vec4 uMusic; // bass, mid, treble, level
uniform vec4 uBeat; // sweep, snare, hat, reduced
uniform vec4 uView; // aspect, time, cloud time, march count
uniform vec2 uLight; // every-kick landing, internal output height
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
float arch(vec2 p){return max(max(abs(p.x)-.72,1.-p.y),length(vec2(abs(p.x)+.72,max(0.,p.y-4.)))-1.44);}
float spread(){return mix(1.,1.6,smoothstep(1.8,3.2,uView.x));}
vec3 localPane(vec2 p){
 float spacing=2.25*spread();
 float index=uView.x<1.12?0.:clamp(floor(p.x/spacing+.5),-1.,1.);
 return vec3((p.x-index*spacing)*(index>0.?-1.:1.),p.y-(index==0.?.3:0.),index);
}
vec3 tint(float id){int i=int(mod(id*3.+floor(id/7.),7.));return pow(uColours[i],vec3(1.6))*(.65+.5*hash(vec2(id,37.)));}
float surge(float x){float z=(x/(7.*spread())+.5-uBeat.x)/.105;return exp(-z*z)*(uBeat.w>.5?.13:1.15);}
// The very same glass pieces are seen directly and projected into the room.
// Each rose petal, inter-petal gap, centre jewel and border has its own came.
vec2 glassPiece(vec2 g){
 vec2 pane=texture(uPanes,vec2(g.x/1.44+.5,(g.y-1.)/4.3)).rg;
 float id=floor(pane.y*25.+.5),edge=pane.x/3.,border=-arch(g);
 float lead=min(edge,abs(border-.065));
 if(border<.065){id=mod(floor(g.y*8.)+floor(g.x*8.),26.);lead=min(border,abs(fract(g.y*7.)-.5)*.12);}
 vec2 rose=g-vec2(0.,4.16);float rr=length(rose);
 if(rr<.475){
   float angle=atan(rose.y,rose.x),sector=floor(angle/.785398163+.5);
   float a=angle-sector*.785398163;
   vec2 petal=vec2(cos(a)*rr-.285,sin(a)*rr);
   float pe=(length(petal/vec2(.155,.073))-1.)*.073;
   id=pe<0.?26.+mod(sector+8.,8.):34.+mod(sector+8.,8.);
   lead=min(abs(rr-.47),min(abs(rr-.115),abs(pe)));
   if(pe>=0.&&rr>.115)lead=min(lead,abs(sin(.392699-abs(a))*rr));
   if(rr<.115){id=42.;lead=.115-rr;}
 }
 lead=min(lead,min(abs(g.y-2.1),abs(g.y-3.35))*.6);
 return vec2(id,lead);
}
float incident(vec2 p,float id){
 float cloud=noise(p*1.8+vec2(uView.z,uView.z*.3));
 float shade=mix(1.,.38+cloud*.9,.28+uMusic.y*.9);
 return (.105+uBands[int(mod(id,8.))]*2.15+surge(p.x))*shade;
}
vec3 transmitted(vec2 p){
 vec3 w=localPane(p); if(arch(w.xy)>0.)return vec3(0.);
 vec2 piece=glassPiece(w.xy);
 float lead=smoothstep(.009,.018,piece.y);
 return tint(piece.x)*incident(p,piece.x)*lead;
}
vec3 sunSlope(){return vec3(.66+.045*sin(uView.y*.025),-1.05,1.);}
vec3 eye(){return vec3(.85+sin(uView.y*.055)*.12,3.05,9.1);}
mat3 basis(){vec3 f=normalize(vec3(0.,2.55,0.)-eye());vec3 r=normalize(cross(f,vec3(0,1,0)));return mat3(r,cross(r,f),-f);}
vec3 ray(vec2 uv){vec2 p=(uv-.5)*2.;p.x*=uView.x;return basis()*normalize(vec3(p*.415,-1.));}
`;
var FS_SCENE = '#version 300 es\nprecision highp float;\nin vec2 vUv;out vec4 o;\n'+SCENE_COMMON+`
void main(){
 vec3 ro=eye(),rd=ray(vUv);float tw=-ro.z/rd.z;
 float tf=rd.y<-.001?-ro.y/rd.y:1e4;float t=min(tw,tf);vec3 p=ro+rd*t;
 float grit=noise(p.xy*49.)*.5+noise(p.xy*113.)*.25;
 vec3 neutral=mix(vec3(.010,.011,.014),uColours[0]*.022,.22)*(1.+uMusic.w*3.2);
 vec3 col=neutral;
 if(tw<tf){
   vec3 win=localPane(p.xy);float d=arch(win.xy);
   vec2 stone=vec2(p.x+mod(floor(p.y/.48),2.)*.58,p.y);
   vec2 joint=min(fract(stone/vec2(1.16,.48)),1.-fract(stone/vec2(1.16,.48)));
   float mortar=smoothstep(.008,.035,min(joint.x,joint.y));
   col=neutral*(.55+grit*.6)*(.48+.52*mortar);
   float bounce=exp(-max(d,0.)*1.35)*(.05+uMusic.w*1.6);
   vec3 spill=mix(uColours[0],uColours[1],.5+.35*sin(p.y*1.4+p.x));
   col+=spill*bounce*.095;
   // Deep cut mouldings: alternating rolls, fillets and a dark reveal.
   if(d>0.&&d<.29){
     float roll=.5+.5*sin(d*90.);float edge=pow(roll,2.);
     float segments=.82+.18*smoothstep(.025,.06,abs(fract((win.y+abs(win.x)*.3)*2.7)-.5));
     col=neutral*(.7+edge*2.7)*segments*(.7+grit*.3);
     col+=spill*bounce*.16*(.3+edge);
     if(d<.035)col*=.22;
   }
   if(d<0.){
     // Back glass plane, recessed by 22 cm: its parallax is independent of the wall.
     vec2 gp=(ro+rd*((-ro.z-.22)/rd.z)).xy;vec3 g=localPane(gp);
     vec2 piece=glassPiece(g.xy);float id=piece.x,lead=piece.y;
     float aa=max(fwidth(g.x),fwidth(g.y));
     float glass=smoothstep(.009-aa,.014+aa,lead);
     vec2 flow=vec2(g.x*23.,g.y*19.);
     float rip=noise(flow+vec2(noise(flow*.37)*3.,0.));
     float streak=.7+.3*sin(g.y*53.+sin(g.x*31.)*2.+rip*4.);
     float light=incident(gp,id);
     float core=smoothstep(.012,.13,lead);
     vec3 color=pow(tint(id),vec3(1.18-core*.18))*light*(.35+.65*rip)*(.62+.38*streak)*(.32+core*.95);
     // Cool rounded lead cames with a restrained snare edge highlight.
     vec3 metal=neutral*.18+uColours[5]*pow(clamp(lead/.014,0.,1.),3.)*(.025+uBeat.y*.06);
     col=mix(metal,color,glass);
     vec2 bead=fract(g.xy*125.)-.5;
     float seeds=step(.975,hash(floor(g.xy*125.)))*exp(-abs(length(bead)-.22)*24.);
     col+=uColours[5]*seeds*(.02+uMusic.z*.26)*glass;
     col+=tint(id)*exp(-abs(lead-.019)*180.)*.025*glass;
     if(arch(g.xy)>0.)col=neutral*.22;
   }
   // Stone sill picks up the glass above it.
   // A solid stone shelf covers the bottom of the arch moulding completely.
   if(abs(win.x)<1.025&&win.y<1.025&&win.y>.68){
     float top=smoothstep(.91,.97,win.y);
     col=neutral*(.8+top*2.2)+spill*bounce*(.025+top*.07);
     col*=.7+.3*smoothstep(.68,.72,win.y);
   }
 }else{
   vec2 ground=p.xz;float n=noise(ground*18.)*.55+noise(ground*70.)*.22;
   vec2 tile=vec2(ground.x+mod(floor(ground.y/1.3),2.)*.65,ground.y);
   vec2 joints=min(fract(tile/vec2(1.3)),1.-fract(tile/vec2(1.3)));
   float seam=smoothstep(.003,.018,min(joints.x,joints.y));
   col=neutral*(.55+n)*(.45+.55*seam);
   vec3 sun=sunSlope();vec2 source=p.xy-sun.xy*p.z;
   // Rotated disk quadrature produces a continuous penumbra that widens
   // with distance. No displaced full-window copies or straight reflection cut.
   vec3 pool=vec3(0.);float penumbra=.018+p.z*.045;
   float rotation=hash(gl_FragCoord.xy)*6.283185;
   for(int tap=0;tap<32;tap++){
     float fi=float(tap)+.5,a=fi*2.399963+rotation;
     pool+=transmitted(source+vec2(cos(a),sin(a))*sqrt(fi/32.)*penumbra);
   }
   pool/=32.;
   float landingMask=exp(-pow((source.x/(7.*spread())+.5-.5)/.24,2.));
   col+=pool*(.25+uMusic.x*.85)*(1.+uLight.x*1.5*landingMask)*(1.-exp(-p.z*1.3))*(.6+n*.5)*seam;
   col+=mix(uColours[0],uColours[1],.5)*uMusic.w*.035*exp(-p.z*.24);
   // Very rough, softly masked reflection between the worn flags.
   vec3 rr=vec3(rd.x,-rd.y,rd.z);vec3 reflected=p+rr*(-p.z/rr.z);
   vec3 refl=vec3(0.);
   for(int tap=0;tap<8;tap++){
     float fi=float(tap)+.5,a=fi*2.399963+rotation;
     refl+=transmitted(reflected.xy+vec2(cos(a),sin(a))*sqrt(fi/8.)*.22);
   }
   float reflectionFade=smoothstep(0.,.38,-arch(localPane(reflected.xy).xy));
   col+=refl/8.*.018*reflectionFade*noise(ground*4.)*exp(-p.z*.35);
   col*=exp(-max(0.,p.z-9.)*.13);
 }
 // Analytic cylindrical pilasters stand proud of the wall. Their curved
 // normals, capitals and feet stay dimensional as the viewpoint drifts.
 for(int side=0;side<2;side++){
   vec2 center=vec2((side==0?-1.:1.)*3.72*spread(),.13);
   vec2 v=ro.xz-center;float a=dot(rd.xz,rd.xz),b=dot(v,rd.xz);
   float discriminant=b*b-a*(dot(v,v)-.24*.24);
   if(discriminant>0.){
     float tc=(-b-sqrt(discriminant))/a;vec3 pc=ro+rd*tc;
     if(tc>0.&&tc<t&&pc.y>0.&&pc.y<6.3){
       vec3 normal=normalize(vec3(pc.x-center.x,0.,pc.z-center.y));
       float theta=atan(normal.z,normal.x);
       float flute=.72+.28*cos(theta*18.);
       float key=max(dot(normal,normalize(vec3(-center.x,.8,2.))),0.);
       float collar=2.-smoothstep(.04,.065,abs(pc.y-.85))-smoothstep(.04,.065,abs(pc.y-5.7));
       col=neutral*(.65+key*2.4)*flute*(1.+collar*.4);
       col+=mix(uColours[0],uColours[1],float(side))*(.006+uMusic.w*.16)*key;
       col*=smoothstep(0.,.23,pc.y)*.45+.55;
     }
   }
 }
 col+=uColours[0]*.002;
 o=vec4(col,1.);
}`;
// Half-resolution volumetrics are filtered separately: stochastic integration
// stays soft without blurring the architectural detail or the glass.
var FS_VOLUME = '#version 300 es\nprecision highp float;\nin vec2 vUv;out vec4 o;\n'+SCENE_COMMON+`
void main(){
 vec3 ro=eye(),rd=ray(vUv);float t=-ro.z/rd.z;
 if(rd.y<-.001)t=min(t,-ro.y/rd.y);
 vec3 shafts=vec3(0.);float jitter=hash(gl_FragCoord.xy);vec3 sun=sunSlope();
 for(int i=0;i<24;i++){
   if(float(i)>=uView.w)break;
   float st=t*(float(i)+jitter)/uView.w;vec3 q=ro+rd*st;
   vec2 source=q.xy-sun.xy*q.z;
   float localLanding=exp(-pow(source.x/(2.*spread()),2.));
   shafts+=transmitted(source)*exp(-q.z*.12)*(1.+uLight.x*1.5*localLanding);
 }
 o=vec4(shafts/uView.w*t*(.012+uMusic.x*.125),1.);
}`;
var FS_VOLUME_UP = `#version 300 es
precision highp float;in vec2 vUv;out vec4 o;
uniform sampler2D uVolume;uniform vec2 uPixel;
void main(){vec3 c=texture(uVolume,vUv).rgb*4.;
 c+=texture(uVolume,vUv+uPixel*vec2(1,0)).rgb*2.;c+=texture(uVolume,vUv-uPixel*vec2(1,0)).rgb*2.;
 c+=texture(uVolume,vUv+uPixel*vec2(0,1)).rgb*2.;c+=texture(uVolume,vUv-uPixel*vec2(0,1)).rgb*2.;
 c+=texture(uVolume,vUv+uPixel).rgb;c+=texture(uVolume,vUv-uPixel).rgb;
 c+=texture(uVolume,vUv+uPixel*vec2(1,-1)).rgb;c+=texture(uVolume,vUv-uPixel*vec2(1,-1)).rgb;
 o=vec4(c/16.,1.);}`;
var VS_DUST = '#version 300 es\nprecision highp float;\n'+SCENE_COMMON+`
out vec3 vColor;out float vSoft;
void main(){
 float i=float(gl_VertexID);vec3 p=vec3((hash(vec2(i,1.))-.5)*8.,hash(vec2(i,2.))*5.8,hash(vec2(i,3.))*6.);
 p.y=mod(p.y+uView.y*(.013+hash(vec2(i,4.))*.012),5.8);
 p.x+=sin(uView.y*.15+i)*.045;
 vec3 delta=transpose(basis())*(p-eye());vec2 screen=delta.xy/(-delta.z*.415);screen.x/=uView.x;
 gl_Position=vec4(screen,0.,1.);gl_PointSize=(2.1+hash(vec2(i,5.))*2.8)*uLight.y/720.;
 vColor=transmitted(p.xy-sunSlope().xy*p.z)*(.25+uBeat.z*2.4+uMusic.z*.4);
 vSoft=hash(vec2(i,8.));
}`;
var FS_DUST = `#version 300 es
precision highp float;in vec3 vColor;in float vSoft;out vec4 o;
void main(){float d=length(gl_PointCoord-.5)*2.;float a=exp(-d*d*3.)*(1.-smoothstep(.7,1.,d));o=vec4(vColor*a,1.);}`;
var G = null, generation = -1, failed = false, governor = govNew({budgetMs: 7});
var POST = { exposure: 1.2, bloom: .4, threshold: .65, knee: .5, radius: 1.1, vignette: .44, grain: .011, aberration: 0, saturation: 1.07, time: 0 };
function buildGL(){
  postInit({samples:0,levels:4,depth:false});
  var bake=glProgram(GLSL_FULLSCREEN_VS,FS_BAKE,'pane atlas');
  var atlas=rtNew({hdr:true,depth:false});rtResize(atlas,384,1024);rtBind(atlas);
  gl.useProgram(bake.prog);gl.uniform2fv(bake.u.uSites,siteUniform);glDrawFullscreen();
  gl.bindTexture(gl.TEXTURE_2D,atlas.tex);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.deleteProgram(bake.prog);
  return {atlas:atlas,scene:glProgram(GLSL_FULLSCREEN_VS,FS_SCENE,'chapel'),dust:glProgram(VS_DUST,FS_DUST,'lit dust'),volume:glProgram(GLSL_FULLSCREEN_VS,FS_VOLUME,'sun shafts'),up:glProgram(GLSL_FULLSCREEN_VS,FS_VOLUME_UP,'soft shafts'),air:rtNew({hdr:true,depth:false})};
}
function uniforms(prog){
  var u=prog.u;gl.useProgram(prog.prog);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G.atlas.tex);gl.uniform1i(u.uPanes,0);
  gl.uniform3fv(u.uColours,colours);gl.uniform1fv(u.uBands,bands8);
  gl.uniform4f(u.uMusic,bass.v,mid.v,treble.v,loud.v);
  gl.uniform4f(u.uBeat,sweep,snare.v,hat.v,reduced?1:0);
  gl.uniform4f(u.uView,glW/glH,T,cloudTime,governor.level>1?12:24);
  gl.uniform2f(u.uLight,landing.v,post.scene.h);
}
function drawGL(f,dt){
  if(generation!==glGen){try{G=buildGL();generation=glGen;}catch(e){if(gl.isContextLost())return;failed=true;console.error('stainedglass: '+e.message);return;}}
  govBegin(governor);
  var scale=Math.min(1,1080/glH)*governor.scale;
  postResize(Math.round(glW*scale),Math.round(glH*scale));
  rtResize(G.air,Math.round(post.scene.w*.5),Math.round(post.scene.h*.5));
  gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
  rtBind(G.air);uniforms(G.volume);glDrawFullscreen();
  postBegin();
  uniforms(G.scene);glDrawFullscreen();
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);
  gl.useProgram(G.up.prog);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G.air.tex);
  gl.uniform1i(G.up.u.uVolume,0);gl.uniform2f(G.up.u.uPixel,1.5/G.air.w,1.5/G.air.h);glDrawFullscreen();
  uniforms(G.dust);
  gl.bindVertexArray(glEmptyVao());gl.drawArrays(gl.POINTS,0,governor.level>1?140:300);
  gl.disable(gl.BLEND);POST.time=T;postEnd(POST);govEnd(governor,dt);
}

// Polygon fallback: a jewel triptych with shaped arches, leadwork and light pools.
var fallbackCache={w:0,h:0,a:'',b:'',gradients:[],halo:null};
function archPath(ctx,cx,base,u){
 ctx.beginPath();ctx.moveTo(cx-.72*u,base-u);ctx.lineTo(cx-.72*u,base-4*u);
 ctx.bezierCurveTo(cx-.72*u,base-4.55*u,cx-.34*u,base-5.05*u,cx,base-5.247*u);
 ctx.bezierCurveTo(cx+.34*u,base-5.05*u,cx+.72*u,base-4.55*u,cx+.72*u,base-4*u);
 ctx.lineTo(cx+.72*u,base-u);ctx.closePath();
}
function draw2d(f){
 var ctx=fallbackCtx(f);if(!ctx)return;var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
 var theme=f.theme||empty,A=theme.accent||'#7c8cdc',B=theme.accent2||'#dc7c8c';
 var u=h/6.5,base=h*.93,count=w/h<1.12?1:3;
 ctx.globalAlpha=1;ctx.fillStyle='#080a0e';ctx.fillRect(0,0,w,h);
 if(fallbackCache.w!==w||fallbackCache.h!==h||fallbackCache.a!==A||fallbackCache.b!==B){
  fallbackCache.w=w;fallbackCache.h=h;fallbackCache.a=A;fallbackCache.b=B;
  var halo=ctx.createRadialGradient(w/2,h*.45,0,w/2,h*.45,h*.8);halo.addColorStop(0,A);halo.addColorStop(1,'rgba(0,0,0,0)');fallbackCache.halo=halo;
  for(var j=0;j<26;j++){var grad=ctx.createLinearGradient(0,base-5.5*u,0,base-u);grad.addColorStop(0,j%3?A:B);grad.addColorStop(1,j%3?B:A);fallbackCache.gradients[j]=grad;}
 }
 ctx.globalAlpha=.08+loud.v*.12;ctx.fillStyle=fallbackCache.halo;ctx.fillRect(0,0,w,h);ctx.globalAlpha=1;
 for(var wi=0;wi<count;wi++){
  var ix=count===1?0:wi-1,cx=w/2+ix*2.25*u,by=base-(ix===0?.3*u:0);
  // Coloured translucent light wedge and pool under each window.
  ctx.globalAlpha=(.025+bass.v*.12)*(1+landing.v*(ix===0?1:.2));ctx.fillStyle=wi%2?A:B;
  ctx.beginPath();ctx.moveTo(cx-.7*u,by-4*u);ctx.lineTo(cx+.7*u,by-4*u);ctx.lineTo(cx+2.0*u,h);ctx.lineTo(cx-.3*u,h);ctx.closePath();ctx.fill();
  ctx.save();archPath(ctx,cx,by,u);ctx.strokeStyle='#45464a';ctx.lineWidth=u*.18;ctx.globalAlpha=.6;ctx.stroke();ctx.strokeStyle='#16181d';ctx.lineWidth=u*.09;ctx.globalAlpha=1;ctx.stroke();ctx.clip();
  for(var i=0;i<26;i++){
   var p=cells[i];ctx.beginPath();for(var k=0;k<p.length;k++){var x=cx+p[k][0]*u,y=by-p[k][1]*u;if(k===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}ctx.closePath();
   var d=(sites[i][0]+ix*2.25)/7+.5-sweep;
   ctx.globalAlpha=Math.min(.95,.16+bands8[i%8]*.75+Math.exp(-d*d/0.04)*.22);
   ctx.fillStyle=fallbackCache.gradients[i];ctx.fill();ctx.globalAlpha=1;ctx.strokeStyle='#0a0b10';ctx.lineWidth=Math.max(1.1,u*.017);ctx.stroke();
  }
  ctx.strokeStyle='#10131a';ctx.lineWidth=u*.025;
  for(var r=0;r<2;r++){ctx.beginPath();ctx.arc(cx,by-4.16*u,(r?.13:.46)*u,0,Math.PI*2);ctx.stroke();}
  ctx.restore();
 }
 ctx.globalAlpha=1;
}
viz.on('frame',function(f){
 if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=1/60;else dt=Math.min(dt,.25);
 stepAudio(f,dt);themeColours(f.theme);
 if(!(f.size.width>0&&f.size.height>0))return;
 if(gl&&!failed){if(glFrame())drawGL(f,dt);if(!failed)return;}
 draw2d(f);
});
