import { useEffect, useRef, useState } from 'react';
import { bootInfo, restartApp } from '../state/recovery';
import { REPORT_EVENT } from '../state/problemReport';
import { isTauri } from '../state/tauri';
import { HFTile } from './tiles';
import { TileEmpty } from './tileStates';
import { Presence } from './Presence';
import { ReportDialog } from './ReportDialog';
import { SafetyButton } from './SettingsDialogs';
import type { Density } from '../types';

/** Stands in for a tile that safe mode does not run. The layout is untouched. */
export function PausedTile({ title, density, accent }: { title: string; density: Density; accent: string }) {
  return (
    <HFTile title={title} accent={accent} density={density} style={{ height: '100%' }}>
      <TileEmpty icon="pause" line="Paused in safe mode" />
    </HFTile>
  );
}

/** At the top: alerts, toasts and the undo offer all come up at the bottom, and
 *  a todo is often due on the first start after a crash. */
const bar: React.CSSProperties = {
  position: 'fixed', top: 64, left: '50%', transform: 'translateX(-50%)', zIndex: 55,
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 10,
  width: 'max-content', maxWidth: 'calc(100vw - 32px)', boxSizing: 'border-box',
  padding: '10px 14px', borderRadius: 10, fontSize: 12.5, color: '#fff',
  background: 'var(--surface-overlay, rgba(20,22,28,0.98))',
  border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
};

/** Everything about a bad last run that sits over the dashboard: the safe mode
 *  banner, the note after an unclean exit, and the report they both lead to. */
export function RecoveryLayer({ accent, reporting, setReporting, onOpenBackups }: {
  accent: string;
  /** App keeps it: an open dialog has to hide the native video player. */
  reporting: boolean;
  setReporting: (open: boolean) => void;
  onOpenBackups: () => void;
}) {
  const boot = bootInfo();
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setReportingRef = useRef(setReporting);
  setReportingRef.current = setReporting;
  useEffect(() => {
    const open = () => setReportingRef.current(true);
    window.addEventListener(REPORT_EVENT, open);
    let un: (() => void) | undefined;
    let cancelled = false;
    if (isTauri) {
      // The tray menu.
      void import('@tauri-apps/api/event')
        .then(({ listen }) => listen('hub://report-problem', open))
        .then((off) => { if (cancelled) off(); else un = off; })
        .catch((err) => console.warn('report listener failed:', err));
    }
    return () => { cancelled = true; un?.(); window.removeEventListener(REPORT_EVENT, open); };
  }, []);

  const report = <SafetyButton label="Create report" onClick={() => setReporting(true)} />;
  return (
    <>
      {!hidden && boot.safeMode && (
        <div role="status" style={bar}>
          <span>
            {boot.automatic
              ? 'Safe mode: the app closed unexpectedly twice, so visualizers, media, system readings and add-ons are paused.'
              : 'Safe mode: visualizers, media, system readings and add-ons are paused.'}
          </span>
          <SafetyButton label="Restart normally" accent={accent} onClick={() => {
            setError(null);
            restartApp(false).catch((err) => setError(String(err)));
          }} />
          <SafetyButton label="Restore a backup" onClick={onOpenBackups} />
          {report}
          <SafetyButton label="Hide" onClick={() => setHidden(true)} />
          {error && <span role="alert" style={{ color: '#fca5a5' }}>Could not restart: {error}</span>}
        </div>
      )}
      {!hidden && boot.unclean && !boot.safeMode && (
        <div role="status" style={bar}>
          <span>The hub did not close properly last time.</span>
          {report}
          <SafetyButton label="Dismiss" onClick={() => setHidden(true)} />
        </div>
      )}
      <Presence>{reporting && <ReportDialog accent={accent} onClose={() => setReporting(false)} />}</Presence>
    </>
  );
}
