/** "Try again now" signal: the network came back, or the PC woke from sleep. */

const CHECK_MS = 15_000;
/** A check that arrives this late means the PC slept. Browsers slow timers in a
 *  hidden page to one a minute, which must not count. */
const SLEPT_MS = 120_000;

const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

export function subscribeWake(listener: () => void): () => void {
  listeners.add(listener);
  if (!stop) {
    const fire = () => { for (const l of [...listeners]) l(); };
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const slept = now - last > SLEPT_MS;
      last = now;
      if (slept) fire();
    }, CHECK_MS);
    const target = typeof window !== 'undefined' ? window : null; // absent in tests
    target?.addEventListener('online', fire);
    stop = () => { clearInterval(timer); target?.removeEventListener('online', fire); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { stop?.(); stop = null; }
  };
}
