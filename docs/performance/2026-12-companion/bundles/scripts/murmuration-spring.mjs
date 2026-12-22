// One bird's steering from bundles/murmuration VS_SIM (want = to * 2.3, eased over 0.22 s),
// tracking a moving goal and shoved by a kick. Usage: node murmuration-spring.mjs
const old = dt => dt > 0.034 ? 2 : 1, now = () => 1;
function run(fps, stepsFn) {
  const dt = 1 / fps, n = stepsFn(dt), h = Math.min(dt, 0.1) / n; let x = 0, v = 0, y = 0, w = 0, lag = 0, k = 0, peak = 0;
  for (let i = 1; i <= 12 * fps; i++) {
    const t = i * dt, goal = 3 * Math.sin(t * 0.9), hit = i === 1 ? 8.5 : 0;
    for (let s = 0; s < n; s++) {
      const e = 1 - Math.exp(-h / 0.22);
      v += ((goal - x) * 2.3 - v) * e; x += v * h;                  // follows the flock's shape
      w += (-y * 2.3 - w) * e; if (!s) w += hit; y += w * h;        // the same bird after a kick
    }
    peak = Math.max(peak, Math.abs(y)); if (t > 4) { lag += (x - goal) ** 2; k++; }
  }
  return `passes ${n}  mean distance behind the goal ${Math.sqrt(lag / k).toFixed(3)}  furthest thrown by a kick ${peak.toFixed(3)}  left after 12 s ${Math.abs(y).toExponential(1)}`;
}
for (const f of [60, 30, 24, 20, 10]) { console.log(String(f).padStart(2), 'fps today', run(f, old)); if (f < 30) console.log(String(f).padStart(2), 'fps new  ', run(f, now)); }
const l = h => { const e = 1 - Math.exp(-h / 0.22), b = 2 - e - 2.3 * e * h, c = 1 - e, d = b * b - 4 * c; return d < 0 ? Math.sqrt(c) : (Math.abs(b) + Math.sqrt(d)) / 2; };
console.log('growth per step (must be below 1):', [1 / 60, 1 / 30, 0.05, 0.1].map(h => `${(h * 1e3).toFixed(0)} ms ${l(h).toFixed(3)}`).join(', '));
