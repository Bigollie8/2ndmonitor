import { useEffect, useRef, useState } from 'react';
import { isAppHidden } from './framePace';
import { fetchForeground } from './foreground';
import { isTauri } from './tauri';
import type { ForegroundInfo } from './foreground';
import { fallbackProfile, isNeutralApp, matchingProfile, StableProfileMatch, type ProfileAutomation } from './profileAutomation';

export async function currentDisplay(): Promise<string | null> {
  if (!isTauri) return null;
  const { currentMonitor } = await import('@tauri-apps/api/window');
  const monitor = await currentMonitor();
  if (!monitor) return null;
  // No serial numbers exposed by Tauri. Name + physical origin distinguishes
  // same-model displays; OS display rearrangements require remembering again.
  return `${monitor.name ?? 'Display'} @ ${monitor.position.x},${monitor.position.y}`;
}

/** Long enough that alt-tabbing out of a game does not flip the layout. */
const LEFT_APP_MS = 10_000;

export function useProfileAutomation(options: {
  settings: ProfileAutomation; profileIds: string[]; activeProfileId: string;
  blocked: boolean; select: (id: string) => void; setScale: (scale: number) => void;
  sources?: { foreground: () => Promise<ForegroundInfo | null>; display: () => Promise<string | null> };
}) {
  const live = useRef(options); live.current = options;
  const pausedUntil = useRef(0);
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState('Waiting for a matching app or display');
  /** The switch an app rule made, until it is undone or overruled. */
  const switched = useRef<{ from: string; to: string } | null>(null);
  const pause = () => { switched.current = null; pausedUntil.current = Date.now() + 30 * 60_000; setPaused(true); };
  const resume = () => { pausedUntil.current = 0; setPaused(false); };
  useEffect(() => {
    if (!options.settings.enabled || (!isTauri && !options.sources)) return;
    let stopped = false;
    let busy = false;
    let lastDisplay: string | null = null;
    const apps = new StableProfileMatch();
    const displays = new StableProfileMatch();
    const left = new StableProfileMatch(LEFT_APP_MS);
    const tick = async () => {
      if (busy || stopped) return;
      if (live.current.blocked || isAppHidden() || Date.now() < pausedUntil.current) { apps.reset(); displays.reset(); left.reset(); return; }
      setPaused(false);
      busy = true;
      try {
        const [foreground, display] = await Promise.all([
          (options.sources?.foreground ?? fetchForeground)(),
          (options.sources?.display ?? currentDisplay)(),
        ]);
        const o = live.current;
        if (stopped || o.blocked || isAppHidden() || Date.now() < pausedUntil.current) return;
        const recalled = displays.update(display, Date.now());
        if (recalled && recalled !== lastDisplay) {
          lastDisplay = recalled;
          const binding = o.settings.displays.find(d => d.display === recalled && o.profileIds.includes(d.profileId));
          if (binding) {
            switched.current = null;
            o.select(binding.profileId); o.setScale(binding.uiScale);
            setStatus(`Recalled display: ${recalled}`); apps.reset(); return;
          }
        }
        const candidate = matchingProfile(o.settings.rules, [foreground?.process_name ?? '', foreground?.bundle_id ?? ''], o.profileIds);
        const matched = apps.update(candidate, Date.now());
        // Changed by something else since: there is nothing of ours to undo.
        if (switched.current && switched.current.to !== o.activeProfileId) switched.current = null;
        if (matched && matched !== o.activeProfileId) {
          switched.current = { from: switched.current?.from ?? o.activeProfileId, to: matched };
          o.select(matched); setStatus(`Matched app: ${foreground?.process_name}`);
        }
        const gone = candidate === null && !isNeutralApp(foreground?.process_name ?? '');
        if (left.update(gone ? 'gone' : null, Date.now()) && switched.current) {
          const back = fallbackProfile(o.settings.fallback, switched.current.from, o.profileIds);
          switched.current = null;
          if (back !== null && back !== o.activeProfileId) { o.select(back); setStatus('No matching app: went back'); }
        }
      } catch { setStatus('Display detection unavailable; retrying'); }
      finally { busy = false; }
    };
    void tick();
    const timer = setInterval(() => { void tick(); }, 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, [options.settings, options.sources]);
  return { pause, resume, paused, status };
}
