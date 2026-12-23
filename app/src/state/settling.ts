/** True while the window is hidden and for a moment after it comes back or the
 *  PC wakes. Polls pause while hidden, so their data looks old until the
 *  catch-up fetch lands, although nothing went wrong. */
import { isAppHidden, subscribeVisibility } from './framePace';
import { subscribeWake } from './wake';

/** Refires after a wake-up are spread over 3 s; the rest is for the fetch. */
export const SETTLE_MS = 10_000;

const listeners = new Set<() => void>();
let settling = false;
let stop: (() => void) | null = null;

export function isSettling(): boolean {
  return settling || isAppHidden();
}

export function subscribeSettling(listener: () => void): () => void {
  listeners.add(listener);
  if (!stop) {
    const emit = () => { for (const l of [...listeners]) l(); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const begin = () => {
      clearTimeout(timer);
      settling = !isAppHidden();
      if (settling) timer = setTimeout(() => { settling = false; emit(); }, SETTLE_MS);
      emit();
    };
    const offVisibility = subscribeVisibility(begin);
    const offWake = subscribeWake(begin);
    stop = () => { clearTimeout(timer); settling = false; offVisibility(); offWake(); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { stop?.(); stop = null; }
  };
}
