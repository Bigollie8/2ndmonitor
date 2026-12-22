// CPU ports of the velocity solvers in bundles/smoke and bundles/inkdrop (same formulas,
// real grid spacing, 2:1 crop), to see whether one longer step gains energy or tears.
// Usage: node fluid-energy.mjs smoke|inkdrop [seconds] [variants|final]
const which = process.argv[2] || 'smoke', SECS = +(process.argv[3] || 8);
const clamp = (x, a, b) => x < a ? a : x > b ? b : x, ss = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
function grid(nx, ny) { return new Float32Array(nx * ny); }
function lin(f, nx, ny, x, y) {                 // bilinear, clamp to edge; x,y in cells (centre = i)
  x = clamp(x, 0, nx - 1); y = clamp(y, 0, ny - 1); const i = Math.min(nx - 2, x | 0), j = Math.min(ny - 2, y | 0), a = x - i, b = y - j, k = j * nx + i;
  return (f[k] * (1 - a) + f[k + 1] * a) * (1 - b) + (f[k + nx] * (1 - a) + f[k + nx + 1] * a) * b;
}
// value noise
const H = (i, j, k) => { let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1274126177); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
function vn(x, y, z) { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), s = t => t * t * (3 - 2 * t), a = s(x - i), b = s(y - j), c = s(z - k), m = (p, q, t) => p + (q - p) * t; return m(m(m(H(i, j, k), H(i + 1, j, k), a), m(H(i, j + 1, k), H(i + 1, j + 1, k), a), b), m(m(H(i, j, k + 1), H(i + 1, j, k + 1), a), m(H(i, j + 1, k + 1), H(i + 1, j + 1, k + 1), a), b), c); }
const stir = (x, y, t) => { const e = 0.09; return [(vn(x, y + e, t) - vn(x, y - e, t)) / (2 * e), (vn(x - e, y, t) - vn(x + e, y, t)) / (2 * e)]; };

function sim(fps, maxStep, cap, iters = which === 'smoke' ? 18 : 14, vortK = 1) {
  const smoke = which === 'smoke', ny = smoke ? 160 : 176, nx = 2 * ny, W = smoke ? 4.4 : 2, Hh = smoke ? 2.2 : 1, cell = Hh / ny;
  let u = grid(nx, ny), v = grid(nx, ny), u2 = grid(nx, ny), v2 = grid(nx, ny), p = grid(nx, ny), p2 = grid(nx, ny), T = grid(nx, ny), T2 = grid(nx, ny); const curl = grid(nx, ny), div = grid(nx, ny);
  const dt = 1 / fps, frames = Math.round(SECS * fps), out = []; let t = 0, sw = 0, passes = 0, divSum = 0, enSum = 0;
  const at = (i, j) => clamp(j, 0, ny - 1) * nx + clamp(i, 0, nx - 1);
  for (let fr = 1; fr <= frames; fr++) {
    t = fr * dt; const left = Math.min(dt, cap), n = Math.max(1, Math.ceil(left / maxStep - 1e-9)), h = left / n;
    const ph = t % 0.5 < dt - 1e-6 || 0.5 - t % 0.5 < 1e-6, gust = (t + 0.25) % 1 < dt - 1e-6; sw += dt * 0.5; const gdir = Math.floor(t) % 2 ? 1 : -1;
    for (let q = 0; q < n; q++) {
      passes++; const first = q === 0;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) curl[j * nx + i] = (v[at(i + 1, j)] - v[at(i - 1, j)] - u[at(i, j + 1)] + u[at(i, j - 1)]) * 0.5 / cell;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i, x = (i + 0.5) * cell, y = (j + 0.5) * cell, ay = smoke ? 0.17 * ss(0.05, 0.35, y) : 0;
        const bx = i - u[k] * h / cell, by = j - (v[k] + ay) * h / cell; let a = lin(u, nx, ny, bx, by), b = lin(v, nx, ny, bx, by);
        let gx = Math.abs(curl[at(i + 1, j)]) - Math.abs(curl[at(i - 1, j)]), gy = Math.abs(curl[at(i, j + 1)]) - Math.abs(curl[at(i, j - 1)]); const gl = Math.hypot(gx, gy) + 1e-3; gx /= gl; gy /= gl; const c = curl[k];
        if (smoke) {
          b += 0.95 * T[k] * h; const vort = (3 + 0.6 * 8) * vortK; a += gy * c * vort * cell * h; b -= gx * c * vort * cell * h;
          for (let e = 0; e < 3; e++) { const ex = 1.2 + e, R = 0.05, dx = (x - ex) / R, dy = (y - 0.33) / R, w = Math.exp(-(dx * dx + dy * dy) * 0.45); b += first && ph ? 0.95 * w : 0; a += (Math.sin(t * (0.7 + e * 0.23) + e * 2.1) + 0.6 * Math.sin((t * (0.7 + e * 0.23) + e * 2.1) * 2.3 + 1)) * 0.19 * w * h; }
          if (first && gust) { const gyy = (y - 1.1) / 0.3; a += gdir * 0.24 * Math.exp(-gyy * gyy); }
          const d = Math.exp(-h * 0.42); a *= d; b *= d; const s = Math.min(1, 2.6 / (Math.hypot(a, b) + 1e-4)); a *= s; b *= s;
        } else {
          const d = Math.exp(-h * 0.55), cc = clamp(c, -14, 14) * 0.012 * h; a = a * d + gy * cc; b = b * d - gx * cc;
          if (first && ph) { const dx = x - 1 - 0.4 * Math.sin(t * 3), dy = y - 0.5 - 0.2 * Math.cos(t * 5), g = Math.exp(-(dx * dx + dy * dy) / 0.03); a += 0.6 * Math.cos(t * 7) * g; b += 0.6 * Math.sin(t * 7) * g; }
          const s1 = stir(x * 1.15 + 3, y * 1.15 + 3, sw * 0.4), s2 = stir(x * 2.5 + 11, y * 2.5 + 11, sw * 0.7), s3 = stir(x * 6.5 + 40, y * 6.5 + 40, sw * 2.6), kk = 1 - Math.exp(-h * 1.1), amp = 0.3;
          a += ((s1[0] + 0.45 * s2[0]) * amp - a) * kk + s3[0] * 0.12 * h; b += ((s1[1] + 0.45 * s2[1]) * amp - b) * kk + s3[1] * 0.12 * h;
          a *= ss(0, 0.05, Math.min(x, W - x)); b *= ss(0, 0.05, Math.min(y, Hh - y)); a = clamp(a, -4, 4); b = clamp(b, -4, 4);
        }
        u2[k] = a; v2[k] = b;
      }
      [u, u2] = [u2, u]; [v, v2] = [v2, v];
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) div[j * nx + i] = 0.5 * (u[at(i + 1, j)] - u[at(i - 1, j)] + v[at(i, j + 1)] - (smoke && j === 0 ? -v[i] : v[at(i, j - 1)]));
      const it = iters;
      for (let r = 0; r < it; r++) {
        const keep = smoke && r === 0 ? 0.85 : 1;
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; p2[k] = smoke && (i === 0 || i === nx - 1 || j === ny - 1) ? 0 : ((p[at(i - 1, j)] + p[at(i + 1, j)] + p[at(i, j - 1)] + p[at(i, j + 1)]) * keep - div[k]) * 0.25; }
        [p, p2] = [p2, p];
      }
      const visc = smoke ? 0 : 1 - Math.exp(-h * 14);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i, m = f => (f[at(i + 1, j)] + f[at(i - 1, j)] + f[at(i, j + 1)] + f[at(i, j - 1)]) * 0.25; u2[k] = u[k] + (m(u) - u[k]) * visc - 0.5 * (p[at(i + 1, j)] - p[at(i - 1, j)]); v2[k] = v[k] + (m(v) - v[k]) * visc - 0.5 * (p[at(i, j + 1)] - p[at(i, j - 1)]); }
      [u, u2] = [u2, u]; [v, v2] = [v2, v];
      if (smoke) {                                  // heat, which drives the buoyancy
        const kp = Math.exp(-h * 1.15);
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i, x = (i + 0.5) * cell, y = (j + 0.5) * cell; let d = lin(T, nx, ny, i - u[k] * h / cell, j - (v[k] + 0.17 * ss(0.05, 0.35, y)) * h / cell) * kp; for (let e = 0; e < 3; e++) { const dx = (x - 1.2 - e) / 0.05, dy = (y - 0.31) / 0.05; d = Math.max(d, 0.5 * Math.exp(-(dx * dx + dy * dy) * 0.28)); } T2[k] = d; }
        [T, T2] = [T2, T];
      }
    }
    if (t > SECS * 0.35) {
      let e = 0, mx = 0, en = 0, zz = 0, dv = 0; for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) { const k = j * nx + i, s = u[k] * u[k] + v[k] * v[k]; e += s; if (s > mx) mx = s; const c = (v[k + 1] - v[k - 1] - u[k + nx] + u[k - nx]) * 0.5 / cell; en += c * c; const a = u[k] - (u[k - 1] + u[k + 1] + u[k - nx] + u[k + nx]) / 4, b = v[k] - (v[k - 1] + v[k + 1] + v[k - nx] + v[k + nx]) / 4; zz += a * a + b * b; const d = (u[k + 1] - u[k - 1] + v[k + nx] - v[k - nx]) * 0.5 / cell; dv += d * d; }
      const M = (nx - 2) * (ny - 2); out.push([e / M, Math.sqrt(mx), en / M, zz / M, dv / M]);
    }
  }
  const m = out[0].map((_, c) => out.reduce((a, r) => a + r[c], 0) / out.length);
  return { n: passes / frames, rms: Math.sqrt(m[0]), max: m[1], curl: Math.sqrt(m[2]), zig: Math.sqrt(m[3]), div: Math.sqrt(m[4]) };
}
const show = (l, r) => console.log(l.padEnd(26), 'passes/frame', r.n.toFixed(2), ' rms speed', r.rms.toFixed(4), ' peak', r.max.toFixed(2), ' rms curl', r.curl.toFixed(2), ' cell-to-cell noise', r.zig.toFixed(4), ' leftover divergence', r.div.toFixed(3));
console.log(which + ', averages over the last', (SECS * 0.65).toFixed(1), 's of', SECS, 's');
if (which === 'smoke' && process.argv[4] === 'variants') {      // what buys the leftover back, and is it steady over time?
  const ease = f => Math.sqrt(0.0251 * f);      // the confinement scale the bundle uses on long steps
  for (const [f, it, k] of [[30, 18, 1], [30, 24, 1], [30, 18, ease(30)], [24, 18, ease(24)], [20, 18, 1], [20, 24, 1], [20, 18, ease(20)]]) show(`${f} fps, ${it} it, conf ${k.toFixed(2)}`, sim(f, 0.0505, 0.1, it, k));
} else if (which === 'smoke' && process.argv[4] === 'final') {   // the bundle as changed
  show('60 fps', sim(60, 0.0251, 0.1)); for (const f of [30, 20]) show(f + ' fps, as changed', sim(f, 0.0505, 0.1, 18, Math.sqrt(0.0251 * f)));
  show('10 fps, as changed', sim(10, 0.0505, 0.1, 18, Math.sqrt(0.0251 * 20)));
} else if (which === 'smoke') {
  show('60 fps', sim(60, 0.0251, 0.1)); show('40 fps (today, 1 step)', sim(40, 0.0251, 0.1));
  for (const f of [30, 24, 20]) { show(f + ' fps today', sim(f, 0.0251, 0.1)); show(f + ' fps one step', sim(f, 0.0505, 0.1)); }
  show('10 fps today', sim(10, 0.0251, 0.1)); show('10 fps two steps', sim(10, 0.0505, 0.1));
} else {
  show('60 fps', sim(60, 0.034, 0.136)); show('30 fps (today, 1 step)', sim(30, 0.034, 0.136));
  for (const f of [24, 20, 15]) { show(f + ' fps today', sim(f, 0.034, 0.136)); show(f + ' fps one step', sim(f, 0.0685, 0.136)); }
  show('10 fps today', sim(10, 0.034, 0.136)); show('10 fps two steps', sim(10, 0.0685, 0.136));
}
