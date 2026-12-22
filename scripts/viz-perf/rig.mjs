// A governor block in its own realm, driven by a fake GPU timer and a simple
// model of what a frame costs at each quality level. No graphics card involved.
import vm from 'node:vm';

const TIMER = { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 };

/** `hw.gpu` is the milliseconds the next timed frame reports. */
export function rig(block, { opts = {}, timer = true, viz } = {}) {
  const hw = { gpu: 1, ready: true, disjoint: false, open: false, result: 0, width: 1920, height: 1080 };
  const gl = {
    QUERY_RESULT_AVAILABLE: 10, QUERY_RESULT: 11,
    get drawingBufferWidth() { return hw.width; },
    get drawingBufferHeight() { return hw.height; },
    createQuery: () => ({}),
    beginQuery() { hw.open = true; },
    endQuery() { hw.open = false; hw.result = hw.gpu * 1e6; },
    getQueryParameter: (q, what) => (what === 10 ? hw.ready : hw.result),
    getParameter: () => hw.disjoint,
  };
  const ctx = vm.createContext({ gl, glCaps: { timer: timer ? TIMER : null }, glGen: 1, opts, ...(viz === undefined ? {} : { viz }) });
  vm.runInContext(`${block}\nvar gov = govNew(opts); function frame(dt) { govBegin(gov); govEnd(gov, dt); }`, ctx);
  return { hw, ctx, gov: ctx.gov, frame(dt) { ctx.frame(dt); } };
}

export function prng(seed) {                    // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a frame costs at a quality level, the way the bundles spend it: part
 *  scales with pixels and with anti-aliasing samples, part with counts that
 *  the bundle indexes by level (particles, mesh density, ray-march steps).
 *    fillMs    pixel-bound cost at full quality, in ms
 *    countMs   count-bound cost at full quality, in ms
 *    aa        samples per level, e.g. [4, 4, 2, 0, 0]
 *    aaCost    relative pixel cost by sample count, e.g. { 4: 1, 2: 0.7, 0: 0.5 }
 *    counts    relative count-bound cost per level, e.g. [1, 1, 0.55, 0.55, 0.4] */
export function costAt(level, scale, m) {
  const aa = m.aa ? m.aaCost[m.aa[Math.min(level, m.aa.length - 1)]] : 1;
  const counts = m.counts ? m.counts[Math.min(level, m.counts.length - 1)] : 1;
  return m.fillMs * scale * scale * aa + (m.countMs || 0) * counts;
}

/** Run one governor against a cost model. `load(t)` multiplies the cost (the
 *  music getting busier or calmer); `noise` is the spread of single readings.
 *  Returns every level change as { t, from, to }. */
export function simulate(block, { model, seconds, fps = 60, budgetMs = 8, steps, timer = true, noise = 0, seed = 1, load = () => 1, viz, frameMsAt } = {}) {
  const r = rig(block, { opts: steps ? { budgetMs, steps } : { budgetMs }, timer, viz });
  const rand = prng(seed);
  const dt = 1 / fps;
  const moves = [];
  let last = r.gov.step;
  for (let t = 0; t < seconds; t += dt) {
    const cost = costAt(r.gov.level, r.gov.scale, model) * load(t);
    r.hw.gpu = cost * (1 + noise * (rand() * 2 - 1));
    // Without a timer the governor only sees when frames arrive: on time until
    // the frame's cost passes the frame interval, late after that.
    const seen = timer ? dt : Math.max(dt, (frameMsAt ? frameMsAt(cost) : cost) / 1000);
    r.frame(seen);
    if (r.gov.step !== last) { moves.push({ t: Math.round(t * 10) / 10, from: last, to: r.gov.step }); last = r.gov.step; }
  }
  return { moves, gov: r.gov };
}
