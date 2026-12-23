// Every stream here is made up: no visualizer, display or clock is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrameLedger } from '../sandbox/backPressure';
import { addDrawn, addSent, addTick, createVizCost, restartRow, takeRow, type VizCost, type VizCostSample } from './vizCost';

const OK = { ms: 1, ran: 1, threw: 0 };
const near = (a: number | null | undefined, b: number, by: number, why: string) =>
  assert.ok(a != null && Math.abs(a - b) <= by, `${why}: ${a} is not within ${by} of ${b}`);

/** A callback that ran the moment its frame began. */
const tickAt = (c: VizCost, t: number) => addTick(c, t, t);

/** The host's loop on a display of `hz` with a cap of `fps`, using the real
 *  frame ledger. The bundle answers `delay` ms after a frame is sent, except
 *  that nothing leaves it while `frozen(t)` gives the time it thaws: then the
 *  newest frame is answered for all of them, as the sandbox runtime does. */
class Host {
  readonly c: VizCost;
  readonly ledger = createFrameLedger();
  readonly sentAt: number[] = [];
  /** [arrival, seq] of answers on their way. */
  private coming: [number, number][] = [];
  private due = -Infinity;
  t: number;
  frozen: (t: number) => number | null = () => null;
  hidden: (t: number) => boolean = () => false;
  /** Until when the app's own thread is blocked at `t`. */
  blocked: (t: number) => number | null = () => null;
  constructor(readonly hz = 60, readonly fps = 60, readonly delay = 5, start = 0) {
    this.c = createVizCost('a', start, 1);
    this.t = start;
  }
  private deliver(to: number) {
    this.coming.sort((a, b) => a[0] - b[0]);
    while (this.coming.length && this.coming[0]![0] <= to) {
      const [at, seq] = this.coming.shift()!;
      this.ledger.drawn(seq);
      addDrawn(this.c, { ...OK, seq }, at);
    }
  }
  play(to: number): void {
    for (; this.t < to - 1e-6; this.t += 1000 / this.hz) {
      const now = this.t;
      this.deliver(now);
      if (this.hidden(now) || this.blocked(now) !== null) continue;
      addTick(this.c, now, now);
      if (this.ledger.full(now) || now < this.due - 1e-6) continue;
      this.due = Math.max(this.due + 1000 / this.fps, now);
      const seq = this.ledger.sent(now);
      this.sentAt[seq] = now;
      addSent(this.c, seq, now, 100, 50);
      let at = now + this.delay;
      const thaw = this.frozen(at);
      if (thaw !== null) {
        at = thaw;
        this.coming = this.coming.filter(([when]) => when !== thaw);
      }
      this.coming.push([this.blocked(at) ?? at, seq]);
    }
    this.deliver(to);
  }
  row(to: number): VizCostSample {
    this.play(to);
    return takeRow(this.c, to);
  }
}

/** One row over `ms` of frames sent at these times and answered 2 ms later. */
function rowOf(times: number[], ms = 2000): VizCostSample {
  const c = createVizCost('a', 0, 1);
  times.forEach((t, i) => { addSent(c, i + 1, t, 1, 1); addDrawn(c, { ...OK, seq: i + 1 }, t); });
  return takeRow(c, ms);
}

/** Times from `start`, each `wait(t)` after the one before. */
function times(wait: (t: number, i: number) => number, start = 0, to = 2000): number[] {
  const out: number[] = [];
  for (let t = start, i = 0; t < to - 1e-6; t += wait(t, i++)) out.push(t);
  return out;
}

/** The slices counted the slow way. Adding up 1000 / 60 fifteen times comes out
 *  a hair under 250, which is not what a slice is about. */
function countSlices(list: number[], ms = 2000) {
  const at = list.map((t) => Math.round(t * 1e5) / 1e5);
  const n = Math.floor(ms / 250);
  const per = Array.from({ length: n }, (_, k) => at.filter((t) => t >= k * 250 && t < (k + 1) * 250).length);
  return { ms: 250, n, minAnswered: Math.min(...per), maxAnswered: Math.max(...per), emptyCount: per.filter((x) => x === 0).length };
}

// ── 1 ────────────────────────────────────────────────────────────────────────

test('1. a bundle with no frame handler answers every frame and handles none', () => {
  const c = createVizCost('a', 0, 1);
  for (let i = 0; i < 120; i++) { addSent(c, i + 1, i * 16.6, 1, 1); addDrawn(c, { seq: i + 1, ms: 0, ran: 0, threw: 0 }, i * 16.6 + 1); }
  const r = takeRow(c, 2000);
  assert.deepEqual([r.answered, r.handled, r.noHandler, r.errors, r.ms, r.maxMs], [120, 0, 120, 0, null, null]);
});

test('1. a bundle whose handler throws every frame answers every frame and handles none', () => {
  const c = createVizCost('a', 0, 1);
  for (let i = 0; i < 120; i++) { addSent(c, i + 1, i * 16.6, 1, 1); addDrawn(c, { seq: i + 1, ms: 0.1, ran: 2, threw: 2 }, i * 16.6 + 1); }
  const r = takeRow(c, 2000);
  assert.deepEqual([r.answered, r.handled, r.noHandler, r.errors, r.ms, r.maxMs], [120, 0, 0, 120, null, null]);
});

test('1. one handler of two throws: the answer is handled and has an error', () => {
  const c = createVizCost('a', 0, 1);
  addDrawn(c, { ms: 4, ran: 2, threw: 1 }, 1);
  addDrawn(c, { ms: 2, ran: 1, threw: 0, lost: 1 }, 2);
  addDrawn(c, { ms: 9 }, 3); // says nothing about its handlers
  const r = takeRow(c, 2000);
  assert.deepEqual([r.answered, r.handled, r.errors, r.noHandler, r.contextLost, r.ms, r.maxMs], [3, 2, 1, 0, 1, 3, 4]);
});

// ── 2 ────────────────────────────────────────────────────────────────────────

test('2. steady rates from 240 to 1 a second, at several phases against the row', () => {
  for (const fps of [240, 144, 120, 60, 30, 12, 2, 1]) for (const phase of [0, 0.3, 0.6, 0.95]) {
    const wait = 1000 / fps;
    const c = createVizCost('a', 0, 1);
    let seq = 0;
    const play = (from: number, to: number) => {
      for (const t of times(() => wait, from, to)) { addSent(c, ++seq, t, 1, 1); addDrawn(c, { ...OK, seq }, t); }
    };
    play(phase * wait, 2000);
    takeRow(c, 2000);
    play(2000 + phase * wait, 4000);
    const r = takeRow(c, 4000);
    const why = `${fps} a second, phase ${phase}`;
    near(r.answered, 2 * fps, 1, why);
    assert.equal(r.sent, r.answered, why);
    near(r.answeredPerSec, r.answered / 2, 0.006, why);
    for (const g of [r.answerGap, r.sentGap]) {
      near(g?.p50, wait, 0.011, why); near(g?.p95, wait, 0.011, why); near(g?.max, wait, 0.011, why);
    }
    assert.deepEqual([r.slices.ms, r.slices.n, r.tailMs], [250, 8, 0], why);
    assert.ok(r.slices.minAnswered! >= Math.floor(fps / 4 - 1e-6) && r.slices.maxAnswered! <= Math.ceil(fps / 4 + 1e-6), why);
    near(r.firstAnswerAtMs, phase * wait, 0.011, why);
  }
});

test('2. ticks are the display, sent is the pacing: 60 a second on a 144 Hz display', () => {
  const h = new Host(144, 60);
  h.row(2000);
  const r = h.row(4000);
  near(r.ticks, 288, 1, 'ticks');
  near(r.tickGap?.p50, 1000 / 144, 0.01, 'tick p50');
  assert.ok(r.sentGap!.p95 <= 21 && r.sentGap!.p50 >= 13.8, 'two or three refreshes');
  assert.deepEqual([r.width, r.height], [100, 50]);
});

// ── 3 ────────────────────────────────────────────────────────────────────────

test('3. the same stutter at 60 and at 30 differs only by the rate', () => {
  for (const every of [3, 4, 5, 8]) for (const phase of [0, 0.5]) {
    const [at60, at30] = [60, 30].map((fps) => {
      const v = 1000 / fps;
      const at = times(() => v, phase * v).filter((_, i) => i % every !== every - 1);
      const r = rowOf(at);
      const why = `every ${every}th skipped at ${fps}, phase ${phase}`;
      near(r.answeredPerSec, fps * (every - 1) / every, 1, why);
      if (every > 3) near(r.answerGap?.p50, v, 0.011, why); // at 3 both waits are equally common
      near(r.answerGap?.p95, 2 * v, 0.011, why);
      near(r.answerGap?.max, 2 * v, 0.011, why);
      assert.deepEqual(r.slices, countSlices(at), why);
      return r;
    });
    near(at60!.answered / 2, at30!.answered, 1, 'half the pictures');
    near(at60!.answerGap!.max / 1, at30!.answerGap!.max / 2, 0.011, 'half the wait');
    assert.deepEqual(Object.keys(at60!), Object.keys(at30!));
  }
});

// ── 4 ────────────────────────────────────────────────────────────────────────

test('4. a freeze is measured in full in the row it ends in, and so far at each boundary before', () => {
  for (const freeze of [300, 380, 600, 900, 5000]) {
    for (const start of [2100, 3000, ...(freeze < 1900 ? [4000 - freeze / 2, 4000 - freeze + 40] : []), 3960, 3990, 4000]) {
      const h = new Host();
      const thaw = start + freeze;
      h.frozen = (t) => (t >= start && t < thaw ? thaw : null);
      const why = `${freeze} ms from ${start}`;
      let ended = 0;
      for (let end = 2000; end <= 12_000; end += 2000) {
        const r = h.row(end);
        if (end > start + 25 && end < thaw) {
          near(r.oldestWaitingMs, end - start, 25, `${why}, boundary ${end}`);
          assert.ok(r.waitingAtEnd >= 1, why);
        }
        if (thaw > end - 2000 && thaw <= end) {
          ended++;
          near(r.longestWaitMs, freeze, 25, `${why}, row to ${end}`);
          near(r.answerGap?.max, freeze, 40, why);
        } else if (r.longestWaitMs !== null) {
          near(r.longestWaitMs, 5, 0.011, `${why}: no other row has it`);
        }
      }
      assert.equal(ended, 1, why);
    }
  }
});

/** `count` frames sent every half second from 500 ms, then an answer to `upTo`. */
function answerOne(count: number, upTo: number) {
  const c = createVizCost('a', 0, 1);
  for (let seq = 1; seq <= count; seq++) addSent(c, seq, seq * 500, 1, 1);
  const end = count * 500;
  addDrawn(c, { ...OK, seq: upTo }, end);
  return { c, end, r: takeRow(c, end) };
}

test('4. with up to 128 frames waiting, whichever is answered leaves the next one\'s wait exact', () => {
  for (const count of [2, 63, 64, 65, 66, 100, 127, 128]) for (let upTo = 1; upTo < count; upTo++) {
    const { r, end } = answerOne(count, upTo);
    assert.deepEqual([r.longestWaitMs, r.waitingAtEnd, r.oldestWaitingMs], [end - 500, count - upTo, end - (upTo + 1) * 500], `${upTo} of ${count}`);
  }
});

test('4. never more than 128 waiting, answered in any order of pieces: every wait is exact', () => {
  let seed = 13;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const c = createVizCost('a', 0, 1);
  const sent: number[] = [0];
  let t = 0, seq = 0, done = 0;
  for (let step = 0; step < 3000; step++) {
    for (let n = Math.floor(rnd() * (129 - (seq - done))); n > 0; n--) addSent(c, ++seq, sent[seq] = t += 500, 1, 1);
    t += 7;
    const upTo = done + 1 + Math.floor(rnd() * (seq - done));
    const want = upTo <= seq ? t - sent[done + 1]! : null;
    if (upTo <= seq) { addDrawn(c, { ...OK, seq: upTo }, t); done = upTo; }
    const r = takeRow(c, t);
    assert.deepEqual([r.longestWaitMs, r.waitingAtEnd, r.oldestWaitingMs], [want, seq - done, done < seq ? t - sent[done + 1]! : null], `step ${step}`);
  }
});

test('4. beyond 128 only a frame in the middle is forgotten, and the wait is then counted from a later one', () => {
  for (const [upTo, from] of [[1, 2], [63, 64], [64, 137], [100, 137], [136, 137], [150, 151]] as const) {
    const { r, end } = answerOne(200, upTo);
    assert.equal(r.oldestWaitingMs, end - from * 500, `answered to ${upTo}`);
  }
});

test('4. only the oldest frame answered after 40 s, the rest at 50 s in the next row', () => {
  const c = createVizCost('a', 0, 1);
  let seq = 0;
  addSent(c, ++seq, 0, 1, 1); addSent(c, ++seq, 16, 1, 1);
  for (let t = 516; t < 40_000; t += 500) addSent(c, ++seq, t, 1, 1);
  addDrawn(c, { ...OK, seq: 1 }, 40_000);
  const first = takeRow(c, 40_100);
  assert.deepEqual([first.longestWaitMs, first.oldestWaitingMs], [40_000, 40_100 - 16]);
  for (let t = 40_516; t < 50_000; t += 500) addSent(c, ++seq, t, 1, 1);
  addDrawn(c, { ...OK, seq }, 50_000);
  const next = takeRow(c, 50_100);
  assert.deepEqual([next.longestWaitMs, next.waitingAtEnd], [49_984, 0]);
});

// ── 5 ────────────────────────────────────────────────────────────────────────

test('5. a rate that changes inside the row shows as a spread between slices', () => {
  for (const [a, b] of [[60, 30], [144, 60], [60, 54]] as const) for (const at of [300, 700, 1100, 1800]) {
    const list = times((t) => 1000 / (t < at ? a : b));
    const r = rowOf(list);
    const why = `${a} then ${b} at ${at}`;
    assert.deepEqual(r.slices, countSlices(list), why);
    near(r.slices.maxAnswered, a / 4, 1, why);
    // The last slice of a change at 1.8 s still holds 50 ms of the old rate.
    near(r.slices.minAnswered, at === 1800 ? a * 0.05 + b * 0.2 : b / 4, 1, why);
    assert.equal(r.answeredPerSec, list.length / 2, 'the quotient is just the quotient');
  }
});

test('5. alternation: slices show it from 400 ms up, and the waits show it at any speed', () => {
  for (const every of [100, 250, 400]) for (const phase of [0, 60, 125]) {
    const list = times((t) => 1000 / (Math.floor((t + phase) / every) % 2 ? 30 : 60));
    const r = rowOf(list);
    const why = `every ${every}, phase ${phase}`;
    assert.deepEqual(r.slices, countSlices(list), why);
    near(r.answerGap?.p50, 1000 / 60, 0.011, why);
    near(r.answerGap?.p95, 1000 / 30, 0.011, why);
    if (every === 400) assert.ok(r.slices.maxAnswered! >= 14 && r.slices.minAnswered! <= 9, why);
  }
});

test('5. a ramp from 20 to 100 a second', () => {
  const list = times((t) => 1000 / (20 + 0.04 * t));
  const r = rowOf(list);
  assert.deepEqual(r.slices, countSlices(list));
  assert.ok(r.slices.minAnswered! <= 7 && r.slices.maxAnswered! >= 23);
  assert.equal(r.answeredPerSec, list.length / 2);
});

// ── 6 ────────────────────────────────────────────────────────────────────────

test('6. hidden for 30 s with zero, one or two frames unanswered, then shown', () => {
  for (const owed of [0, 1, 2]) for (const lateFirst of [true, false]) {
    const why = `${owed} owed, late answer ${lateFirst ? 'before' : 'after'} the next send`;
    const c = createVizCost('a', 0, 1);
    let seq = 0;
    for (let t = 0; t < 1900; t += 20) { addTick(c, t, t); addSent(c, ++seq, t, 1, 1); addDrawn(c, { ...OK, seq }, t + 5); }
    for (let i = 0; i < owed; i++) { addTick(c, 1900 + i * 20, 1900 + i * 20); addSent(c, ++seq, 1900 + i * 20, 1, 1); }
    const before = takeRow(c, 2000);
    assert.deepEqual([before.waitingAtEnd, before.oldestWaitingMs], [owed, owed ? 100 : null], why);
    for (let end = 4000; end <= 32_000; end += 2000) {
      const r = takeRow(c, end);
      assert.deepEqual([r.ticks, r.sent, r.answered, r.longestWaitMs], [0, 0, 0, null], why);
      assert.deepEqual([r.waitingAtEnd, r.oldestWaitingMs], [owed, owed ? end - 1900 : null], why);
      assert.deepEqual([r.tickGap, r.sentGap, r.answerGap, r.ms, r.slices.emptyCount], [null, null, null, null, 8], why);
    }
    const late = () => { if (owed) addDrawn(c, { ...OK, seq }, 32_100); };
    const owedSeq = seq;
    addTick(c, 32_100, 32_100);
    if (lateFirst) late();
    addSent(c, ++seq, 32_100, 1, 1);
    if (!lateFirst && owed) addDrawn(c, { ...OK, seq: owedSeq }, 32_100);
    addDrawn(c, { ...OK, seq }, 32_105);
    const r = takeRow(c, 34_000);
    assert.deepEqual([r.ticks, r.sent, r.answered, r.waitingAtEnd], [1, 1, owed ? 2 : 1, 0], why);
    assert.equal(r.longestWaitMs, owed ? 32_100 - 1900 : 5, why);
    assert.equal(r.tickGap?.max, 32_100 - (owed ? 1880 + owed * 20 : 1880), why);
  }
});

test('6. hidden in the middle of a row: nothing ticks, and the slices are empty', () => {
  const h = new Host();
  h.row(2000);
  h.hidden = (t) => t >= 2500 && t < 3500;
  const r = h.row(4000);
  near(r.ticks, 60, 1, 'ticks'); near(r.sent, 60, 1, 'sent'); near(r.answered, 60, 1, 'answered');
  near(r.tickGap?.max, 1000, 20, 'the gap');
  // The answer to the last frame lands just after hiding, in the third slice.
  assert.equal(r.slices.emptyCount, 3);
  assert.equal(r.longestWaitMs, 5);
});

test('6. the app\'s own thread blocked for 1.5 s: a tick gap as long as the wait', () => {
  const h = new Host();
  h.row(2000);
  // From just after a frame was sent, so its answer has to queue.
  h.blocked = (t) => (t >= 2286 && t < 3786 ? 3786 : null);
  const r = h.row(4000);
  near(r.tickGap?.max, 1500, 35, 'ticks stopped too');
  near(r.sentGap?.max, 1500, 35, 'nothing was sent');
  near(r.longestWaitMs, 1500, 20, 'the answer was heard late');
  near(r.ticks, 30, 1, 'ticks'); near(r.sent, 30, 1, 'sent');
});

// ── 7 ────────────────────────────────────────────────────────────────────────

test('7. a held picture redrawn every 3 s or every 700 ms', () => {
  for (const every of [3000, 700]) {
    const c = createVizCost('a', 0, 1);
    let seq = 0, next = 100, total = 0;
    for (let end = 2000; end <= 14_000; end += 2000) {
      let n = 0;
      for (; next < end; next += every, n++) { addTick(c, next, next); addSent(c, ++seq, next, 1, 1); addDrawn(c, { ...OK, seq }, next + 3); }
      const r = takeRow(c, end);
      total += r.answered;
      assert.deepEqual([r.ticks, r.sent, r.answered, r.waitingAtEnd], [n, n, n, 0]);
      if (n && seq > n) assert.equal(r.answerGap?.max, every);
      assert.equal(r.longestWaitMs, n ? 3 : null);
      assert.equal(r.slices.emptyCount, 8 - n);
    }
    assert.equal(total, seq);
  }
});

// ── 9 ────────────────────────────────────────────────────────────────────────

test('9. a row knows its own length, and the quotients follow it', () => {
  const c = createVizCost('a', 1400, 1);
  let seq = 0;
  const play = (from: number, to: number) => { for (const t of times(() => 20, from, to)) { addSent(c, ++seq, t, 1, 1); addDrawn(c, { ...OK, seq }, t); } };
  let from = 1400;
  // A first row, a throttled one, a short one, one with a tail, one of a slice exactly, one under it.
  for (const [ms, n, tail] of [[600, 2, 100], [5000, 20, 0], [300, 1, 50], [2100, 8, 100], [250, 1, 0], [240, 0, 240], [0, 0, 0]] as const) {
    play(from, from + ms);
    from += ms;
    const r = takeRow(c, from);
    assert.deepEqual([r.elapsedMs, r.slices.n, r.tailMs], [ms, n, tail]);
    if (n === 0) assert.equal(r.tailAnswered, r.answered);
    assert.equal(r.firstRow, from === 2000, 'only the row that began with the surface');
    if (ms < 250) assert.deepEqual([r.answeredPerSec, r.sentPerSec, r.slices.minAnswered, r.slices.maxAnswered], [null, null, null, null]);
    else {
      near(r.answeredPerSec, r.answered / (ms / 1000), 0.006, `${ms} ms`);
      near(r.answeredPerSec, 50, 2, `${ms} ms`);
      assert.equal(r.sentPerSec, r.answeredPerSec);
    }
  }
});

test('9. a row has quotients exactly when it has a slice, whatever its length rounds to', () => {
  for (const start of [0, 2000.1]) for (const [ms, n] of [[249.99, 0], [249.996, 0], [250, 1], [250.004, 1]] as const) {
    const c = createVizCost('a', start, 1);
    addSent(c, 1, start, 1, 1); addDrawn(c, { ...OK, seq: 1 }, start);
    const r = takeRow(c, start + ms);
    assert.deepEqual([r.slices.n, r.answeredPerSec, r.sentPerSec], n ? [1, 4, 4] : [0, null, null], `${ms} ms from ${start}`);
  }
});

test('9. a first row starts at its first frame, so its quotient reads high', () => {
  const c = createVizCost('a', 1600, 1);
  const list = times(() => 1000 / 12, 1600, 4000);
  const play = (from: number, to: number) => list.forEach((t) => { if (t >= from && t < to) addDrawn(c, OK, t); });
  play(1600, 2000);
  const first = takeRow(c, 2000);
  play(2000, 4000);
  const next = takeRow(c, 4000);
  assert.deepEqual([first.firstRow, first.answeredPerSec, next.firstRow, next.answeredPerSec], [true, 12.5, false, 12]);
});

test('9. a row that was started over is not a first row', () => {
  const c = createVizCost('a', 0, 1);
  restartRow(c, 500);
  assert.equal(takeRow(c, 2500).firstRow, false);
});

test('9. first and last answer are different times', () => {
  const c = createVizCost('a', 1000, 1);
  for (const t of [1300, 1700, 2650]) addDrawn(c, OK, t);
  const r = takeRow(c, 3000);
  assert.deepEqual([r.firstAnswerAtMs, r.lastAnswerAtMs], [300, 1650]);
  addDrawn(c, OK, 3040);
  const next = takeRow(c, 5000);
  assert.deepEqual([next.firstAnswerAtMs, next.lastAnswerAtMs], [40, 40]);
});

// ── slices and what is left over ─────────────────────────────────────────────

test('a sampler a little early or late moves the last slice into the tail, and loses nothing', () => {
  const whole = times(() => 1000 / 60, 5);
  const hole = whole.filter((t) => t < 1752);
  for (const [why, list] of [['steady', whole], ['a hole at the end', hole]] as const) {
    for (const ms of [1990, 1999.9, 2000.1, 2010]) {
      const inRow = times(() => 1000 / 60, 5, ms).filter((t) => list === whole || t < 1752);
      const r = rowOf(inRow, ms);
      const n = ms < 2000 ? 7 : 8;
      assert.deepEqual(r.slices, countSlices(inRow, ms), `${why}, ${ms}`);
      assert.equal(r.slices.n, n);
      near(r.tailMs, ms - n * 250, 0.0051, `${why}, ${ms}`);
      assert.equal(r.tailAnswered, inRow.filter((t) => t >= n * 250).length, `${why}, ${ms}`);
      if (list === hole) {
        // Seen as an empty slice or as an empty tail, never not at all.
        assert.equal(r.slices.emptyCount, n - 7);
        assert.equal(r.tailAnswered, n === 7 ? r.answered - countIn(inRow, 0, 1750) : 0);
      }
    }
  }
});
const countIn = (at: number[], from: number, to: number) => at.filter((t) => t >= from && t < to).length;

test('slices and tail together hold every answer', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  for (const ms of [240, 1999.9, 2000.1, 3111]) {
    const at = times(() => 1 + 60 * rnd(), 0, ms);
    const r = rowOf(at, ms);
    const n = Math.floor(ms / 250);
    assert.deepEqual([r.slices.n, r.tailAnswered], [n, at.filter((t) => t >= n * 250).length]);
    assert.equal(countIn(at, 0, n * 250) + r.tailAnswered, r.answered);
  }
});

test('a row of exactly 2 s has eight slices wherever the clock stands', () => {
  for (const start of [0.1, 2000.1, 123_456.7, 7_654_321.3]) {
    const c = createVizCost('a', start, 1);
    addDrawn(c, OK, start + 250);
    const r = takeRow(c, start + 2000);
    assert.deepEqual([r.slices.n, r.slices.emptyCount, r.tailMs, r.tailAnswered], [8, 7, 0, 0], `${start}`);
  }
});

test('60 a second with a millisecond of wobble: slices of 14 to 16', () => {
  let seed = 5;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  let least = 99, most = 0;
  for (let run = 0; run < 20; run++) {
    const at = Array.from({ length: 120 }, (_, k) => Math.max(0, (k * 1000) / 60 + (rnd() - 0.5) * 2)).sort((a, b) => a - b);
    const { slices } = rowOf(at);
    least = Math.min(least, slices.minAnswered!);
    most = Math.max(most, slices.maxAnswered!);
  }
  assert.deepEqual([least, most], [14, 16]);
});

// ── ticks: when the frame began, and when the callback ran ───────────────────

test('late callbacks show in tickLate and leave tickGap alone', () => {
  const c = createVizCost('a', 0, 1);
  const lates = [0.1, 0.1, 5, 0.1, 9, 0.1, 0.1, 0.1, 0.1, 0.1];
  for (let i = 0; i < 120; i++) addTick(c, i * 16 + lates[i % 10]!, i * 16);
  const r = takeRow(c, 2000);
  assert.deepEqual(r.tickGap, { min: 16, p50: 16, p95: 16, max: 16 });
  assert.deepEqual(r.tickLate, { p50: 0.1, p95: 9, max: 9 });
});

test('a frame the display missed shows in tickGap', () => {
  const c = createVizCost('a', 0, 1);
  for (let i = 0; i < 100; i++) if (i !== 50) addTick(c, i * 10 + 1, i * 10);
  assert.deepEqual(takeRow(c, 1000).tickGap, { min: 10, p50: 10, p95: 10, max: 20 });
});

test('without a frame timestamp a tick is counted and nothing else is said', () => {
  const c = createVizCost('a', 0, 1);
  addTick(c, 1, null); addTick(c, 17, null);
  const r = takeRow(c, 2000);
  assert.deepEqual([r.ticks, r.tickGap, r.tickLate], [2, null, null]);
  addTick(c, 2010, 2009); addTick(c, 2020, null); addTick(c, 2041, 2040);
  const next = takeRow(c, 4000);
  assert.deepEqual([next.ticks, next.tickGap, next.tickLate?.max], [3, null, 1], 'no gap across a tick of unknown time');
});

test('a clock that runs ahead of the callback is not negative lateness', () => {
  const c = createVizCost('a', 0, 1);
  addTick(c, 10, 10.4);
  assert.deepEqual(takeRow(c, 2000).tickLate, { p50: 0, p95: 0, max: 0 });
});

// ── 13 ───────────────────────────────────────────────────────────────────────

/** A bucket: a 24th of a doubling. */
const WIDTH = 2 ** (1 / 24);

/** Tick waits of these lengths, as the row reports them. */
function gapsOf(waits: number[]) {
  const c = createVizCost('a', 0, 1);
  let t = 0;
  tickAt(c, 0);
  for (const w of waits) tickAt(c, (t += w));
  return takeRow(c, t).tickGap!;
}

/** The same, by sorting them. */
function sortedGaps(waits: number[]) {
  const s = [...waits].sort((a, b) => a - b);
  const rank = (q: number) => s[Math.ceil(q * s.length) - 1]!;
  return { min: s[0]!, p50: rank(0.5), p95: rank(0.95), max: s.at(-1)! };
}

function checkGaps(waits: number[], why: string) {
  const got = gapsOf(waits), want = sortedGaps(waits);
  for (const k of ['p50', 'p95'] as const) {
    assert.ok(Math.max(got[k] / want[k], want[k] / got[k]) <= WIDTH + 0.0051 / want[k], `${why}: ${k} ${got[k]} for ${want[k]}`);
  }
  near(got.min, want.min, 0.0051, `${why}: min`);
  near(got.max, want.max, 0.0051, `${why}: max`);
  assert.ok(got.min <= got.p50 && got.p50 <= got.p95 && got.p95 <= got.max, why);
  return got;
}

test('13. p50 and p95 are within 3% of the exact ones, and min and max are exact', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const spreads: [string, () => number][] = [
    ['even', () => 1 + 99 * rnd()],
    ['exponential', () => 0.3 - 40 * Math.log(1 - rnd() * 0.999)],
    ['log', () => 0.3 * 2 ** (14 * rnd())],
    ['two rates', () => (rnd() < 0.8 ? 16.67 : 33.33)],
    ['wobbling refresh', () => 6.94 + (rnd() - 0.5)],
  ];
  assert.ok(WIDTH < 1.03);
  for (const [why, pick] of spreads) for (const n of [1, 2, 9, 200, 3000]) checkGaps(Array.from({ length: n }, pick), `${why}, ${n}`);
});

test('13. a 60 cap on a display of about 500 Hz: 16, 16, 18 ms', () => {
  for (const hz of [499.9, 500, 500.1]) {
    const g = checkGaps(Array.from({ length: 120 }, (_, i) => (i % 3 < 2 ? 8 : 9) * 1000 / hz), `${hz} Hz`);
    near(g.p50, 16, 0.02, `${hz} Hz p50`); near(g.p95, 18, 0.02, `${hz} Hz p95`);
  }
});

test('13. a 60 Hz display with 3 ms of wobble', () => {
  let seed = 3;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const g = checkGaps(Array.from({ length: 600 }, () => 16.67 + (rnd() - 0.5) * 6), 'wobble');
  assert.ok(g.p95 - g.p50 > 2, 'the wobble shows');
});

test('13. 60 and 54 a second in turn', () => {
  const waits = times((t) => (Math.floor(t / 100) % 2 ? 1000 / 54 : 1000 / 60)).map((t, i, all) => (i ? t - all[i - 1]! : 1000 / 60));
  const g = checkGaps(waits, 'alternating');
  assert.ok(g.p95 / g.p50 > 1.08, 'the two rates are apart');
});

test('13. a hair either side of a bucket edge moves a percentile by less than one bucket', () => {
  let seed = 9;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  for (const edge of [16, 16 * WIDTH, 4 * WIDTH ** 7]) for (let run = 0; run < 100; run++) {
    // Many on the edge, and others anywhere in the two buckets beside it.
    const [below, on, above] = [0, 0, 0].map(() => Math.floor(rnd() * 60));
    const waits = [
      ...Array.from({ length: below! }, () => edge / WIDTH ** rnd()),
      ...Array.from({ length: on! + 1 }, () => edge),
      ...Array.from({ length: above! }, () => edge * WIDTH ** rnd()),
    ];
    const [a, b] = [0.0001, -0.0001].map((by) => gapsOf(waits.map((w) => w + by)));
    for (const k of ['p50', 'p95'] as const) {
      const off = Math.max(a![k] / b![k], b![k] / a![k]);
      assert.ok(off <= WIDTH + 0.012 / edge, `edge ${edge}, run ${run}: ${k} ${a![k]} and ${b![k]}`);
    }
  }
});

test('13. a few waits at the other end of the buckets beside an edge do not pull it along', () => {
  const run = (by: number) => gapsOf([...Array<number>(49).fill(16 / 1.028), 16, ...Array<number>(50).fill(16 * 1.028)].map((w) => w + by)).p50;
  near(run(0.001), 16, 0.012, 'the one on the edge, from above');
  near(run(-0.001), 16, 0.012, 'and from below');
});

test('13. one odd wait among 119 even ones leaves p50 and p95 where they were', () => {
  for (const at of [0, 60, 119]) for (const odd of [16.46, 15.99]) {
    const waits = Array.from({ length: 120 }, (_, i) => (i === at ? odd : 16.02));
    assert.deepEqual(gapsOf(waits), sortedGaps(waits), `${odd} at ${at}`);
  }
});

test('13. two waits in turn that share a bucket read as their mean, less than a bucket from the exact ones', () => {
  const waits = Array.from({ length: 120 }, (_, i) => (i % 2 ? 16.44 : 16.02));
  assert.deepEqual(sortedGaps(waits), { min: 16.02, p50: 16.02, p95: 16.44, max: 16.44 });
  // Buckets cannot tell these two apart; min and max do.
  assert.deepEqual(checkGaps(waits, 'in turn'), { min: 16.02, p50: 16.23, p95: 16.23, max: 16.44 });
});

test('13. the lowest and the highest wait of a bucket are exact when the rank is theirs', () => {
  assert.deepEqual(gapsOf([16.02, 16.44]), { min: 16.02, p50: 16.02, p95: 16.44, max: 16.44 });
});

test('13. a row\'s means hold nothing of the row before', () => {
  const c = createVizCost('a', 0, 1);
  let t = 0;
  tickAt(c, 0);
  for (const w of [16.4, 16.05]) {
    for (let i = 0; i < 50; i++) tickAt(c, (t += w));
    assert.deepEqual(takeRow(c, t).tickGap, { min: w, p50: w, p95: w, max: w });
  }
});

test('13. waits 5% apart are told apart', () => {
  assert.deepEqual(gapsOf([...Array<number>(95).fill(16), ...Array<number>(5).fill(16.9)]), { min: 16, p50: 16, p95: 16, max: 16.9 });
});

test('13. outside 0.25 ms to 8.2 s only min and max are exact', () => {
  assert.deepEqual(gapsOf([9000, 12_000, 30_000]), { min: 9000, p50: 17_000, p95: 30_000, max: 30_000 }, 'one bucket for everything longer');
  assert.deepEqual(gapsOf([0.05, 0.07, 0.25]), { min: 0.05, p50: 0.12, p95: 0.25, max: 0.25 }, 'one for everything shorter');
  assert.deepEqual(gapsOf([3000, 5000]), { min: 3000, p50: 3000, p95: 5000, max: 5000 });
});

test('13. the ends of the range are not mixed with what is beyond them', () => {
  assert.deepEqual(gapsOf([8000, 8010, 8020, 20_000]), { min: 8000, p50: 8010, p95: 20_000, max: 20_000 });
  checkGaps([8190, 8195, 8200, 8200, 20_000, 20_000, 20_000], 'just inside the top');
  checkGaps([0.01, 0.01, 0.251, 0.252, 0.253], 'just inside the bottom');
});

// ── what a bundle may send ───────────────────────────────────────────────────

test('bundle figures belong to the row they came in', () => {
  const c = createVizCost('a', 0, 1);
  addDrawn(c, { ...OK, gpuMs: 4, level: 1, scale: 0.85 }, 10);
  const r = takeRow(c, 2000);
  assert.deepEqual([r.gpuMs, r.level, r.scale], [4, 1, 0.85]);
  addDrawn(c, OK, 2010);
  const next = takeRow(c, 4000);
  assert.deepEqual([next.gpuMs, next.level, next.scale], [null, null, null]);
});

test('whatever a bundle sends, the figures stay sane and small', () => {
  const c = createVizCost('a', 0, 1);
  addSent(c, 1, 0, 1, 1);
  const junk = [null, undefined, 7, 'x', {}, { ms: NaN, ran: 1 }, { ms: -5, ran: 1, threw: 9 }, { ms: '9', ran: '1' }, { ran: 1.5 }, { ran: -1 },
    { ran: Infinity }, { seq: 99 }, { seq: 0.5 }, { seq: 0 }, { ms: Infinity, gpuMs: -1, level: 1e9, scale: 1e9 }, { ms: 1e12, ran: 1, threw: NaN }];
  junk.forEach((m, i) => addDrawn(c, m, i * 100));
  const r = takeRow(c, 2000);
  assert.deepEqual([r.answered, r.handled, r.errors, r.noHandler], [junk.length, 2, 1, 0]);
  assert.deepEqual([r.ms, r.maxMs, r.gpuMs, r.level, r.scale], [10_000, 10_000, 0, 99, 8]);
  assert.deepEqual([r.longestWaitMs, r.waitingAtEnd], [null, 1], 'none of them named the frame that was sent');
  const size = JSON.stringify(c).length;
  for (let i = 0; i < 50_000; i++) addDrawn(c, { ms: 0 }, 2000 + i);
  assert.ok(JSON.stringify(c).length < size + 200, 'a flood of answers takes no more memory');
});

test('perf debug switched on halfway: frames from before are not waited for', () => {
  const c = createVizCost('a', 0, 1);
  addDrawn(c, { ...OK, seq: 5000 }, 90);
  addSent(c, 5001, 100, 1, 1);
  addDrawn(c, { ...OK, seq: 4999 }, 101);
  addDrawn(c, { ...OK, seq: 5001 }, 110);
  const r = takeRow(c, 2000);
  assert.deepEqual([r.answered, r.longestWaitMs, r.waitingAtEnd, r.oldestWaitingMs], [3, 10, 0, null]);
});

test('two frames merged into one picture: the older one\'s wait counts', () => {
  const c = createVizCost('a', 0, 1);
  addSent(c, 1, 0, 1, 1); addSent(c, 2, 16, 1, 1);
  addDrawn(c, { ...OK, seq: 2 }, 30);
  const r = takeRow(c, 2000);
  assert.deepEqual([r.sent, r.answered, r.longestWaitMs, r.waitingAtEnd], [2, 1, 30, 0]);
});
