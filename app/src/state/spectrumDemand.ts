import { useEffect } from 'react';
import { isAppHidden, subscribeVisibility } from './framePace';
import { subscribeVisualRest, visualsResting } from './visualRest';

// ─────────────────────────────────────────────────────────────────────────────
// Who is showing the audio spectrum. Rust analyses sound and sends an event per
// tick only while something here asks for it, so a dashboard without a
// visualizer or meter, or with Settings open over it, costs nothing in audio.
//
// Ask while the surface is on screen, NOT while there is sound: a visualizer
// that holds still in silence is woken by the first spectrum event.
// ─────────────────────────────────────────────────────────────────────────────

/** Counts holders and pushes only real changes. `blocked` overrides them all. */
export function createSpectrumDemand(push: (wanted: boolean) => void, blocked: () => boolean) {
  let holders = 0;
  let sent: boolean | null = null;
  const sync = () => {
    const wanted = holders > 0 && !blocked();
    if (wanted === sent) return;
    sent = wanted;
    push(wanted);
  };
  return {
    sync,
    acquire(): () => void {
      let held = true;
      holders += 1;
      sync();
      return () => {
        if (!held) return;
        held = false;
        holders -= 1;
        sync();
      };
    },
  };
}

const demand = createSpectrumDemand(
  (enabled) => {
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('set_spectrum_enabled', { enabled }))
      .catch(() => { /* browser dev — no tauri */ });
  },
  () => isAppHidden() || visualsResting(),
);
subscribeVisibility(demand.sync);
subscribeVisualRest(demand.sync);

/** Keep the spectrum coming while `active`. */
export function useSpectrumDemand(active = true): void {
  useEffect(() => {
    // Said even when it is "no": a phone that stays silent is assumed to want
    // it, and the PC may still hold the answer of a page that was reloaded.
    if (!active) { demand.sync(); return; }
    return demand.acquire();
  }, [active]);
}
