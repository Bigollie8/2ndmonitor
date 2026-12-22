import { useEffect, useRef } from 'react';
import { isTauri } from './tauri';
import { isPhone } from '../phone/env';
import type { HotkeyAction } from './globalHotkeys';

/** What the tray menu and global shortcuts ask the page to do. Sent by
 *  `emit_action` in src-tauri/src/tray.rs; `toggleHub` is handled there. */
export type HubActionId =
  | Exclude<HotkeyAction, 'toggleHub'>
  | 'profile' | 'pauseVisuals' | 'resumeVisuals'
  | 'settings' | 'updates' | 'fullscreen' | 'windowMoved';

export function useHubActions(run: (id: HubActionId, arg: string | null) => void): void {
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    // A phone shows this same page and must not act on the PC's shortcuts.
    if (!isTauri || isPhone) return;
    let cancelled = false;
    let un: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<{ id: HubActionId; arg: string | null }>('hub://action', (e) => runRef.current(e.payload.id, e.payload.arg)))
      .then((off) => { if (cancelled) off(); else un = off; })
      .catch((err) => console.warn('hub actions unavailable:', err));
    return () => { cancelled = true; un?.(); };
  }, []);
}
