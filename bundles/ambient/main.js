// Ambient: suspended molten glass.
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

// ── Ambient ─────────────────────────────────────────────────────────────────
// Four drops of molten glass float over dark, still water in a misty room.
// They are one signed-distance surface (so they neck and merge), each lit from
// a glowing core, and every ray is refracted into the glass, integrated through
// the dye inside it, and bent again on the way out to the mist behind. The
// water mirrors them with a second march. All audio and motion state is shared
// with the Canvas 2D fallback.
var FS_AMBIENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform vec4 uDrops[4];    // xyz centre, w radius
uniform vec3 uColors[4];
uniform vec4 uEnergy;      // inner light of each drop, one spectrum band each
uniform vec4 uAudio;       // bass, mid, treble, level
uniform vec4 uP;           // time, half width, half height, pixel size at z = 0
uniform vec4 uCam;         // camera x, y, distance, water height
uniform vec4 uM;           // merge radius, kick front 0..1.3, kick amount, dolly z
uniform vec4 uRings[3];    // x, z, radius, amount: ripples on the water
uniform sampler2D uSpec;
uniform int uSteps;

float hash1(float n){ return fract(sin(n * 91.17) * 43758.5453); }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }

float drop(vec3 p, vec4 D, float id){
  vec3 q = p - D.xyz;
  float s = 0.07 * sin(uP.x * 0.31 + id * 2.1) + 0.05 * uAudio.x * sin(uP.x * 0.8 + id);
  q.y *= 1.0 + s; q.x *= 1.0 - s * 0.7;
  return length(q) - D.w;
}
float field(vec3 p){
  float k = uM.x;
  float d = drop(p, uDrops[0], 0.0);
  d = smin(d, drop(p, uDrops[1], 1.0), k);
  d = smin(d, drop(p, uDrops[2], 2.0), k);
  d = smin(d, drop(p, uDrops[3], 3.0), k);
  vec3 w = p * 1.55 + vec3(uP.x * 0.17, -uP.x * 0.13, uP.x * 0.11);
  return d + 0.045 * sin(w.x + 1.3 * sin(w.z)) * sin(w.y + 0.8 * sin(w.x)) * sin(w.z + 1.0);
}
vec3 normalAt(vec3 p){
  const vec2 e = vec2(0.006, -0.006);
  return normalize(e.xyy * field(p + e.xyy) + e.yyx * field(p + e.yyx) + e.yxy * field(p + e.yxy) + e.xxx * field(p + e.xxx));
}

// Where the ray enters the padded bounding spheres: most of the frame is empty
// mist and never marches at all.
vec2 bounds(vec3 ro, vec3 rd){
  vec2 r = vec2(1e5, -1e5);
  for (int i = 0; i < 4; i++) {
    vec3 oc = ro - uDrops[i].xyz;
    float R = uDrops[i].w * 1.08 + 0.32, b = dot(oc, rd), h = b * b - dot(oc, oc) + R * R;
    if (h > 0.0) { h = sqrt(h); r.x = min(r.x, -b - h); r.y = max(r.y, -b + h); }
  }
  r.x = max(r.x, 0.0);
  return r;
}
// Returns the surface distance in x and anti-aliased coverage in y.
vec2 march(vec3 ro, vec3 rd, float px){
  vec2 b = bounds(ro, rd);
  if (b.y <= b.x) return vec2(0.0);
  float t = b.x, near = 1e5, nt = t;
  for (int i = 0; i < uSteps; i++) {
    float d = field(ro + rd * t);
    if (d < near) { near = d; nt = t; }
    if (d < 0.002 || t > b.y) break;
    t += max(d * 0.93, 0.004);
  }
  return vec2(nt, 1.0 - smoothstep(0.002, px * 1.5, near));
}

// The far end of the room: two-colour mist that is brightest at the waterline,
// and a shoreline of out-of-focus lights, one slice of the spectrum each.
vec3 room(vec3 rd){
  float inv = 1.0 / max(abs(rd.z), 0.25);
  float x = rd.x * inv * uCam.z / uP.y, e = rd.y * inv;
  float side = smoothstep(-1.1, 1.1, x);
  vec3 tint = mix(uColors[0], uColors[1], side);
  float band = exp(-abs(e) * 13.0), high = exp(-abs(e) * 3.2);
  float drift = 0.75 + 0.25 * sin(x * 3.1 + uP.x * 0.05 + 2.0 * sin(e * 9.0 - uP.x * 0.04));
  vec3 c = tint * (0.006 + 0.026 * high * drift + 0.085 * band * drift) * (0.65 + 0.55 * uAudio.w);
  if (e > -0.08 && e < 0.24) {
    float unit = uP.y / uCam.z;
    for (int L = 0; L < 2; L++) {
      float fl = float(L), w = 0.115 + 0.05 * fl;
      float u = x * unit / w + fl * 0.5 + 40.0, id = floor(u);
      float h1 = hash1(id + fl * 57.0), h2 = hash1(id * 1.7 + 9.0 + fl * 31.0);
      float r = w * (0.10 + 0.17 * h2 * h2);
      vec2 q = vec2((fract(u) - 0.5) * w + (h1 - 0.5) * (w - 2.0 * r) * 0.9, e - 0.006 - 0.10 * h1 * h1 - r * 0.9);
      float d = length(q) / r;
      float s = texture(uSpec, vec2(clamp(((id - 40.0) * w / unit) * 0.5 + 0.5, 0.02, 0.98), 0.5)).r;
      float disc = smoothstep(1.0, 0.82, d) * (0.55 + 0.45 * smoothstep(0.4, 0.95, d));
      vec3 hue = mix(uColors[int(mod(id, 4.0))], tint, 0.35);
      c += hue * disc * (0.05 + 0.62 * s * s) * (0.35 + 0.65 * h2);
    }
  }
  return c;
}
// Light the drops spill into the haze around them.
vec3 halo(vec3 ro, vec3 rd){
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 oc = uDrops[i].xyz - ro;
    float a = max(dot(oc, rd), 0.0), r2 = uDrops[i].w * uDrops[i].w;
    float d2 = dot(oc, oc) - a * a;
    c += uColors[i] * uEnergy[i] * (0.085 * exp(-d2 / (r2 * 2.0)) + 0.014 / (1.0 + d2 * d2 / (r2 * r2 * 9.0)));
  }
  return c;
}

vec3 glass(vec3 p, vec3 rd, float mirror){
  vec3 n = normalAt(p);
  float cosi = clamp(-dot(n, rd), 0.0, 1.0);
  float fres = 0.035 + 0.965 * pow(1.0 - cosi, 5.0);
  vec3 in1 = refract(rd, n, 0.74);

  // Which drop are we in? Sets the length of the path through the glass.
  float rad = 0.0, sw = 0.0, best = 0.0; vec4 home = uDrops[0]; float homeId = 0.0;
  for (int i = 0; i < 4; i++) {
    float w = exp(-4.0 * max(length(p - uDrops[i].xyz) - uDrops[i].w, 0.0));
    rad += uDrops[i].w * w; sw += w;
    if (w > best) { best = w; home = uDrops[i]; homeId = float(i); }
  }
  rad /= sw;
  float chord = 2.0 * rad * max(-dot(in1, n), 0.12) * 1.04;
  const int N = 10;
  float ds = chord / float(N);
  vec3 light = vec3(0.0), trans = vec3(1.0);
  float T = uP.x;
  for (int s = 0; s < N; s++) {
    vec3 q = p + in1 * ds * (float(s) + 0.5);
    vec3 dye = vec3(0.0); float sum = 1e-4, core = 0.0, shell = 0.0;
    for (int i = 0; i < 4; i++) {
      vec3 v = q - uDrops[i].xyz;
      float d = length(v) / uDrops[i].w;
      float w = exp(-3.2 * d * d);
      dye += uColors[i] * w; sum += w;
      core += uEnergy[i] * exp(-d * d * 7.5);
      float f = (d - uM.y) * 4.5;
      shell += exp(-f * f) * (i == 0 ? 1.0 : 0.6);
    }
    dye /= sum;
    float g = dot(dye, vec3(0.2126, 0.7152, 0.0722));
    dye = max(mix(vec3(g), dye, 0.80 + 1.0 * uAudio.y), 0.0);
    // Slow folded veils of dye: two warps, then thin sheets where a sine crosses zero.
    vec3 m = q * (1.75 / rad) + vec3(0.0, -T * 0.11, 0.0);
    m += 0.75 * sin(m.yzx * 1.6 + vec3(T * 0.13, 1.7, -T * 0.09));
    m += 0.38 * sin(m.zxy * 2.9 + vec3(2.1, T * 0.12, 0.4));
    float veil = 1.0 - abs(sin(m.x * 1.35 + m.y * 0.9));
    veil *= veil; veil *= veil;
    float fine = 0.5 + 0.5 * sin(m.z * 7.0 + m.x * 4.0 + T * 0.7);
    float lit = 0.12 + core * 2.6;
    vec3 em = dye * (lit * (0.26 + 2.1 * veil) + veil * fine * fine * uAudio.z * 1.5);
    em += (dye + 0.05) * core * core * 1.25;
    em += dye * shell * uM.z * (0.75 + veil * 4.2);
    float step1 = ds / rad;
    light += trans * em * step1;
    trans *= exp(-(vec3(0.42) + 0.75 * (1.0 - dye) + veil * 0.7) * step1);
  }

  // A few bubbles trapped in the glass, rising slowly, that glint with the treble.
  float beads = 0.0;
  if (mirror < 0.5) for (int i = 0; i < 9; i++) {
    float h = hash1(float(i) + homeId * 13.0), h2 = hash1(float(i) * 3.1 + homeId * 7.0 + 2.0);
    float up = fract(h + T * (0.010 + 0.014 * h2)), wide = sqrt(max(1.0 - (up * 1.7 - 0.85) * (up * 1.7 - 0.85), 0.0));
    float a = h2 * 6.283 + T * 0.09 * (h - 0.5);
    vec3 b = home.xyz + home.w * vec3(cos(a) * wide * 0.72 * h, up * 1.7 - 0.85, sin(a) * wide * 0.72 * h) - p;
    float s = home.w * (0.012 + 0.030 * h * h2 + 0.006 * h), along = dot(b, in1);
    float d = length(b - in1 * along) / s, aa = max(uP.w * 1.4 / s, 0.12);
    float ring = smoothstep(1.0 + aa, 1.0, d) * (0.18 + 0.82 * smoothstep(0.45, 0.95, d));
    float spot = smoothstep(0.45, 0.1, length((b - in1 * along).xy / s - vec2(0.35, -0.4)));
    beads += (ring * 0.55 + spot * ring * 2.0) * smoothstep(0.0, 0.15, up) * smoothstep(1.0, 0.85, up);
  }

  // Out of the back of the drop, bent once more, into the mist and the lights.
  vec3 q = p + in1 * chord;
  vec3 n2 = -normalAt(q);
  vec3 out1 = refract(in1, n2, 1.35);
  if (dot(out1, out1) < 0.01) out1 = reflect(in1, n2);
  vec3 c = light + trans * room(out1) * 1.7;

  // Neighbours light each other's skins.
  vec3 skin = vec3(0.0); vec3 own = vec3(0.0); float ws = 1e-4;
  for (int i = 0; i < 4; i++) {
    vec3 L = uDrops[i].xyz - p; float d = length(L), w = exp(-3.0 * max(d - uDrops[i].w, 0.0));
    skin += uColors[i] * uEnergy[i] * max(dot(n, L / d) * 0.8 + 0.2, 0.0) * uDrops[i].w * uDrops[i].w / (d * d);
    own += uColors[i] * w; ws += w;
  }
  own /= ws;
  c += (own + 0.12) * beads * (0.13 + 0.26 * uAudio.w + 0.95 * uAudio.z);
  c += skin * own * 0.55;

  // Reflections: a tall window, a small fill, a floor bounce and the room.
  vec3 r = reflect(rd, n);
  vec3 kd = normalize(vec3(-0.55, 0.72, 0.62));
  vec3 kx = normalize(cross(vec3(0.0, 1.0, 0.0), kd)), ky = cross(kd, kx);
  float kz = dot(r, kd);
  vec2 k = vec2(dot(r, kx), dot(r, ky)) / max(kz, 0.05);
  float win = kz > 0.0 ? smoothstep(1.0, 0.25, length(vec2(k.x * 4.4 + k.y * 0.5, k.y * 1.9))) : 0.0;
  win *= win * (0.7 + 0.3 * smoothstep(-0.4, 0.4, k.y));
  float fill = pow(max(dot(r, normalize(vec3(0.75, 0.1, 0.65))), 0.0), 60.0);
  float bounce = smoothstep(0.1, -0.9, r.y);
  vec3 pale = own * 0.55 + 0.32;
  c += pale * (win * 0.62 + fill * 0.22) * (0.75 + 0.35 * uAudio.w);
  c += own * bounce * (0.05 + 0.09 * uAudio.w);
  float rim = pow(1.0 - cosi, 3.0) * (0.25 + 0.95 * smoothstep(-0.5, 0.9, dot(n, normalize(vec3(-0.5, 0.75, 0.2)))) + 0.35 * smoothstep(0.2, 1.0, -n.y));
  rim *= 1.0 - mirror; fres *= 1.0 - 0.85 * mirror;
  c += (room(r) * 1.6 + own * (0.12 + 0.28 * uAudio.w)) * fres;
  c += own * rim * (0.10 + 0.22 * uAudio.w);
  return c;
}

void main(){
  vec2 q = (vUv - 0.5) * 2.0 * uP.yz;
  vec3 ro = vec3(uCam.x, uCam.y, uCam.z);
  vec3 rd = normalize(vec3(q.x, q.y, 0.0) - ro);
  float px = uP.w;

  vec2 hit = march(ro, rd, px);
  vec3 at = ro + rd * hit.x, dir = rd, under, gain = vec3(1.0), over = vec3(0.0);
  float cov = hit.y, mirrored = 0.0;

  float tw = rd.y < -0.0005 ? (uCam.w - ro.y) / rd.y : 1e5;
  float fog = 1.0 - exp(-max(tw - 13.0, 0.0) * 0.038); fog = smoothstep(0.0, 1.0, fog);
  if (fog > 0.995) {
    under = room(rd) + halo(ro, rd);
  } else {
    // Black water: slow swell, ripples from the snare, a mirror with mist on it.
    vec3 w = ro + rd * tw;
    float T = uP.x, soft = exp(-tw * 0.025);
    vec2 g = vec2(0.010 * cos(w.x * 1.3 + w.z * 0.7 + T * 0.35) + 0.007 * cos(w.x * 3.7 - w.z * 2.1 - T * 0.5),
                  0.018 * cos(w.z * 2.3 + sin(w.x * 0.9 + T * 0.2) + T * 0.4) + 0.012 * cos(w.z * 6.1 + w.x * 1.7 - T * 0.6));
    float crest = 0.0;
    for (int i = 0; i < 3; i++) {
      vec2 v = w.xz - uRings[i].xy; float d = length(v) + 1e-3, f = d - uRings[i].z;
      float e = exp(-f * f * 5.0) * uRings[i].w;
      g += v / d * e * cos(f * 9.0) * 0.10; crest += e * (0.5 + 0.5 * cos(f * 9.0));
    }
    vec3 wn = normalize(vec3(-g.x * soft, 1.0, -g.y * soft));
    vec3 rr = reflect(rd, wn); rr.y = max(rr.y, 0.004); rr = normalize(rr);
    float F = 0.30 + 0.65 * pow(1.0 - max(-dot(rd, wn), 0.0), 4.0);
    // Mist lying on the water, lit from above by each drop.
    vec3 pool = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec3 L = uDrops[i].xyz - w; float r2 = uDrops[i].w * uDrops[i].w, d2 = dot(L.xz, L.xz) + L.y * L.y * 0.6;
      pool += uColors[i] * uEnergy[i] * r2 / (r2 * 0.8 + d2 * d2 * 0.42);
    }
    vec2 mp = w.xz * vec2(0.55, 0.9) + vec2(T * 0.05, T * 0.02);
    float wisps = 0.5 + 0.5 * sin(mp.x * 2.0 + 1.6 * sin(mp.y * 1.7 + 0.8 * sin(mp.x * 1.3)));
    vec3 haze = room(vec3(rd.x, -0.081 * abs(rd.z), rd.z)) * 2.4 + halo(ro, rd);
    over = pool * (0.05 + 0.08 * wisps + 0.5 * crest) * (1.0 - fog) + haze * (0.04 * wisps * (1.0 - fog));
    under = mix((room(rr) + halo(w, rr)) * F, room(rd) + halo(ro, rd), fog);
    if (cov < 0.02) {
      vec2 h2 = march(w, rr, px * 7.0);
      cov = h2.y; mirrored = 1.0; at = w + rr * h2.x; dir = rr; gain = vec3(F * (1.0 - fog));
    } else { under += over; over = vec3(0.0); }
  }
  vec3 c = under;
  if (cov > 0.0) c = mix(under, glass(at, dir, mirrored) * gain, cov);
  o = vec4(max(c + over, 0.0), 1.0);
}`;

// Dust in the air: points at real depths through the same camera, small and
// crisp near the plane of focus, wide and faint away from it.
var MOTES = [320, 260, 200, 140, 90];
var VS_MOTES = `#version 300 es
precision highp float;
uniform vec4 uDrops[4];
uniform vec3 uColors[4];
uniform vec4 uP, uCam, uM;
uniform vec4 uAudio;
uniform vec4 uEnergy;
uniform vec2 uHat;         // twinkle, target height in pixels
out vec4 vCol;
float hash(float n){ return fract(sin(n * 127.1) * 43758.5453); }
void main(){
  float id = float(gl_VertexID), a = hash(id + 1.0), b = hash(id + 39.0), z = hash(id + 95.0);
  float T = uP.x, depth = mix(-7.0, 6.5, z), k = (uCam.z - depth) / uCam.z;
  vec3 p = vec3((fract(a + T * 0.0016 * (0.4 + b)) * 2.0 - 1.0) * uP.y * 1.1 * k,
                (fract(b + T * 0.0030 * (0.3 + a)) * 2.0 - 1.0) * uP.z * 1.1 * k, depth);
  p.x += 0.22 * sin(T * 0.21 + id); p.y += 0.16 * sin(T * 0.17 + id * 1.7);
  vec3 ro = vec3(uCam.x, uCam.y, uCam.z);
  float s = uCam.z / (uCam.z - p.z);
  vec2 q = ro.xy + (p.xy - ro.xy) * s;
  gl_Position = vec4(q / uP.yz, 0.0, 1.0);
  float blur = abs(p.z - 1.0) * 0.011, unit = uHat.y / (2.0 * uP.z);
  float size = (0.014 + 0.016 * hash(id + 7.0)) * s + blur * s;
  gl_PointSize = max(size * 2.0 * unit, 1.5);
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 L = uDrops[i].xyz - p; float r2 = uDrops[i].w * uDrops[i].w;
    c += uColors[i] * uEnergy[i] * r2 / (r2 + dot(L, L) * 1.1);
  }
  float edge = smoothstep(0.0, 0.5, p.y - uCam.w);
  float tw = 0.5 + 0.5 * sin(T * 1.9 + id * 2.4); tw *= tw; tw *= tw;
  float area = 0.020 / (0.020 + blur);
  vCol = vec4(c * edge * area * area * (0.22 + 0.7 * uAudio.z + 4.0 * uHat.x * tw), smoothstep(0.01, 0.03, blur));
}`;
var FS_MOTES = `#version 300 es
precision highp float;
in vec4 vCol; out vec4 o;
void main(){
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float dot1 = exp(-r * r * 5.0), disc = smoothstep(1.0, 0.8, r) * 0.55;
  o = vec4(vCol.rgb * mix(dot1, disc, vCol.a) * step(r, 1.0), 1.0);
}`;

var bass = envNew(0.12, 0.60), mids = envNew(0.20, 0.80), treble = envNew(0.10, 0.50), level = envNew(0.5, 2.0);
var hat = envNew(0.03, 0.30), kickBeat = beatNew(0.26), snareBeat = beatNew(0.26);
var drops = new Float32Array(16), colors = new Float32Array(12), energy = new Float32Array(4), bandV = new Float32Array(4);
var rings = new Float32Array(12), ringN = 0;
var view = { hw: 5, hh: 3, dist: 14, camX: 0, camY: 0.3, water: -1.4, k: 0.6 };
var pulse = { age: 9, amt: 0, front: 0, v: 0 };
var BAND_FROM = [0, 8, 24, 44, 64], BAND_GAIN = [1.0, 1.1, 1.35, 1.6];
var ENERGY_ATTACK = 0.10, ENERGY_RELEASE = 0.55;
var target = [new Float32Array(3), new Float32Array(3), new Float32Array(3), new Float32Array(3)];
var css = ['#999', '#999', '#999', '#999'], cssKey = -1;
var clock = 0, G = null, builtGen = -1, glFailed = false, themeReady = false;
var gov = govNew({ budgetMs: 7, steps: [1, 0.86, 0.74, 0.62, 0.5] }), STEPS = [36, 32, 28, 26, 24];
var POST = { exposure: 1, bloom: 0.8, threshold: 0.55, knee: 0.45, radius: 1.3, vignette: 0.42, grain: 0.012, aberration: 0, saturation: 1, time: 0 };

// Turn a colour around the grey axis: how a palette with near-duplicates still
// gives four drops that can be told apart.
function hueTurn(c, angle) {
  var cs = Math.cos(angle), k = (1 - cs) / 3, s = Math.sin(angle) * 0.57735, r = c[0], g = c[1], b = c[2];
  c[0] = Math.max(0, r * (cs + k) + g * (k - s) + b * (k + s));
  c[1] = Math.max(0, r * (k + s) + g * (cs + k) + b * (k - s));
  c[2] = Math.max(0, r * (k - s) + g * (k + s) + b * (cs + k));
}
function alike(a, b) {
  var la = a[0] + a[1] + a[2] + 1e-4, lb = b[0] + b[1] + b[2] + 1e-4;
  return Math.abs(a[0] / la - b[0] / lb) + Math.abs(a[1] / la - b[1] / lb) + Math.abs(a[2] / la - b[2] / lb) < 0.13;
}
function pickColours() {
  target[0].set(colT.accent); target[1].set(colT.accent2); target[2].set(colT.support); target[3].set(colT.highlight);
  for (var i = 0; i < 4; i++) {
    var c = target[i];
    for (var j = 0; j < i; j++) if (alike(c, target[j])) { hueTurn(c, i % 2 ? 0.6 : -0.6); break; }
    var hi = Math.max(c[0], c[1], c[2]), lo = Math.min(c[0], c[1], c[2]);
    if (hi - lo < hi * 0.12) { if (i % 2) { c[0] *= 0.86; c[2] *= 1.10; } else { c[0] *= 1.08; c[2] *= 0.84; } }   // grey: warm and cool whites
    colSat(c, c, 1.12);
    colLift(c, 0.23); colCap(c, 0.50);
  }
}

function stepAudio(f, dt) {
  var b = f.bands || {}, on = f.onset || {}, calm = !!f.reducedMotion, i, j;
  envStep(bass, b.bass || 0, dt); envStep(mids, b.mid || 0, dt); envStep(treble, b.treble || 0, dt);
  envStep(level, f.level || 0, dt); envStep(hat, calm ? 0 : on.hat || 0, dt);
  audSpectrum(f, dt, 0.09, 0.45);
  clock += dt * (0.6 + Math.min(1, level.v * 1.4) * 0.7) * (calm ? 0.5 : 1);

  // A kick is light, not size: it starts in the core and travels to the skin.
  if (beatStep(kickBeat, calm ? 0 : on.kick || 0, dt, 0.3)) { pulse.age = 0; pulse.amt = 0.45 + 0.55 * kickBeat.strength; }
  pulse.age += dt;
  pulse.front = pulse.age / 0.40;
  pulse.v = pulse.amt * (1 - Math.exp(-pulse.age / 0.035)) * Math.exp(-pulse.age / 0.24);

  // A snare drops a ring on the water under one drop after another.
  if (beatStep(snareBeat, calm ? 0 : on.snare || 0, dt, 0.3)) {
    var r = (ringN % 3) * 4, d = (ringN % 4) * 4;
    rings[r] = drops[d]; rings[r + 1] = drops[d + 2]; rings[r + 2] = 0.25; rings[r + 3] = 0.35 + 0.65 * snareBeat.strength;
    ringN++;
  }
  for (i = 0; i < 12; i += 4) { rings[i + 2] += dt * 2.1; rings[i + 3] *= Math.exp(-dt / 0.85); }

  for (i = 0; i < 4; i++) {
    var sum = 0; for (j = BAND_FROM[i]; j < BAND_FROM[i + 1]; j++) sum += audSpec[j];
    sum = Math.min(1, sum / (BAND_FROM[i + 1] - BAND_FROM[i]) * BAND_GAIN[i]);
    bandV[i] += (sum - bandV[i]) * expK(dt, sum > bandV[i] ? ENERGY_ATTACK : ENERGY_RELEASE);
    energy[i] = 0.33 + 0.05 * Math.sin(clock * 0.35 + i * 1.9) + bandV[i] * 1.15 + level.v * 0.35 + pulse.v * (i ? 0.22 : 0.4);
  }

  colTheme(f.theme);
  if (colT.changed) pickColours();
  var key = 0;
  for (i = 0; i < 4; i++) for (j = 0; j < 3; j++) {
    var n = i * 3 + j;
    colors[n] = themeReady ? colors[n] + (target[i][j] - colors[n]) * expK(dt, 0.6) : target[i][j];
    key = (key * 31 + Math.round(colors[n] * 255)) % 1000003;
  }
  themeReady = true;
  if (key !== cssKey && (!gl || glFailed)) {
    cssKey = key;
    for (i = 0; i < 4; i++) css[i] = 'rgb(' + css8(colors[i * 3]) + ',' + css8(colors[i * 3 + 1]) + ',' + css8(colors[i * 3 + 2]) + ')';
  }
}
function css8(v) { return Math.round(Math.pow(Math.min(1, v), 1 / 2.2) * 255); }

// The world is measured from the short side of the tile (2.9 units from centre
// to edge), and the drops' paths stretch along the long side.
function layout(aspect) {
  var tall = aspect < 1, wide = clamp01((aspect - 1.4) / 1.4), i;
  view.hw = tall ? 2.9 : 2.9 * aspect;
  view.hh = tall ? 2.9 / aspect : 2.9;
  view.dist = Math.max(14, view.hw * 1.6);
  view.water = tall ? -view.hh * 0.50 : -1.12;
  view.camY = view.water + 1.45;
  view.camX = 0.7 * Math.sin(clock * 0.105);
  var swell = 1 + bass.v * 0.24, base = tall ? 1.02 : 1.02 + 0.22 * wide;
  view.k = base * (0.42 + 0.50 * bass.v);
  var lane = tall ? (view.hh - view.water - 2.75) / 3.0 : Math.min(view.hw * 0.40, base * 3.2);
  for (i = 0; i < 4; i++) {
    var way = i % 2 ? -1 : 1, o = i * 4;
    // Neighbours swing toward and away from each other, so pairs keep meeting and parting.
    var along = (i - 1.5) * lane + way * lane * 0.27 * Math.sin(clock * (0.118 + 0.013 * i) + 0.4 + i * 1.75);
    var cross = Math.sin(clock * (0.093 + 0.017 * i) + i * 2.4 + 0.7);
    if (tall) {
      drops[o] = cross * 0.95;
      drops[o + 1] = view.water + 1.55 + (along + 1.5 * lane) * 0.97;
    } else {
      drops[o] = along;
      drops[o + 1] = 0.72 + cross * (0.62 - 0.14 * wide);
    }
    drops[o + 2] = 0.75 * Math.sin(clock * (0.081 + 0.011 * i) + i * 1.3);
    drops[o + 3] = base * (1.04 - i * 0.125) * swell;
    drops[o + 1] = Math.max(drops[o + 1], view.water + drops[o + 3] * 1.06 + 0.14);   // never touches the water
  }
}
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  var spec = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, spec);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, 64, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return { scene: glProgram(GLSL_FULLSCREEN_VS, FS_AMBIENT, 'ambient glass'), motes: glProgram(VS_MOTES, FS_MOTES, 'ambient motes'), spec: spec };
}
var specBytes = new Uint8Array(64);
function setShared(u) {
  gl.uniform4fv(u.uDrops, drops); gl.uniform3fv(u.uColors, colors); gl.uniform4fv(u.uEnergy, energy);
  gl.uniform4f(u.uAudio, bass.v, mids.v, treble.v, Math.min(1, level.v * 1.4));
  gl.uniform4f(u.uP, clock, view.hw, view.hh, 2 * view.hh / post.scene.h);
  gl.uniform4f(u.uCam, view.camX, view.camY, view.dist, view.water);
}
function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; cssKey = -1; console.error('ambient: ' + e.message); return; }
  }
  govBegin(gov);
  var scale = Math.min(0.7, 800 / Math.min(glW, glH), 1600 / Math.max(glW, glH)) * gov.scale;
  if (Math.min(glW, glH) < 500) scale = gov.scale;
  postResize(Math.round(glW * scale), Math.round(glH * scale));
  postBegin();
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  for (var i = 0; i < 64; i++) specBytes[i] = Math.max(0, Math.min(255, audSpec[i] * 255));
  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindTexture(gl.TEXTURE_2D, G.spec);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.RED, gl.UNSIGNED_BYTE, specBytes);

  var u = G.scene.u;
  gl.useProgram(G.scene.prog);
  setShared(u);
  gl.uniform1i(u.uSpec, 0); gl.uniform1i(u.uSteps, STEPS[gov.level]);
  gl.uniform4f(u.uM, view.k, pulse.front, pulse.v, 0);
  gl.uniform4fv(u.uRings, rings);
  glDrawFullscreen();

  u = G.motes.u;
  gl.useProgram(G.motes.prog);
  setShared(u);
  gl.uniform2f(u.uHat, hat.v, post.scene.h);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.POINTS, 0, MOTES[gov.level]);
  gl.disable(gl.BLEND);

  POST.time = clock; POST.exposure = 1.0 + Math.min(1, level.v * 1.4) * 0.22;
  postEnd(POST);
  govEnd(gov, dt);
}

// Canvas 2D: the same four drops over the same water, as shaded discs.
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, unit = h / (2 * view.hh), i, pass;
  var horizon = h * 0.5 - view.camY * unit, water = h * 0.5 - view.water * unit;
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#07090c'; ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  var mist = ctx.createLinearGradient(0, horizon - h * 0.35, 0, horizon + h * 0.3);
  mist.addColorStop(0, 'transparent'); mist.addColorStop(0.54, css[0]); mist.addColorStop(1, 'transparent');
  ctx.globalAlpha = 0.10 + level.v * 0.10; ctx.fillStyle = mist; ctx.fillRect(0, 0, w, h);
  for (i = 0; i < 4; i++) {                              // halo in the air, pool on the water
    var x = w * 0.5 + drops[i * 4] * unit, y = h * 0.5 - drops[i * 4 + 1] * unit, r = drops[i * 4 + 3] * unit, e = Math.min(1, energy[i]);
    var g = ctx.createRadialGradient(x, y, r * 0.5, x, y, r * 2.5);
    g.addColorStop(0, css[i]); g.addColorStop(1, 'transparent');
    ctx.globalAlpha = 0.12 + 0.26 * e; ctx.fillStyle = g;
    ctx.fillRect(x - r * 2.5, y - r * 2.5, r * 5, r * 5);
    ctx.save(); ctx.translate(0, water); ctx.scale(1, 0.16); ctx.translate(0, -y);
    ctx.fillRect(x - r * 2.5, y - r * 2.5, r * 5, r * 5); ctx.restore();
  }
  for (pass = 0; pass < 2; pass++) {                     // mirror image first, then the drops
    for (i = 3; i >= 0; i--) {
      var px = w * 0.5 + drops[i * 4] * unit, py = h * 0.5 - drops[i * 4 + 1] * unit, pr = drops[i * 4 + 3] * unit, en = Math.min(1, energy[i]);
      if (!pass) py = 2 * water - py;
      ctx.globalCompositeOperation = 'source-over';
      var b = ctx.createRadialGradient(px, py, pr * 0.05, px, py, pr);
      b.addColorStop(0, css[i]); b.addColorStop(0.75, '#10141b'); b.addColorStop(0.94, css[i]); b.addColorStop(1, 'transparent');
      ctx.globalAlpha = (pass ? 0.92 : 0.22) * (0.55 + 0.45 * mids.v + 0.2 * en);
      if (ctx.globalAlpha > 1) ctx.globalAlpha = 1;
      ctx.fillStyle = b; ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      var core = ctx.createRadialGradient(px, py, 0, px, py, pr * 0.85);
      core.addColorStop(0, '#ffffff'); core.addColorStop(0.18, css[i]); core.addColorStop(1, 'transparent');
      ctx.globalAlpha = (pass ? 0.8 : 0.25) * en; ctx.fillStyle = core;
      ctx.beginPath(); ctx.arc(px, py, pr * 0.85, 0, Math.PI * 2); ctx.fill();
      if (pass) {
        ctx.globalAlpha = 0.3; ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.ellipse(px - pr * 0.42, py - pr * 0.52, pr * 0.20, pr * 0.09, -0.7, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 1 / 60; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (!(f.size.width > 0 && f.size.height > 0)) return;
  layout(f.size.width / f.size.height);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
