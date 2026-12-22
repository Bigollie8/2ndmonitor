import { isAppHidden, subscribeVisibility } from './framePace';
import { isRateLimited } from './pollHealth';
import { subscribeWake } from './wake';

/** setTimeout degrades to 0 past this. */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** Pollers at least this slow retry sooner than their interval when they fail. */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;

/** Delay before the next poll after `failures` consecutive errors.
 *
 *  A slow poller retries after 30 s, doubling to at most 5 minutes and never
 *  past its own interval: a laptop that wakes before its Wi-Fi must not leave a
 *  6-hour tile empty for half a day (weather.rs does the same). Fast pollers,
 *  and any source that is limiting requests, back off from their interval
 *  instead, up to 8x, so a struggling server is left alone. */
export function backoffDelay(baseMs: number, failures: number, limited = false): number {
  if (failures <= 0) return Math.min(baseMs, MAX_TIMEOUT_MS);
  if (limited || baseMs < RETRY_BASE_MS) return Math.min(baseMs * 2 ** Math.min(3, failures), MAX_TIMEOUT_MS);
  return Math.min(RETRY_BASE_MS * 2 ** Math.min(10, failures - 1), RETRY_MAX_MS, baseMs);
}

/** Share of a retry delay that is randomised, so tiles that failed together
 *  don't all come back in the same instant. */
const RETRY_JITTER = 0.2;
/** Refires after a wake-up are spread over this long. */
const WAKE_SPREAD_MS = 3_000;

/** Own one non-overlapping polling generation. Kept independent of React so
 * native hide/resume, delayed responses and teardown can be exercised. */
export function startPollLoop<T>(options: {
  fetcher: () => Promise<T>;
  intervalMs: number;
  /** The source has an allowance to protect: always back off the long way. */
  quota?: boolean;
  onData: (data: T) => void;
  onError: (error: unknown) => void;
}): () => void {
  let stopped = false;
  let inFlight = false;
  let dueWhileHidden = false;
  let failures = 0;
  let limited = false;
  let dueAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const fire = () => {
    if (stopped || inFlight) return;
    if (isAppHidden()) { dueWhileHidden = true; return; }
    dueWhileHidden = false;
    void load();
  };
  const schedule = (delay: number) => {
    clearTimeout(timer);
    dueAt = Date.now() + delay;
    timer = setTimeout(fire, delay);
  };
  const load = async () => {
    inFlight = true;
    try {
      const data = await options.fetcher();
      if (stopped) return;
      failures = 0;
      limited = false;
      options.onData(data);
    } catch (error) {
      if (stopped) return;
      failures++;
      limited = !!options.quota || isRateLimited(error instanceof Error ? error.message : String(error));
      options.onError(error);
    } finally {
      inFlight = false;
    }
    if (stopped) return;
    const delay = backoffDelay(options.intervalMs, failures, limited);
    schedule(failures > 0 ? delay * (1 - RETRY_JITTER * Math.random()) : delay);
  };
  const unsubscribe = subscribeVisibility(() => {
    if (dueWhileHidden && !isAppHidden()) fire();
  });
  // Network back, or awake again: retry what failed and catch up what sleep made
  // overdue. A source that is limiting requests keeps to its own schedule.
  const unsubscribeWake = subscribeWake(() => {
    if (stopped || inFlight) return;
    if (Date.now() >= dueAt || (failures > 0 && !limited)) schedule(Math.random() * WAKE_SPREAD_MS);
  });
  fire();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe();
    unsubscribeWake();
  };
}
