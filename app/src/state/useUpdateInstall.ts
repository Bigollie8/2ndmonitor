import { useCallback, useRef, useState } from 'react';
import type { AvailableUpdate } from './updaterClient';

export type InstallPhase = 'idle' | 'downloading' | 'ready' | 'installing';

/** Download, then restart, as two steps the user starts — shared by the update
 *  toast and the Settings row so both show the same progress. */
export function useUpdateInstall() {
  const [phase, setPhase] = useState<InstallPhase>('idle');
  /** Whole percent, or null while the total size is unknown. */
  const [percent, setPercent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const updateRef = useRef<AvailableUpdate | null>(null);

  const offer = useCallback((update: AvailableUpdate) => {
    updateRef.current = update;
    setPhase('idle');
    setError(null);
  }, []);
  const run = useCallback(async (busy: InstallPhase, after: InstallPhase, onFail: InstallPhase,
    step: (u: AvailableUpdate) => Promise<void>) => {
    const update = updateRef.current;
    if (!update) return;
    setError(null);
    setPhase(busy);
    try { await step(update); setPhase(after); } catch (e) {
      setPhase(onFail);
      setError(String(e instanceof Error ? e.message : e));
    }
  }, []);
  const download = useCallback(() => {
    setPercent(null);
    return run('downloading', 'ready', 'idle', (u) => u.download(setPercent));
  }, [run]);
  // A successful install ends this process, so 'installing' is where it stays.
  const install = useCallback(() => run('installing', 'installing', 'ready', (u) => u.install()), [run]);
  return { phase, percent, error, offer, download, install };
}
