// Keeps a slow visualizer in time with the music. The frame runs in its own
// process, so nothing slows the host's loop down when it cannot keep up: posted
// frames queued, and the picture drifted seconds behind the sound. The host now
// waits for `drawn` answers and simply skips a frame while too many are out.

/** Two, so the next frame is already there when the last one finishes. */
export const MAX_OUTSTANDING = 2;
/** Post again after this long without an answer, in case one got lost. */
export const ACK_TIMEOUT_MS = 500;

export function createFrameLedger() {
  let last = 0;
  let answered = 0;
  let sentAt = 0;
  return {
    /** Record a post and get its number. Numbers never repeat, so an answer
     *  from before a reset cannot be mistaken for a new one. */
    sent(now: number): number {
      sentAt = now;
      return ++last;
    },
    drawn(seq: number): void {
      if (Number.isInteger(seq) && seq > answered && seq <= last) answered = seq;
    },
    full(now: number): boolean {
      return last - answered >= MAX_OUTSTANDING && now - sentAt < ACK_TIMEOUT_MS;
    },
    /** The frame was (re)started and will never answer for what came before. */
    reset(): void {
      answered = last;
    },
  };
}
