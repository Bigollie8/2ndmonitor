import { useEffect, useMemo, useState } from 'react';
import { isTauri } from './tauri';
import { isPhone } from '../phone/env';
import { parseGlobalHotkeys, pushGlobalHotkeys, type GlobalHotkeys, type HotkeyProblems } from './globalHotkeys';

/** Keeps the system's registered shortcuts equal to the saved ones, and says
 *  which it refused. `raw` is the saved setting, trusted no further than its
 *  parser. */
export function useGlobalHotkeys(raw: unknown, ready: boolean): {
  value: GlobalHotkeys;
  problems: HotkeyProblems;
  /** Release every shortcut while a new one is recorded: the system swallows a
   *  registered combination, so it could not be pressed again here. */
  setRecording: (on: boolean) => void;
} {
  const value = useMemo(() => parseGlobalHotkeys(raw), [raw]);
  const [problems, setProblems] = useState<HotkeyProblems>({});
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    if (!isTauri || isPhone || !ready) return;
    let cancelled = false;
    pushGlobalHotkeys(recording ? {} : value)
      .then((refused) => { if (!cancelled && !recording) setProblems(refused); })
      .catch((err) => console.warn('global shortcuts not registered:', err));
    return () => { cancelled = true; };
  }, [value, ready, recording]);
  return { value, problems, setRecording };
}
