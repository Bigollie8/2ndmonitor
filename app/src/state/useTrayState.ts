import { useEffect } from 'react';
import { isTauri } from './tauri';
import { isPhone } from '../phone/env';

/** Keeps the tray menu and tooltip in step with the dashboard. Debounced: a
 *  skipped track or a renamed profile arrives as a burst of changes. */
export function useTrayState({ ready, profiles, activeProfileId, visualsPaused, track }: {
  ready: boolean;
  profiles: readonly { id: string; name: string }[];
  activeProfileId: string;
  visualsPaused: boolean;
  /** What is playing, or null. */
  track: string | null;
}): void {
  const list = JSON.stringify(profiles.map(({ id, name }) => ({ id, name })));
  useEffect(() => {
    if (!isTauri || isPhone || !ready) return;
    const timer = setTimeout(() => {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_tray_state', {
          state: { profiles: JSON.parse(list), activeProfileId, visualsPaused, track },
        }))
        .catch((err) => console.warn('tray menu not updated:', err));
    }, 200);
    return () => clearTimeout(timer);
  }, [ready, list, activeProfileId, visualsPaused, track]);
}
