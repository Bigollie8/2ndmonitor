import { useEffect, useMemo, useState } from 'react';
import { bootInfo } from '../state/recovery';
import {
  buildReport, readDiagnostics, REPORT_PAGE_URL, reportContext, saveReport, type Diagnostics,
} from '../state/problemReport';
import { appActions, isTauri } from '../state/tauri';
import { SafetyButton, SafetyDialog, safetyErrorStyle, safetyTextStyle } from './SettingsDialogs';

/** "Report a problem". The preview is exactly what Copy and Save hand over,
 *  and the app sends nothing itself. Needs no App state, so it also works on
 *  the panel that replaces a crashed dashboard. */
export function ReportDialog({ accent, onClose }: { accent: string; onClose: () => void }) {
  const [what, setWhat] = useState('');
  /** null once reading failed: the report is then sent without the PC's details. */
  const [pc, setPc] = useState<Diagnostics | null | undefined>(undefined);
  const [done, setDone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [context] = useState(reportContext);
  useEffect(() => {
    if (!isTauri) { setPc(null); return; }
    let cancelled = false;
    readDiagnostics()
      .then((found) => { if (!cancelled) setPc(found); })
      .catch((err) => { if (!cancelled) { setPc(null); setError(`Some details could not be read. ${String(err)}`); } });
    return () => { cancelled = true; };
  }, []);
  const report = useMemo(() => buildReport(what, pc ?? null, bootInfo(), context), [what, pc, context]);

  const run = async (work: () => Promise<string>) => {
    setError(null);
    setDone('');
    try { setDone(await work()); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const loading = pc === undefined;
  return (
    <SafetyDialog title="Report a problem" width={640} onClose={onClose}>
      <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label style={{ ...safetyTextStyle, display: 'flex', flexDirection: 'column', gap: 6 }}>
          What happened, and what were you doing?
          <textarea
            value={what} onChange={(e) => setWhat(e.target.value)} rows={4} autoFocus
            style={{
              resize: 'vertical', padding: 10, fontSize: 12.5, lineHeight: 1.5, fontFamily: 'inherit', color: '#fff',
              background: 'rgba(255,255,255,0.05)', border: '1px solid var(--control-border, rgba(255,255,255,0.12))',
              borderRadius: 'var(--control-radius, 6px)', boxSizing: 'border-box', width: '100%', outlineOffset: -2,
            }}
          />
        </label>
        <details>
          <summary style={{ ...safetyTextStyle, cursor: 'pointer' }}>
            {loading ? 'Reading details about this PC…' : 'See everything in the report'}
          </summary>
          <pre tabIndex={0} style={{
            margin: '8px 0 0', padding: 10, maxHeight: 260, overflow: 'auto', userSelect: 'text',
            fontSize: 10.5, lineHeight: 1.5, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
            whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'rgba(255,255,255,0.75)',
            background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 6,
          }}>{report}</pre>
        </details>
        <div style={{ ...safetyTextStyle, fontSize: 11.5, color: 'var(--text-muted)' }}>
          Nothing is sent by itself. Copy the report, open the report page and paste it there. The page is public and needs a
          GitHub account, so check the report first. Notes, to-dos, your location and sign-ins are left out.
        </div>
      </div>
      {error && <div role="alert" style={safetyErrorStyle}>{error}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 16 }}>
        <span role="status" style={{ flex: 1, minWidth: 80, fontSize: 12, color: accent }}>{done}</span>
        <SafetyButton label="Close" onClick={onClose} />
        <SafetyButton label="Save as file…" disabled={loading || !isTauri} onClick={() => {
          void run(async () => ((await saveReport(report)) ? 'Saved' : ''));
        }} />
        <SafetyButton label="Open report page" onClick={() => {
          void run(async () => {
            try { await appActions.openUrl(REPORT_PAGE_URL); } catch { throw new Error(`The page could not be opened. Its address is ${REPORT_PAGE_URL}`); }
            return '';
          });
        }} />
        <SafetyButton label="Copy report" accent={accent} disabled={loading} onClick={() => {
          void run(async () => {
            try { await navigator.clipboard.writeText(report); } catch { throw new Error('The clipboard is not available. Use Save as file instead.'); }
            return 'Copied';
          });
        }} />
      </div>
    </SafetyDialog>
  );
}
