import { useEffect, useState } from 'react';
import { isPhone } from '../phone/env';
import { setAppAway } from './framePace';
import { keepResumed, NO_POWER_FACTS, resolvePower, type PowerFacts, type PowerSettings, type PowerView } from './powerMode';
import { isTauri } from './tauri';
import { setVisualsResting } from './visualRest';

/** Follows what the PC is busy with. `toggleGame` turns game mode off, or back
 *  on, for the game that is running now. */
export function usePower(settings: PowerSettings): PowerView & { toggleGame: () => void } {
  const [facts, setFacts] = useState<PowerFacts>(NO_POWER_FACTS);
  const [resumedApp, setResumedApp] = useState<string | null>(null);

  useEffect(() => {
    // About the PC's own screen, so not the phone's business.
    if (!isTauri || isPhone) return;
    let cancelled = false;
    let un: (() => void) | undefined;
    const take = (next: PowerFacts) => {
      if (cancelled) return;
      setAppAway(next.away);
      setFacts(next);
      setResumedApp((app) => keepResumed(app, next));
    };
    (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const { invoke } = await import('@tauri-apps/api/core');
      let heard = false;
      const off = await listen<PowerFacts>('hub://power', (e) => { heard = true; take(e.payload); });
      if (cancelled) { off(); return; }
      un = off;
      const now = await invoke<PowerFacts>('power_state');
      if (!heard) take(now);
    })().catch((err) => console.error('power listen failed', err));
    return () => { cancelled = true; un?.(); setAppAway(false); };
  }, []);

  const view = resolvePower(facts, settings, resumedApp);
  useEffect(() => { setVisualsResting(view.level === 'pause'); }, [view.level]);

  return {
    ...view,
    toggleGame: () => setResumedApp(view.chip?.kind === 'game' ? view.chip.app : null),
  };
}
