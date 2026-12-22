// ─────────────────────────────────────────────────────────────────────────────
// Which preview pictures are known, which are being fetched, and in what order
// the rest are asked for.
//
// Pure module (no React), so the risky parts are node-testable with a plain
// recording stub: a hit skips the fetch, a failure is remembered for a while
// but not forever, two asks for one key share a fetch, and the queue takes the
// newest first and forgets what nobody is waiting for any more.
//
// `PreviewImage.tsx` is a thin effect over it.
// ─────────────────────────────────────────────────────────────────────────────

/** `url` null is a recorded failure, good until `retryAt`. */
interface Entry { url: string | null; retryAt: number }
const cache = new Map<string, Entry>();

/** LRU bound (0.9.5 leak audit): this map held every preview data URL ever
 *  fetched — tens to hundreds of KB each — for the life of the process,
 *  unbounded. 150 comfortably covers a full catalog page plus gallery
 *  browsing; eviction is the same insertion-order Map trick MapView's tile
 *  caches use. A re-fetch after eviction is one read from disk, not a bug. */
const CACHE_CAP = 150;

/** A dropped connection is worth another try soon. */
export const RETRY_MS = 30_000;
/** "There is no picture" will not have changed in half a minute, and asking
 *  for every previewless bundle that often would be constant traffic. */
export const MISSING_RETRY_MS = 60 * 60_000;

/** A server that answered "no picture", or answered with something that is not
 *  one, as opposed to one that could not be reached. The strings are
 *  marketplace.rs's. */
const isMissing = (e: unknown): boolean => /status code 404|is not a /.test(String(e));

function record(key: string, entry: Entry): void {
  cache.delete(key); // re-insert => moves to newest position
  cache.set(key, entry);
  while (cache.size > CACHE_CAP) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Enough to fill a row quickly, few enough that a fast scroll through
 *  hundreds of cards does not open hundreds of requests. */
export const FETCH_CONCURRENCY = 6;

interface Job {
  key: string;
  fetcher: () => Promise<string>;
  promise: Promise<string | null>;
  settle: (url: string | null) => void;
  waiting: number;
}
/** Queued and running jobs both. A cache MISS is not, by itself, exclusive:
 *  two callers can both see one before either has a result (React StrictMode's
 *  double effect does exactly that), so the second shares the first's job. */
const jobs = new Map<string, Job>();
const queue: Job[] = [];
let running = 0;

function pump(): void {
  while (running < FETCH_CONCURRENCY) {
    // Newest first: what just scrolled into view is what is being looked at.
    const job = queue.pop();
    if (!job) return;
    running += 1;
    void job.fetcher()
      .then(
        (url) => { record(job.key, { url, retryAt: Infinity }); return url; },
        (e: unknown) => {
          record(job.key, { url: null, retryAt: Date.now() + (isMissing(e) ? MISSING_RETRY_MS : RETRY_MS) });
          return null;
        },
      )
      .then((url) => {
        running -= 1;
        jobs.delete(job.key);
        job.settle(url);
        pump();
      });
  }
}

/** Synchronous read — no fetch, no promise. `undefined` means nothing is known
 *  (never asked, or a failure old enough to ask again); `null` means it was
 *  asked and has nothing; otherwise the `data:` URL. */
export function peekPreview(key: string): string | null | undefined {
  const hit = cache.get(key);
  if (!hit || (hit.url === null && Date.now() >= hit.retryAt)) return undefined;
  return hit.url;
}

/** When a failed key may be asked for again, or null if it did not fail. */
export function previewRetryAt(key: string): number | null {
  const hit = cache.get(key);
  return hit && hit.url === null ? hit.retryAt : null;
}

/** Resolves to the `data:` URL, or `null` if there is none to be had. Pair
 *  every call with one `releasePreview`, or a card that scrolled away keeps
 *  its place in the queue. */
export function loadPreview(
  key: string,
  fetcher: () => Promise<string>,
): Promise<string | null> {
  const known = peekPreview(key);
  if (known !== undefined) return Promise.resolve(known);

  const existing = jobs.get(key);
  if (existing) { existing.waiting += 1; return existing.promise; }

  let settle: Job['settle'] = () => {};
  const promise = new Promise<string | null>((resolve) => { settle = resolve; });
  const job: Job = { key, fetcher, promise, settle, waiting: 1 };
  jobs.set(key, job);
  queue.push(job);
  pump();
  return promise;
}

/** The caller no longer wants `key`. A job nobody wants is dropped if it has
 *  not started; one that has is left to finish, and its answer is kept. */
export function releasePreview(key: string): void {
  const job = jobs.get(key);
  if (!job) return;
  job.waiting -= 1;
  const at = queue.indexOf(job);
  if (job.waiting > 0 || at < 0) return;
  queue.splice(at, 1);
  jobs.delete(key);
  job.settle(null);
}

const retryListeners = new Set<() => void>();
/** Called when failures have been forgotten, so what is on screen can ask
 *  again without being scrolled away and back. */
export function onPreviewRetry(fn: () => void): () => void {
  retryListeners.add(fn);
  return () => { retryListeners.delete(fn); };
}

/** The network is back, or the user pressed Retry and it worked. */
export function retryFailedPreviews(): void {
  for (const [key, entry] of cache) if (entry.url === null) cache.delete(key);
  for (const fn of retryListeners) fn();
}

/** Test-only: starts from "never attempted" for every key, regardless of what
 *  an earlier test in the same process did. */
export function __resetPreviewCacheForTest(): void {
  cache.clear();
  jobs.clear();
  queue.length = 0;
  running = 0;
}
