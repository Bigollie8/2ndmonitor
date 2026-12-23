// When the GPU drops a visualizer's WebGL context (driver update, GPU reset,
// too many contexts) nothing in the frame can bring it back; the fix is a fresh
// frame. Retries back off, and give up when losses keep coming, so a broken
// driver does not turn into an endless reload loop.

const DELAYS_MS = [1_000, 5_000, 30_000];
/** Losses further back than this no longer count against the visualizer. */
const WINDOW_MS = 120_000;

/** Record a loss at `now` in `losses` and return how long to wait before
 *  restarting, or null to stop and ask the user. */
export function restartDelay(losses: number[], now: number): number | null {
  while (losses.length && now - losses[0]! > WINDOW_MS) losses.shift();
  losses.push(now);
  return DELAYS_MS[losses.length - 1] ?? null;
}
