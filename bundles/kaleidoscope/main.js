// Kaleidoscope: cut-glass gems tumbling at the far end of a mirrored tube.
//
// Two stages. First the OBJECT CHAMBER: real 3D glass models (diamonds,
// brilliants, prisms, step-cut stones, drops, stars, beads, rings, slivers) are
// lit and drawn into two small textures, each exactly the size of one mirror
// cell. Then the MIRRORS: every pixel of the tile is folded by reflection into
// that cell, a 30-60-90 triangle. Its reflections cover the whole plane with no
// gaps: twelve wedges round the centre, and further rosettes all around it. The
// fold is done at several depths, so the gems nearest the eye slide over the
// ones behind when the tube turns.
//
// Blocks between "//// KIT:" lines are pasted from docs/viz-kit/kit.js
// (KIT:post has one addition here: optional mipmaps on a render target).
// Original piece (v1): twelve spectrum-scaled diamonds, alternating accent and
// accent2, turning 18 degrees a second, overlaps brightening. All still true.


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

function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

//// KIT:mesh (only the builders used here)
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}

function meshPlatonic(kind) {
  var t = (1 + Math.sqrt(5)) / 2, v, f, i;
  if (kind === 'tetra') {
    v = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
    f = [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];
  } else if (kind === 'cube') {
    v = [];
    for (i = 0; i < 8; i++) v.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
    f = [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]];
  } else if (kind === 'octa') {
    v = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    f = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];
  } else {
    v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
         [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
         [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    if (kind === 'dodeca') {
      // The dual of the icosahedron: one vertex per face, one pentagon per vertex.
      var dv = [], df = [];
      for (i = 0; i < f.length; i++) {
        var A = v[f[i][0]], B = v[f[i][1]], C = v[f[i][2]];
        dv.push([A[0] + B[0] + C[0], A[1] + B[1] + C[1], A[2] + B[2] + C[2]]);
      }
      for (i = 0; i < v.length; i++) {
        var ax = v[i], around = [];
        // any two axes perpendicular to this vertex, to sort its faces by angle
        var ux = ax[1], uy = -ax[0], uz = 0;
        if (Math.abs(ux) + Math.abs(uy) < 1e-6) { ux = 0; uy = ax[2]; uz = -ax[1]; }
        var wx = ax[1] * uz - ax[2] * uy, wy = ax[2] * ux - ax[0] * uz, wz = ax[0] * uy - ax[1] * ux;
        for (var k = 0; k < f.length; k++) {
          if (f[k].indexOf(i) < 0) continue;
          var c = dv[k];
          around.push([k, Math.atan2(c[0] * wx + c[1] * wy + c[2] * wz, c[0] * ux + c[1] * uy + c[2] * uz)]);
        }
        around.sort(function (p, q) { return p[1] - q[1]; });
        df.push(around.map(function (p) { return p[0]; }));
      }
      v = dv; f = df;
    }
  }
  for (i = 0; i < v.length; i++) {
    var l = Math.hypot(v[i][0], v[i][1], v[i][2]);
    v[i] = [v[i][0] / l, v[i][1] / l, v[i][2] / l];
  }
  return { v: v, f: f };
}

function meshFacet(poly, radius) {
  var P = [], N = [], B = [], r = radius || 1, v = poly.v;
  for (var i = 0; i < poly.f.length; i++) {
    var f = poly.f[i], n = f.length, cx = 0, cy = 0, cz = 0, k;
    for (k = 0; k < n; k++) { cx += v[f[k]][0]; cy += v[f[k]][1]; cz += v[f[k]][2]; }
    cx /= n; cy /= n; cz /= n;
    var a = v[f[0]], b = v[f[1]], c = v[f[2]];
    var nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    var ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    var nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    var l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    var flip = nx * cx + ny * cy + nz * cz < 0;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    if (n === 3) {
      var o = flip ? [0, 2, 1] : [0, 1, 2];
      for (k = 0; k < 3; k++) {
        var p = v[f[o[k]]];
        P.push(p[0] * r, p[1] * r, p[2] * r); N.push(nx, ny, nz);
        B.push(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0);
      }
    } else {
      for (k = 0; k < n; k++) {
        var p0 = v[f[k]], p1 = v[f[(k + 1) % n]];
        if (flip) { var sw = p0; p0 = p1; p1 = sw; }
        P.push(cx * r, cy * r, cz * r, p0[0] * r, p0[1] * r, p0[2] * r, p1[0] * r, p1[1] * r, p1[2] * r);
        N.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
        B.push(1, 1, 1, 0, 1, 1, 0, 1, 1); // only .x falls to 0, and only on the outline
      }
    }
  }
  var m = meshMake(P, N, null, null);
  m.bary = new Float32Array(B);
  return m;
}

function meshIcosphere(r, subdiv) {
  var ico = meshPlatonic('icosa'), V = ico.v.slice(), F = ico.f, cache = {}, i;
  function mid(a, b) {
    var key = a < b ? a * 100000 + b : b * 100000 + a;
    if (cache[key] !== undefined) return cache[key];
    var x = V[a][0] + V[b][0], y = V[a][1] + V[b][1], z = V[a][2] + V[b][2], l = Math.hypot(x, y, z);
    V.push([x / l, y / l, z / l]);
    return (cache[key] = V.length - 1);
  }
  for (var s = 0; s < subdiv; s++) {
    var G = [];
    for (i = 0; i < F.length; i++) {
      var a = F[i][0], b = F[i][1], c = F[i][2], ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      G.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    F = G;
  }
  var P = [], N = [], U = [], I = [];
  for (i = 0; i < V.length; i++) {
    P.push(V[i][0] * r, V[i][1] * r, V[i][2] * r); N.push(V[i][0], V[i][1], V[i][2]);
    U.push(Math.atan2(V[i][2], V[i][0]) / (Math.PI * 2) + 0.5, Math.acos(Math.max(-1, Math.min(1, V[i][1]))) / Math.PI);
  }
  for (i = 0; i < F.length; i++) I.push(F[i][0], F[i][1], F[i][2]);
  return meshMake(P, N, U, I);
}

function meshTorus(R, r, segR, segTube) {
  var P = [], N = [], U = [], I = [];
  for (var i = 0; i <= segR; i++) {
    var a = i / segR * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    for (var j = 0; j <= segTube; j++) {
      var b = j / segTube * Math.PI * 2, cb = Math.cos(b), sb = Math.sin(b);
      P.push((R + r * cb) * ca, r * sb, (R + r * cb) * sa);
      N.push(cb * ca, sb, cb * sa);
      U.push(i / segR, j / segTube);
    }
  }
  for (var x = 0; x < segR; x++) for (var y = 0; y < segTube; y++) {
    var p = x * (segTube + 1) + y, q = p + segTube + 1;
    I.push(p, p + 1, q, p + 1, q + 1, q);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}

function meshLathe(profile, segs) {
  var n = profile.length / 2, P = [], N = [], U = [], I = [];
  for (var i = 0; i < n; i++) {
    var a = i > 0 ? i - 1 : i, b = i < n - 1 ? i + 1 : i;
    if (profile[a * 2] === profile[i * 2] && profile[a * 2 + 1] === profile[i * 2 + 1]) a = i;
    if (profile[b * 2] === profile[i * 2] && profile[b * 2 + 1] === profile[i * 2 + 1]) b = i;
    if (a === b) { a = Math.max(0, i - 1); b = Math.min(n - 1, i + 1); }
    var dr = profile[b * 2] - profile[a * 2], dy = profile[b * 2 + 1] - profile[a * 2 + 1], l = Math.hypot(dr, dy) || 1;
    var nr = dy / l, ny = -dr / l, r = profile[i * 2], y = profile[i * 2 + 1];
    for (var j = 0; j <= segs; j++) {
      var ph = j / segs * Math.PI * 2, c = Math.cos(ph), s = Math.sin(ph);
      P.push(r * c, y, r * s); N.push(nr * c, ny, nr * s); U.push(j / segs, i / (n - 1));
    }
  }
  for (var p = 0; p < n - 1; p++) for (var q = 0; q < segs; q++) {
    var v0 = p * (segs + 1) + q, v1 = v0 + segs + 1;
    I.push(v0, v1, v0 + 1, v0 + 1, v1, v1 + 1);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}

function meshFixWinding(mesh) {
  var p = mesh.pos, nm = mesh.nrm, ix = mesh.idx;
  for (var t = 0; t < ix.length; t += 3) {
    var a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    var ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    var vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    var fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    var d = fx * (nm[a] + nm[b] + nm[c]) + fy * (nm[a + 1] + nm[b + 1] + nm[c + 1]) + fz * (nm[a + 2] + nm[b + 2] + nm[c + 2]);
    if (d < 0) { var sw = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = sw; }
  }
  return mesh;
}
//// /KIT:mesh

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
    mips: !!o.mips, samples: Math.min(o.samples | 0, glCaps.maxSamples), gen: -1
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
  gl.texStorage2D(gl.TEXTURE_2D, rt.mips ? 6 : 1, fmt, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, rt.mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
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


// ── State shared by both renderers ───────────────────────────────────
var N = 12;                       // twelve notes, as ever: one per kind of glass
var TAU = Math.PI * 2;
var R30 = Math.PI / 6;
var CELL_X = 0.50, CELL_Y = 0.21; // where the chamber's axis sits in the mirror cell

var envLevel = envNew(0.12, 0.7), envBass = envNew(0.04, 0.32), envMid = envNew(0.06, 0.4), envTreble = envNew(0.03, 0.22);
var kick = beatNew(0.24, 0.16), snare = beatNew(0.26, 0.14), hat = beatNew(0.16, 0.07), idle = idleNew();
var twist = springNew(1.5, 0.34);     // the hand on the tube: a kick jolts it round
var scatter = springNew(1.1, 0.42);   // loose beads: a snare throws them outward
var note = new Float32Array(N);       // smoothed level of each note
var glow = new Float32Array(N);       // the same with the average taken out, so peaks stand out
var S = { time: 0, view: 0.12, spin: 0, tumble: 0, mean: 0, wave: 9, waveAmp: 0, gain: 0.5, hatSeed: 0, reduced: false };

function stepAudio(f, dt) {
  var bands = f.bands || {}, on = f.onset || {}, i;
  S.reduced = !!f.reducedMotion;
  var calm = S.reduced ? 0.45 : 1;
  envStep(envLevel, f.level, dt);
  envStep(envBass, bands.bass, dt);
  envStep(envMid, bands.mid, dt);
  envStep(envTreble, bands.treble, dt);
  beatStep(kick, on.kick, dt, 0.28);
  beatStep(snare, on.snare, dt, 0.24);
  if (beatStep(hat, on.hat, dt, 0.13)) S.hatSeed = (S.hatSeed + 0.381966) % 1;
  idleStep(idle, f.level, dt);

  var bins = viz.bins(N), sum = 0, ka = expK(dt, 0.03), kr = expK(dt, 0.3);
  for (i = 0; i < N; i++) {
    var v = bins[i] || 0;
    if (!(v === v)) v = 0;
    note[i] += (v - note[i]) * (v > note[i] ? ka : kr);
    sum += note[i];
  }
  S.mean = sum / N;
  for (i = 0; i < N; i++) {
    var g = clamp01((note[i] - S.mean * 0.72) * 1.9);
    // In silence a slow light wanders from one kind of glass to the next.
    var w = 0.5 + 0.5 * Math.sin(S.time * 0.5 - i * TAU / N);
    glow[i] = Math.max(g, idle.v * w * w * w * 0.42);
  }

  if (kick.hit) {
    S.wave = 0; S.waveAmp = kick.strength;
    if (!S.reduced) springKick(twist, 0.10 + kick.strength * 0.22);
  }
  if (snare.hit && !S.reduced) springKick(scatter, 0.05 + snare.strength * 0.16);
  springStep(twist, 0, dt);
  springStep(scatter, 0, dt);
  S.wave += dt * 3.4;
  S.waveAmp *= Math.exp(-dt / 0.55);

  S.time += dt * (S.reduced ? 0.6 : 1);
  S.view += dt * calm * 0.045 * (0.7 + envLevel.v * 0.9);
  // The base rate is the original's 18 degrees a second.
  S.spin += dt * calm * R30 * 0.6 * (0.7 + envLevel.v * 0.9);
  S.tumble += dt * calm * (0.32 + envMid.v * 1.5);
  // Wrap each clock where every rate it is multiplied by comes out as a whole
  // number of turns: nothing jumps, and shaders keep their precision for days.
  if (S.time > TAU * 100) S.time -= TAU * 100;
  if (S.view > TAU * 20) S.view -= TAU * 20;
  if (S.spin > TAU * 10) S.spin -= TAU * 10;
  if (S.tumble > TAU * 20) S.tumble -= TAU * 20;
  S.gain = 0.84 + envLevel.v * 0.26;
}

// ── The models ───────────────────────────────────────────────────────
// Rings of points joined by facets: prisms, step cuts and bipyramids. `rings`
// is [radius, z, radius, z, ...]; radius 0 closes that end to a point.
function cutStone(sides, rings, sx, sy, phase) {
  var v = [], f = [], n = rings.length / 2, at = [], i, k;
  for (i = 0; i < n; i++) {
    at.push(v.length);
    var r = rings[i * 2], z = rings[i * 2 + 1];
    if (r === 0) { v.push([0, 0, z]); continue; }
    for (k = 0; k < sides; k++) {
      var a = (k + (phase || 0)) / sides * TAU;
      v.push([Math.cos(a) * r * sx, Math.sin(a) * r * sy, z]);
    }
  }
  function cap(i) { var q = []; for (var k = 0; k < sides; k++) q.push(at[i] + k); f.push(q); }
  for (i = 0; i < n - 1; i++) {
    for (k = 0; k < sides; k++) {
      var k1 = (k + 1) % sides, a0 = at[i], b0 = at[i + 1];
      if (rings[i * 2] === 0) f.push([a0, b0 + k, b0 + k1]);
      else if (rings[i * 2 + 2] === 0) f.push([a0 + k, a0 + k1, b0]);
      else f.push([a0 + k, a0 + k1, b0 + k1, b0 + k]);
    }
  }
  if (rings[0] !== 0) cap(0);
  if (rings[n * 2 - 2] !== 0) cap(n - 1);
  return meshFacet({ v: v, f: f }, 1);
}
// A round brilliant: eight-sided table, a crown of triangles, a pointed base.
function cutBrilliant() {
  var v = [], f = [], i;
  for (i = 0; i < 8; i++) v.push([Math.cos(i / 8 * TAU) * 0.55, Math.sin(i / 8 * TAU) * 0.55, 0.40]);
  for (i = 0; i < 16; i++) v.push([Math.cos(i / 16 * TAU), Math.sin(i / 16 * TAU), 0.06]);
  for (i = 0; i < 8; i++) v.push([Math.cos((i + 0.5) / 8 * TAU) * 0.42, Math.sin((i + 0.5) / 8 * TAU) * 0.42, -0.42]);
  v.push([0, 0, -0.72]);
  f.push([0, 1, 2, 3, 4, 5, 6, 7]);
  for (i = 0; i < 8; i++) {
    var j = (i + 1) % 8, g0 = 8 + i * 2, g1 = 8 + i * 2 + 1, g2 = 8 + (i * 2 + 2) % 16, p = 24 + i, q = 24 + (i + 7) % 8;
    f.push([i, g0, g1], [i, g1, j], [j, g1, g2], [g0, g1, p], [g1, g2, p], [g0, p, q], [p, q, 32]);
  }
  return meshFacet({ v: v, f: f }, 1);
}
function cutStar(points, inner, thick) {
  var v = [[0, 0, thick], [0, 0, -thick]], f = [], n = points * 2, i;
  for (i = 0; i < n; i++) { var r = i % 2 ? inner : 1; v.push([Math.cos(i / n * TAU) * r, Math.sin(i / n * TAU) * r, 0]); }
  for (i = 0; i < n; i++) f.push([0, 2 + i, 2 + (i + 1) % n], [1, 2 + i, 2 + (i + 1) % n]);
  return meshFacet({ v: v, f: f }, 1);
}
function smoothGlass(m) { m.bary = new Float32Array(m.pos.length).fill(1); return m; }   // no facet edges
function blownDrop() {
  var p = [], n = 18, i;
  for (i = 0; i <= n; i++) {
    var t = i / n, a = t * Math.PI;
    p.push(Math.sin(a) * Math.pow(Math.sin(a * 0.5 + 1e-6), 0.0) * (0.62 - 0.40 * t), -Math.cos(a) * 0.95 + 0.1);
  }
  return smoothGlass(meshLathe(p, 26));
}

// Main glass: 24 pieces, two for each of the twelve notes, so one of each pair
// is in view wherever the chamber has turned to. Drawn back to front by kind.
var BIG_KINDS = [['emerald', 4], ['prism', 4], ['brilliant', 5], ['diamond', 6], ['drop', 3], ['star', 3]];
var BIG_ORDER = [0, 7, 3, 10,  5, 2, 9, 0,  4, 11, 1, 6, 8,  1, 3, 5, 7, 9, 11,  2, 6, 10,  4, 8, 0];   // note played by each piece
var SMALL_KINDS = [['ring', 12], ['sliver', 26], ['bead', 38], ['spark', 14]];
var BIG = 25, SMALL = 90;             // the 25th is the hub: a star fixed at the centre of every rosette, on the lowest note

var VS_GEM = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 3) in vec3 aBary;',
  'layout(location = 4) in vec4 aHome;',        // orbit radius, orbit angle, size, note
  'layout(location = 5) in vec4 aAxis;',        // tumble axis, seed
  'layout(location = 6) in vec4 aLook;',        // tint, second tint, blend, brightness
  'uniform vec4 uMove;',                        // chamber angle, tumble, time, zoom
  'uniform vec4 uKick;',                        // scatter, swell base, swell per note, hat flash
  'uniform vec4 uPick;',                        // hat seed, chamber axis x, y, unused
  'uniform float uNote[12];',
  'uniform vec3 uTint[7];',
  'out vec3 vN;',
  'out vec3 vB;',
  'out vec3 vT;',
  'out vec3 vP;',
  'out vec3 vQ;',                               // the turned model, for polish
  'out vec4 vE;',                               // note, hat flash, seed, brightness
  'vec3 turn(vec3 v, vec3 k, float a){ float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }',
  'void main(){',
  '  float seed = aAxis.w, e = uNote[int(aHome.w + 0.5)];',
  '  vec3 k = normalize(aAxis.xyz);',
  '  float a = seed * 6.2831853 + uMove.y * floor(5.0 + 7.0 * fract(seed * 7.31)) * 0.1 + uKick.x * (2.0 + 5.0 * seed);',
  '  float size = aHome.z * (uKick.y + uKick.z * e);',
  '  vec3 p = turn(aPos, k, a);',
  '  vN = turn(aNrm, k, a);',
  '  vP = aPos; vQ = p;',
  '  float orbit = aHome.y + uMove.x + 0.22 * sin(uMove.z * 0.31 + seed * 40.0);',
  '  float rad = aHome.x + 0.05 * sin(uMove.z * 0.23 + seed * 23.0) + uKick.x * (0.25 + 0.9 * fract(seed * 13.7));',
  '  vec2 c = uPick.yz + vec2(cos(orbit), sin(orbit)) * rad;',
  '  if (aHome.x < 0.0) c = vec2(0.0);',           // the hub
  '  vec2 q = (c + p.xy * size) * uMove.w;',
  '  vB = aBary;',
  '  vT = mix(uTint[int(aLook.x + 0.5)], uTint[int(aLook.y + 0.5)], aLook.z);',
  '  float pick = step(0.72, fract(seed * 5.17 + uPick.x));',
  '  vE = vec4(e, pick * uKick.w, seed, aLook.w);',
  // The texture is exactly one mirror cell plus a small margin (see cellUv).
  '  gl_Position = vec4((q.x + 0.06) / 1.12 * 2.0 - 1.0, (q.y + 0.06) / 0.6974 * 2.0 - 1.0, 0.0, 1.0);',
  '}'
].join('\n');

// Glass over a light box. No refraction buffer: each facet bends the view ray
// and looks up a striped light box behind it, so neighbouring facets land on
// bright and dark stripes and flicker as the stone turns, which is what makes
// cut glass read as cut glass.
var FS_GEM = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vN; in vec3 vB; in vec3 vT; in vec3 vP; in vec3 vQ; in vec4 vE;',
  'uniform vec4 uLit;',                         // body, edge, specular, time
  'uniform vec3 uHot;',
  'uniform float uFine;',                       // how finely the light box is striped
  'out vec4 o;',
  'float box(vec2 d, float s){',
  '  float a = 0.5 + 0.5 * sin(d.x * 8.5 + d.y * 3.1 + s * 6.28 + uLit.w * 0.21);',
  '  float b = 0.5 + 0.5 * sin(d.y * 7.3 - d.x * 4.7 + s * 17.0 - uLit.w * 0.17);',
  '  return a * a * (0.35 + 0.65 * b) + 0.30 * b * b * b;',
  '}',
  'void main(){',
  // Hand-polished facets are never quite flat: a slight dome turns each one's
  // reflection into a gradient instead of a solid block.
  '  vec3 n = normalize(normalize(vN) + vQ * 0.24);',
  '  bool front = gl_FrontFacing;',
  '  if (n.z < 0.0) n = -n;',
  '  float e = vE.x;',
  '  vec3 r = refract(vec3(0.0, 0.0, -1.0), n, 0.63);',
  '  float light = box((r.xy * 2.3 + vP.xy * 0.62) * uFine, vE.z);',
  '  light = light * light * 1.25 + light * 0.10;',
  '  float rim = 1.0 - n.z; rim *= rim;',
  // Light that crosses more glass comes out deeper in colour.
  // (d is clamped because MSAA extrapolates bary far below 0 at the rim of tiny facets)
  '  vec3 deep = vT * vT / (max(vT.r, max(vT.g, vT.b)) + 1e-3);',
  '  vec3 body = mix(deep, vT, 0.25 + 0.75 * light) * (0.022 + 1.05 * light) * (0.94 + 0.12 * uFine * sin(vP.x * 9.0 + vP.y * 14.0 + vE.z * 50.0));',
  '  vec3 m = reflect(vec3(0.0, 0.0, -1.0), n);',
  '  float s1 = max(dot(m, vec3(0.42, 0.55, 0.72)), 0.0), s2 = max(dot(m, vec3(-0.65, -0.20, 0.73)), 0.0);',
  '  s1 *= s1; s1 *= s1; s1 *= s1; s2 *= s2; s2 *= s2; s2 *= s2;',
  '  float glint = s1 * s1; glint *= glint;',
  '  float spec = s1 * s1 * 0.26 + glint * 2.6 + s2 * 0.10;',
  '  float d = min(vB.x, min(vB.y, vB.z)), w = max(fwidth(d), 1e-5);',
  '  d = clamp(d, 0.0, 1.0);',
  '  float line = 1.0 - smoothstep(w * 0.4, w * 2.0, d);',
  '  float bevel = exp(-d * 9.0);',
  '  float k = vE.w * (0.46 + 0.62 * e);',
  '  vec3 c = body * uLit.x * k;',
  '  if (front) {',
  '    c += mix(vT, uHot, 0.45) * (line * (0.16 + 0.55 * e) + bevel * 0.12 * k) * uLit.y;',
  '    c += mix(vT, uHot, 0.55) * spec * uLit.z * (0.40 + 0.5 * e + vE.y * 3.0);',
  '    c += vT * rim * (0.16 + 0.4 * e);',
  '    o = vec4(c, 0.52 + 0.30 * rim);',
  '  } else {',
  '    c = c * 0.75 + vT * line * uLit.y * (0.03 + 0.10 * e);',
  '    o = vec4(c, 0.42);',
  '  }',
  '}'
].join('\n');

// The mirrors.
var FS_FOLD = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv;',
  'uniform sampler2D uBig, uSmall, uSpec;',
  'uniform vec4 uView;',                        // half extent x, y in cells, view angle, time
  'uniform vec4 uTwist;',                       // extra turn of the far, middle and near layers, base LOD
  'uniform vec4 uAmp;',                         // gain, bass, dispersion, wave radius
  'uniform vec4 uAmp2;',                        // wave strength, seam light, idle, treble
  'uniform vec3 uBg, uA, uB, uC, uHot;',
  'out vec4 o;',
  'const vec2 W60 = vec2(-0.8660254, 0.5), W30 = vec2(-0.5, 0.8660254);',
  'float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'vec2 rot(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }',
  // Any point -> the mirror cell. Shift to the nearest rosette, then reflect
  // three times into one 30 degree wedge. `home` is the rosette's centre.
  'vec2 fold(vec2 p, out vec2 home, out vec2 loc){',
  '  const vec2 s = vec2(2.0, 3.4641016);',
  '  vec2 a = mod(p + 0.5 * s, s) - 0.5 * s, b = mod(p, s) - 0.5 * s;',
  '  vec2 q = dot(a, a) < dot(b, b) ? a : b;',
  '  home = p - q; loc = q;',
  '  q = abs(q);',
  '  q -= 2.0 * max(dot(q, W60), 0.0) * W60;',
  '  q -= 2.0 * max(dot(q, W30), 0.0) * W30;',
  '  return q;',
  '}',
  'vec2 cellUv(vec2 q){ return vec2((q.x + 0.06) / 1.12, (q.y + 0.06) / 0.6974); }',
  'void main(){',
  '  vec2 p = (vUv * 2.0 - 1.0) * uView.xy, home, loc, h2, l2;',
  '  float len = length(p);',
  '  float away = smoothstep(0.65, 3.1, len);',      // how many mirrors deep we are looking
  '  float soft = uTwist.w + away * 1.1;',

  // Far: the same chamber seen again through the end of the tube, out of focus.
  '  vec2 q = fold(rot(p, uView.z + uTwist.x) * 2.15, h2, l2);',
  '  float glowO = exp(-dot(q, q) * 3.2), glowB = exp(-dot(q - vec2(1.0, 0.577), q - vec2(1.0, 0.577)) * 7.0);',
  '  vec3 back = uBg * 1.4 + (uA * glowO * 0.045 + uB * glowB * 0.07 + uC * 0.006) * (0.55 + uAmp.y * 1.2 + uAmp2.z * 0.35);',
  '  vec4 t = textureLod(uBig, cellUv(q), soft + 2.6);',
  '  vec3 c = back * (1.0 - 0.5 * t.a) + t.rgb * 0.30;',
  // Middle: beads and slivers, a little soft.
  '  q = fold(rot(p, uView.z + uTwist.y) * 1.42, h2, l2);',
  '  t = textureLod(uSmall, cellUv(q), soft + 0.9);',
  '  c = c * (1.0 - 0.7 * t.a) + t.rgb * 0.45;',

  // The main glass, in focus, with a bevel along each mirror and a little
  // dispersion: red and blue leave the glass at slightly different angles.
  '  q = fold(rot(p, uView.z), home, loc);',
  '  float d0 = q.y, d1 = dot(q, -W30), d2 = 1.0 - q.x;',
  '  float bev = 0.022;',
  '  vec2 push = vec2(0.0, 1.0) * smoothstep(bev, 0.0, d0) - W30 * smoothstep(bev, 0.0, d1) - vec2(1.0, 0.0) * smoothstep(bev, 0.0, d2);',
  '  vec2 qq = q + push * 0.016;',
  '  vec2 ca = (q - vec2(0.62, 0.2)) * uAmp.z * (1.0 + away * 1.5);',
  '  t = textureLod(uBig, cellUv(qq), soft);',
  '  t.r = textureLod(uBig, cellUv(qq + ca), soft).r;',
  '  t.b = textureLod(uBig, cellUv(qq - ca), soft).b;',
  '  c = c * (1.0 - t.a) + t.rgb;',

  // Every reflection in a hand-made tube is a touch different in brightness.
  '  float wedge = floor(atan(loc.y, loc.x) * 1.9098593 + 0.001);',
  '  float pane = h21(home * 3.1 + vec2(wedge, wedge * 1.7) + 7.0);',
  '  float inner = 1.0 - smoothstep(0.2, 1.1, length(home));',
  '  c *= 0.86 + 0.22 * mix(pane, 0.5, inner * 0.75);',

  // Where two mirrors meet: a fine dark joint with a lit edge, each length of
  // it glowing with the notes at its distance from the centre.
  '  float dm = min(d0, min(d1, d2)), px = fwidth(len) + 1e-5;',
  '  float joint = 1.0 - smoothstep(0.0, 0.0035 + px, dm);',
  '  float lit = exp(-abs(dm - 0.007) / (0.0028 + px * 0.6));',
  '  float sp = texture(uSpec, vec2(0.04 + 0.92 * clamp(len / 3.2, 0.0, 1.0), 0.5)).r;',
  '  c *= 1.0 - 0.45 * joint;',
  '  c += mix(uA, uB, smoothstep(0.0, 2.2, len)) * lit * (0.03 + sp * sp * uAmp2.y);',

  // Near: loose beads between us and the glass.
  '  q = fold(rot(p, uView.z + uTwist.z) * 0.80, h2, l2);',
  '  t = textureLod(uSmall, cellUv(q), soft + 0.15);',
  '  c = c * (1.0 - 0.6 * t.a) + t.rgb * 0.85;',

  // A kick runs outward through the rings as a band of light.
  '  float wv = (len - uAmp.w) / 0.34;',
  '  c *= 1.0 + uAmp2.x * exp(-wv * wv);',
  // Light lost at each bounce: bright eyepiece, dimmer copies.
  '  c *= uAmp.x * mix(1.15, 0.27, away) * mix(vec3(1.0), 0.75 + 0.5 * uB / (max(uB.r, max(uB.g, uB.b)) + 1e-3), away * 0.5);',
  '  c += uA * exp(-len * len * 60.0) * (0.02 + uAmp.y * 0.20);',
  '  float mx = max(c.r, max(c.g, c.b));',
  '  c *= 1.06 / (1.0 + mx * 0.20);',   // hue-keeping shoulder: loud glass gets richer, not white
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// ── WebGL ────────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1.0, bloom: 0.55, threshold: 0.95, knee: 0.55, radius: 1.0, vignette: 0.30, grain: 0.028, aberration: 0, saturation: 1.08, time: 0 };
var tints = new Float32Array(7 * 3), tA = new Float32Array(3), tB = new Float32Array(3), tC = new Float32Array(3);
var Q_CELL = [1.5, 1.3, 1.1, 1.0, 0.9], Q_MSAA = [4, 4, 2, 2, 0];

function colHue(o, a, ang) {                    // turn a colour round the grey axis; greys stay grey
  var c = Math.cos(ang), s = Math.sin(ang) * 0.57735, k = (1 - c) / 3, r = a[0], g = a[1], b = a[2];
  o[0] = Math.max(0, r * (c + k) + g * (k - s) + b * (k + s));
  o[1] = Math.max(0, r * (k + s) + g * (c + k) + b * (k - s));
  o[2] = Math.max(0, r * (k - s) + g * (k + s) + b * (c + k));
  return o;
}
function setTint(i, c, lift) {
  tC[0] = c[0]; tC[1] = c[1]; tC[2] = c[2];
  colSat(tC, tC, 1.6); colLift(tC, lift); colCap(tC, lift * 3.4);
  tints[i * 3] = tC[0]; tints[i * 3 + 1] = tC[1]; tints[i * 3 + 2] = tC[2];
}
function makeTints() {
  setTint(0, colT.accent, 0.16);
  setTint(1, colT.accent2, 0.16);
  setTint(2, colHue(tA, colT.accent, -0.45), 0.13);
  setTint(3, colHue(tA, colT.accent2, 0.95), 0.13);
  colMix(tA, colT.contrast, colT.main, 0.3); setTint(4, colHue(tB, tA, 0.35), 0.10);
  setTint(5, colT.highlight, 0.34);
  tints[18] = colT.hot[0]; tints[19] = colT.hot[1]; tints[20] = colT.hot[2];   // clear glass
}

var rngSeed = 0x2f6e2b1;
function rnd() { rngSeed ^= rngSeed << 13; rngSeed ^= rngSeed >>> 17; rngSeed ^= rngSeed << 5; return (rngSeed >>> 0) / 4294967296; }

function buildGL() {
  var g = { big: [], small: [], bigRt: null, smallRt: null }, i, k, n, m, inst;
  rngSeed = 0x2f6e2b1;
  postInit({ samples: 0, levels: 5, depth: false });
  g.pGem = glProgram(VS_GEM, FS_GEM, 'glass');
  g.pFold = glProgram(GLSL_FULLSCREEN_VS, FS_FOLD, 'mirrors');
  g.bigRt = rtNew({ samples: 4, mips: true });
  g.smallRt = rtNew({ samples: 4, mips: true });
  var models = {
    emerald: cutStone(8, [0.62, -0.42, 0.95, -0.12, 1.0, 0.04, 0.80, 0.24, 0.56, 0.36], 0.72, 1.0, 0.5),
    prism: cutStone(3, [0.74, -0.34, 1.0, -0.16, 1.0, 0.16, 0.74, 0.34], 1, 1, 0.25),
    brilliant: cutBrilliant(),
    // The original's 20 x 60 diamond, given twelve facets and a waist.
    diamond: cutStone(6, [0, -1.25, 0.40, -0.12, 0.40, 0.12, 0, 1.25], 1, 1, 0),
    drop: blownDrop(),
    star: cutStar(6, 0.42, 0.34),
    ring: smoothGlass(meshTorus(1.0, 0.13, 36, 10)),
    sliver: cutStone(4, [0, -1.6, 0.17, 0, 0, 1.6], 1, 1, 0),
    bead: smoothGlass(meshIcosphere(0.8, 2)),
    spark: cutStar(4, 0.26, 0.24)
  };
  // Big pieces: evenly spread over the disc (golden-angle), two per note.
  var d = new Float32Array(BIG * 12), at = 0, seen = new Uint8Array(N), slot, note2, ang;
  for (i = 0; i < BIG; i++) {
    note2 = BIG_ORDER[i];
    slot = note2 + (seen[note2]++ ? N : 0);
    // Twins sit opposite each other across the axis.
    var ringR = 0.10 + 0.47 * Math.sqrt(((note2 * 5) % N + 0.5) / N);
    ang = note2 * 2.39996 + (slot >= N ? Math.PI + 0.35 : 0);
    d[at] = ringR; d[at + 1] = ang;
    d[at + 2] = 0.150 + 0.055 * rnd() + (note2 < 3 ? 0.05 : note2 > 8 ? -0.025 : 0);   // bass glass is bigger
    d[at + 3] = note2;
    d[at + 4] = rnd() * 2 - 1; d[at + 5] = rnd() * 2 - 1; d[at + 6] = (rnd() * 2 - 1) * 0.6 + 0.001; d[at + 7] = rnd();
    var even = note2 % 2 === 0;                      // even notes accent, odd notes accent2, as before
    d[at + 8] = even ? 0 : 1; d[at + 9] = even ? 2 : 3; d[at + 10] = rnd() * 0.85; d[at + 11] = 0.85 + 0.35 * rnd();
    if (i === BIG - 1) {
      d[at] = -1; d[at + 2] = 0.25; d[at + 4] = 0.12; d[at + 5] = 0.07; d[at + 6] = 1;
      d[at + 8] = 0; d[at + 9] = 1; d[at + 10] = 0.6; d[at + 11] = 0.62;
    }
    at += 12;
  }
  var LAY = [[4, 4], [5, 4], [6, 4]];
  for (k = 0, n = 0, inst = null; k < BIG_KINDS.length; k++) {
    m = glMesh(models[BIG_KINDS[k][0]]);
    inst = glInstances(m, inst || d, LAY, 12, n);
    m.n = BIG_KINDS[k][1]; n += m.n; g.big.push(m);
  }
  d = new Float32Array(SMALL * 12); at = 0;
  for (k = 0; k < SMALL_KINDS.length; k++) for (i = 0; i < SMALL_KINDS[k][1]; i++) {
    var kind = SMALL_KINDS[k][0], b = rnd();
    d[at] = 0.03 + 0.60 * Math.sqrt(rnd()); d[at + 1] = rnd() * TAU;
    d[at + 2] = kind === 'ring' ? 0.030 + 0.045 * b : kind === 'sliver' ? 0.030 + 0.040 * b : kind === 'spark' ? 0.022 + 0.026 * b : 0.007 + 0.020 * b * b;
    d[at + 3] = (rnd() * N) | 0;
    d[at + 4] = rnd() * 2 - 1; d[at + 5] = rnd() * 2 - 1; d[at + 6] = rnd() * 2 - 1.001; d[at + 7] = rnd();
    d[at + 8] = (rnd() * 6) | 0; d[at + 9] = kind === 'spark' ? 6 : (rnd() * 7) | 0; d[at + 10] = rnd() * 0.8; d[at + 11] = 0.7 + 0.6 * rnd();
    at += 12;
  }
  for (k = 0, n = 0, inst = null; k < SMALL_KINDS.length; k++) {
    m = glMesh(models[SMALL_KINDS[k][0]]);
    inst = glInstances(m, inst || d, LAY, 12, n);
    m.n = SMALL_KINDS[k][1]; n += m.n; g.small.push(m);
  }
  return g;
}

function drawGlass(rt, list) {
  rtBind(rt);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  for (var i = 0; i < list.length; i++) {
    gl.cullFace(gl.FRONT); glDraw(list[i], list[i].n);     // far facets, seen through the stone
    gl.cullFace(gl.BACK); glDraw(list[i], list[i].n);
  }
  rtResolve(rt);
  gl.bindTexture(gl.TEXTURE_2D, rt.tex);
  gl.generateMipmap(gl.TEXTURE_2D);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('kaleidoscope: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var level = envLevel.v, bass = envBass.v, treble = envTreble.v, q = gov.level, u;
  colTheme(f.theme);
  if (colT.changed) makeTints();
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  // One cell's long side is the central rosette's radius on screen.
  var unit = Math.min(glW, glH) * 0.5 * 0.96;
  var cw = Math.round(Math.max(256, Math.min(1408, unit * scale * 1.12 * Q_CELL[q])) / 32) * 32;
  var ch = Math.round(cw * 0.6974 / 1.12);
  if (G.bigRt.samples !== Math.min(Q_MSAA[q], glCaps.maxSamples)) {
    G.bigRt.samples = G.smallRt.samples = Math.min(Q_MSAA[q], glCaps.maxSamples);
    G.bigRt.w = G.smallRt.w = 0;
  }
  rtResize(G.bigRt, cw, ch);
  rtResize(G.smallRt, cw, ch);
  audTexUpdate(f);

  // 1. The object chamber.
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  u = G.pGem.u;
  gl.useProgram(G.pGem.prog);
  gl.uniform3fv(u.uTint, tints);
  gl.uniform1fv(u.uNote, glow);
  gl.uniform3fv(u.uHot, colT.hot);
  gl.uniform4f(u.uPick, S.hatSeed, CELL_X, CELL_Y, 0);
  var zoom = 1 + bass * 0.12;
  gl.uniform4f(u.uMove, S.spin + twist.x, S.tumble, S.time, zoom);
  gl.uniform4f(u.uKick, 0, 0.74, 0.62, hat.pulse);
  gl.uniform4f(u.uLit, 1.0, 0.8, 1.0 + level * 0.7, S.time);
  gl.uniform1f(u.uFine, 1);
  drawGlass(G.bigRt, G.big);
  gl.uniform4f(u.uMove, -S.spin * 0.7 - twist.x * 1.4, S.tumble * 1.5, S.time, 1);
  gl.uniform4f(u.uKick, scatter.x, 0.85, 0.75, hat.pulse);
  gl.uniform4f(u.uLit, 0.9, 0.7, 0.5 + treble * 1.6, S.time);
  gl.uniform1f(u.uFine, 0.4);
  drawGlass(G.smallRt, G.small);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);

  // 2. The mirrors.
  postBegin();
  u = G.pFold.u;
  gl.useProgram(G.pFold.prog);
  glBindTex(0, G.bigRt.tex); glBindTex(1, G.smallRt.tex); glBindTex(2, audTex.spec);
  gl.uniform1i(u.uBig, 0); gl.uniform1i(u.uSmall, 1); gl.uniform1i(u.uSpec, 2);
  gl.uniform4f(u.uView, glW * 0.5 / unit, glH * 0.5 / unit, S.view, S.time);
  var sway = Math.sin(S.time * 0.13) * 0.10;
  gl.uniform4f(u.uTwist, -S.view * 1.6 + sway - twist.x * 0.9, S.view * 0.5 - sway - twist.x * 0.5, -S.view * 0.35 + twist.x * 0.35, Math.max(0, Math.log2(cw / (unit * scale * 1.12)) + 0.05));
  gl.uniform4f(u.uAmp, S.gain, bass, 0.003 + treble * 0.010, S.wave);
  gl.uniform4f(u.uAmp2, Math.min(0.8, S.waveAmp * (S.reduced ? 0.4 : 1.4)), 0.24, idle.v, treble);
  gl.uniform3fv(u.uBg, colT.bg);
  gl.uniform3fv(u.uA, colT.accent);
  gl.uniform3fv(u.uB, colT.accent2);
  gl.uniform3fv(u.uC, colT.support);
  gl.uniform3fv(u.uHot, colT.hot);
  glDrawFullscreen();

  // 3. Bloom, tone mapping, vignette, grain.
  POST.time = S.time;
  POST.exposure = 1.0 + level * 0.10;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ───────────────────────────────────────────────
// One wedge of faceted diamonds, repeated twelve times with every other copy
// mirrored, overlaps brightening. Same state, so it moves like the real thing.
var F2 = { key: '', bg: null };
function facet2d(ctx, x0, y0, x1, y1, x2, y2, a) {
  ctx.globalAlpha = a > 1 ? 1 : a < 0 ? 0 : a;
  ctx.beginPath();
  ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.lineTo(x2, y2);
  ctx.closePath();
  ctx.fill();
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var theme = f.theme || {}, accent = theme.accent || '#7c8cdc', accent2 = theme.accent2 || '#dc7c8c';
  var unit = Math.min(w, h) * 0.48, reach = Math.hypot(w, h) / 2, rings = Math.min(5, Math.ceil(reach / unit));
  var key = accent + accent2 + '|' + w + '|' + h, i, k, r;
  if (F2.key !== key) {
    F2.bg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, reach);
    F2.bg.addColorStop(0, accent); F2.bg.addColorStop(0.45, accent2); F2.bg.addColorStop(1, '#000000');
    F2.key = key;
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#04050a';
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 0.16 + envBass.v * 0.14;
  ctx.fillStyle = F2.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'screen';
  for (k = 0; k < 12; k++) {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(S.view + twist.x * 0.4 + k * R30 + (k % 2 ? R30 : 0));
    ctx.scale(unit, k % 2 ? -unit : unit);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(rings * 1.1, 0); ctx.lineTo(rings * 1.1, rings * 0.6351);
    ctx.closePath();
    ctx.clip();
    for (r = 0; r < rings; r++) {
      var dim = 1 / (1 + r * 0.35);
      for (i = 0; i < N; i++) {
        var e = glow[i], a = i * 2.39996 + S.spin + twist.x + r * 1.3, rad = 0.08 + 0.50 * Math.sqrt((i * 5 % N + 0.5) / N);
        var x = r + 0.52 + Math.cos(a) * rad, y = (r + 0.52) * 0.27 + Math.sin(a) * rad;
        var s = (0.5 + note[i] * 0.8) * 0.42, rot = i * 1.7 + S.tumble * (0.5 + (i % 5) * 0.15);
        var ux = Math.cos(rot) * s, uy = Math.sin(rot) * s, vx = -uy * 0.42, vy = ux * 0.42;
        var turn = Math.sin(S.tumble * 1.3 + i) * 0.55, cx = x + vx * turn, cy = y + vy * turn;   // the ridge slides as it tumbles
        var al = (0.38 + e * 0.5) * dim * S.gain * 1.25;
        ctx.fillStyle = i % 2 === 0 ? accent : accent2;
        facet2d(ctx, x + ux, y + uy, x + vx, y + vy, cx, cy, al * (1.0 + turn * 0.5));
        facet2d(ctx, x - ux, y - uy, x + vx, y + vy, cx, cy, al * (0.6 + turn * 0.4));
        facet2d(ctx, x + ux, y + uy, x - vx, y - vy, cx, cy, al * (0.75 - turn * 0.4));
        facet2d(ctx, x - ux, y - uy, x - vx, y - vy, cx, cy, al * (0.40 - turn * 0.3));
      }
    }
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

// ── Frame loop ───────────────────────────────────────────────────────
viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  audSpectrum(f, dt, 0.03, 0.25);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f, dt);
});
