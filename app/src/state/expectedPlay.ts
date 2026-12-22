// What the play button should show between a press and the player admitting it.
// Rust reports playback every 2 s and nothing hurries it after a press, so the
// button used to sit on the old icon long enough to be pressed again.
import { useEffect, useSyncExternalStore } from 'react';
import { mediaControls, type Playback } from './tauri';

export interface ExpectedPlay { playing: boolean; until: number }

/** Two reports and a bit. Any shorter and a correct guess would flip back
 *  before the report that confirms it. */
export const EXPECT_MS = 5000;

export function shownPlaying(reported: boolean, expected: ExpectedPlay | null, now: number): boolean {
  return expected && now < expected.until ? expected.playing : reported;
}

// Shared: every transport on screen steers the same player.
let expected: ExpectedPlay | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function expect(next: ExpectedPlay | null) {
  clearTimeout(timer);
  expected = next;
  if (next) timer = setTimeout(() => expect(null), EXPECT_MS);
  for (const l of listeners) l();
}

/** Whether to show the player as playing, and the press that toggles it. */
export function usePlayToggle(
  playback: Playback | null | undefined,
  onResult?: (error: string | null) => void,
): [playing: boolean, toggle: () => void] {
  const pending = useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => expected,
  );
  const reported = playback?.playing === true;
  useEffect(() => { if (pending && pending.playing === reported) expect(null); }, [pending, reported]);
  const playing = playback ? shownPlaying(reported, pending, performance.now()) : false;
  return [playing, () => {
    // With no player there is nothing to expect: the press may start nothing.
    if (playback) expect({ playing: !playing, until: performance.now() + EXPECT_MS });
    void mediaControls.togglePlayPause().then((error) => {
      // A refused press changes nothing, so stop showing that it did.
      if (error) expect(null);
      onResult?.(error);
    });
  }];
}
