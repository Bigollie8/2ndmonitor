import { useCallback, useEffect, useState } from 'react';
import { checkForUpdate, type UpdateCheckResult } from '../state/updaterClient';
import { takeUpdateCheckRequest } from '../state/updateCheckRequest';
import { useUpdateInstall } from '../state/useUpdateInstall';

// ─────────────────────────────────────────────────────────────────────────────
// The Settings → System "Check for updates" control: a user-initiated check
// with its result shown inline. Deliberately independent of UpdateToast's
// snooze/session gating — a user who PRESSES the button wants the answer,
// including one they snoozed an hour ago. Nothing downloads or installs
// unless they then click "Download", and nothing restarts until they say so.
// ─────────────────────────────────────────────────────────────────────────────

const MONO = '"JetBrains Mono", ui-monospace, monospace';

type Phase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | UpdateCheckResult;

export function UpdateCheckRow({ accent }: { accent: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const update = useUpdateInstall();
  const { offer } = update;

  const runCheck = useCallback(async () => {
    setPhase({ kind: 'checking' });
    const result = await checkForUpdate();
    if (result.kind === 'update') offer(result);
    setPhase(result);
  }, [offer]);
  // Asked for from the tray menu: the answer should be here, not another button.
  useEffect(() => { if (takeUpdateCheckRequest()) void runCheck(); }, [runCheck]);

  const button = (label: string, onClick: () => void, disabled = false) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: '5px 14px', fontSize: 11.5, fontWeight: 600,
        borderRadius: 6, cursor: disabled ? 'not-allowed' : 'pointer',
        background: `${accent}22`, border: `1px solid ${accent}44`,
        color: accent, opacity: disabled ? 0.55 : 1,
        flexShrink: 0,
      }}
    >{label}</button>
  );

  const status = (text: string, color = 'var(--text-muted)') => (
    <span style={{ fontSize: 10.5, fontFamily: MONO, color, textAlign: 'right' }}>{text}</span>
  );

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'flex-end' }}>
      {phase.kind === 'current' && status(`Up to date — v${phase.version}`)}
      {/* Show the ACTUAL failure, not just a friendly guess (0.8.3).
          `checkForUpdate` captures the real error into `message` and this row
          used to discard it, so a signature mismatch, a denied capability, a
          bad manifest and a genuine network outage all rendered identically —
          which is why diagnosing a report meant inferring from release
          timestamps instead of reading the cause. */}
      {phase.kind === 'error' && (
        <span
          title={phase.message}
          style={{
            fontSize: 10.5, fontFamily: MONO, color: '#fb7185',
            textAlign: 'right', maxWidth: 260,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            userSelect: 'text',
          }}
        >
          Update check failed — {phase.message}
        </span>
      )}
      {phase.kind === 'update' && (update.error
        ? status(`Update failed: ${update.error}`, '#fb7185')
        : status(update.phase === 'downloading' ? `Downloading${update.percent === null ? '…' : ` ${update.percent}%`}`
          : update.phase === 'ready' ? `v${phase.version} downloaded`
            : update.phase === 'installing' ? 'Installing…' : `v${phase.version} available`, accent))}

      {phase.kind === 'update'
        ? button(
          update.phase === 'ready' || update.phase === 'installing' ? 'Restart now' : 'Download',
          () => { void (update.phase === 'ready' ? update.install() : update.download()); },
          update.phase === 'downloading' || update.phase === 'installing',
        )
        : button(
          phase.kind === 'checking' ? 'Checking…' : 'Check for updates',
          () => { void runCheck(); },
          phase.kind === 'checking',
        )}
    </div>
  );
}
