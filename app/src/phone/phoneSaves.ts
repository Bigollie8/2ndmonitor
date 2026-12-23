// Settings changes made on the phone while its link to the PC comes and goes.
import { useEffect, useRef } from 'react';
import { isPhone, onPhoneLinkState, postToShell } from './env';

/** For `useTweaks`: the shell must not load the page again while a change has
 *  not reached the PC (mobile/src/follow.ts). */
export const reportUnsaved = isPhone ? (on: boolean) => postToShell({ type: 'unsaved', on }) : undefined;

/** Save again by itself when the link is back after a save failed. */
export function useSaveOnReconnect(storage: { error: string | null; retry: () => void }): void {
  const latest = useRef(storage);
  latest.current = storage;
  useEffect(() => onPhoneLinkState((s) => {
    if (s === 'ready' && latest.current.error) latest.current.retry();
  }), []);
}
