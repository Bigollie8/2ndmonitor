import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setWindowHidden } from './framePace';
import { startFrameLoop, wakeFrameLoops } from './frameLoop';

let queue: { id: number; cb: (now: number) => void }[] = [];
let nextId = 1;
Object.assign(globalThis, {
  requestAnimationFrame: (cb: (now: number) => void) => { queue.push({ id: nextId, cb }); return nextId++; },
  cancelAnimationFrame: (id: number) => { queue = queue.filter((f) => f.id !== id); },
});
const frame = () => { const due = queue; queue = []; for (const f of due) f.cb(0); return due.length; };
beforeEach(() => { queue = []; });

test('a loop parks when its tick has nothing to do and resumes on a wake', () => {
  let busy = true, ticks = 0;
  const loop = startFrameLoop(() => { ticks++; return busy; });
  frame(); frame();
  busy = false;
  frame();
  assert.equal(frame(), 0, 'parked: nothing scheduled');
  assert.equal(ticks, 3);
  busy = true;
  wakeFrameLoops(); loop.wake();
  assert.equal(queue.length, 1, 'two wakes schedule one frame');
  frame();
  assert.equal(queue.length, 1, 'running again');
  loop.stop();
  assert.equal(queue.length, 0);
});

test('the window coming back wakes a parked loop; a stopped one stays stopped', () => {
  const loop = startFrameLoop(() => false);
  frame();
  setWindowHidden(true); frame();
  setWindowHidden(false);
  assert.equal(queue.length, 1);
  loop.stop();
  setWindowHidden(true); setWindowHidden(false); loop.wake(); wakeFrameLoops();
  assert.equal(queue.length, 0);
});

test('a wake during the tick is not lost, and a throw does not end the loop', () => {
  const loop = startFrameLoop(() => { loop.wake(); return false; });
  frame();
  assert.equal(queue.length, 1);
  loop.stop();
  const bad = startFrameLoop(() => { throw new Error('once'); });
  assert.throws(() => frame());
  assert.equal(queue.length, 1);
  bad.stop();
});
