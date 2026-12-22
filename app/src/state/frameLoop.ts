import { subscribeVisibility } from './framePace';

// ─────────────────────────────────────────────────────────────────────────────
// Animation-frame loops that stop when there is nothing to draw.
//
// A pending requestAnimationFrame makes the renderer run its frame lifecycle on
// every vsync, even if the callback returns at once. Loops that rescheduled
// first and checked second therefore kept the page busy forever. A loop started
// here parks when its tick returns false and schedules nothing until something
// wakes it: real audio arriving, the window coming back, a cap change (all
// through wakeFrameLoops or the visibility signal), or its own `wake`.
// ─────────────────────────────────────────────────────────────────────────────

const loops = new Set<() => void>();

/** Give every parked loop one tick to look again. No-op for running loops. */
export function wakeFrameLoops(): void {
  for (const wake of loops) wake();
}

/** Run `tick` once per animation frame until it returns false, then park. */
export function startFrameLoop(tick: (now: number) => boolean): { wake: () => void; stop: () => void } {
  let raf = 0;
  let stopped = false;
  const wake = () => {
    if (!stopped && !raf) raf = requestAnimationFrame(step);
  };
  const step = (now: number) => {
    raf = 0;
    // A throwing tick keeps its loop, as it did when loops rescheduled first.
    let keep = true;
    try { keep = tick(now); } finally { if (keep) wake(); }
  };
  loops.add(wake);
  const unsubscribe = subscribeVisibility(wake);
  wake();
  return {
    wake,
    stop: () => {
      stopped = true;
      loops.delete(wake);
      unsubscribe();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    },
  };
}
