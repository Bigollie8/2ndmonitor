import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ModalPanel } from './ModalPanel';
import type { ImportPlan } from '../state/settingsImport';

/** Shared frame for the small dialogs that sit above Settings. Esc closes only
 *  the dialog: the capture-phase listener keeps App's Esc cascade from closing
 *  Settings underneath as well. */
export function SafetyDialog({ title, width = 520, onClose, children }: {
  title: string;
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{
      position: 'fixed', inset: 0, zIndex: 2050, background: 'rgba(0,0,0,0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <ModalPanel label={title} style={{
        width, maxWidth: '90%', maxHeight: '82vh', display: 'flex', flexDirection: 'column',
        transform: 'scale(var(--ui-counter-scale, 1))', transformOrigin: 'center',
        background: 'var(--surface-overlay, rgba(20,22,28,0.98))', color: '#fff',
        border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12,
        boxShadow: '0 24px 60px rgba(0,0,0,0.5)', padding: 20, boxSizing: 'border-box',
      }}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, flexShrink: 0 }}>{title}</div>
        {children}
      </ModalPanel>
    </div>
  );
}

export function SafetyButton({ label, onClick, accent, disabled, autoFocus }: {
  label: string; onClick: () => void; accent?: string; disabled?: boolean; autoFocus?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} autoFocus={autoFocus} style={{
      padding: '7px 14px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
      borderRadius: 'var(--control-radius, 6px)', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
      background: accent ? `${accent}22` : 'var(--control-bg, rgba(255,255,255,0.08))',
      border: accent ? `1px solid ${accent}66` : '1px solid var(--control-border, rgba(255,255,255,0.12))',
      color: accent ?? 'rgba(255,255,255,0.85)',
    }}>{label}</button>
  );
}

export const safetyTextStyle: React.CSSProperties = { fontSize: 12.5, lineHeight: 1.55, color: 'rgba(255,255,255,0.72)' };
export const safetyErrorStyle: React.CSSProperties = { fontSize: 12, lineHeight: 1.5, color: '#fca5a5', marginTop: 10, wordBreak: 'break-word', userSelect: 'text' };

const tileCount = (n: number) => `${n} tile${n === 1 ? '' : 's'}`;

function describe(plan: ImportPlan): { title: string; lines: string[]; action: string | null } {
  switch (plan.kind) {
    case 'settings':
      return { title: 'Import settings?', lines: plan.summary, action: 'Import' };
    case 'profile':
      return {
        title: `Add profile “${plan.profile.name}”?`,
        lines: [
          `This file holds one profile (${tileCount(plan.profile.landscape.tiles.length)} landscape, ${tileCount(plan.profile.portrait.tiles.length)} portrait), not a full settings backup.`,
          'It is added next to your existing profiles. Nothing is replaced.',
        ],
        action: 'Add profile',
      };
    case 'setup':
      return {
        title: `Add setup “${plan.setup.name}”?`,
        lines: [
          `This file holds a shared setup of ${tileCount(plan.setup.tiles.length)}, not a full settings backup.`,
          `Its tiles are added to the ${plan.setup.orientation} layout of the profile you are using. Nothing is replaced.`,
        ],
        action: 'Add tiles',
      };
    case 'error':
      return { title: 'Nothing was imported', lines: [plan.message, 'Your settings have not changed.'], action: null };
  }
}

/** Says what an import will change and waits for a yes. `onApply` rejects when
 *  the safety copy could not be made, in which case nothing has changed. */
export function ImportDialog({ plan, accent, onApply, onClose }: {
  plan: ImportPlan;
  accent: string;
  onApply: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { title, lines, action } = describe(plan);
  return (
    <SafetyDialog title={title} onClose={onClose}>
      <div style={{ ...safetyTextStyle, display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' }}>
        {lines.map((line) => <div key={line}>{line}</div>)}
      </div>
      {error && <div role="alert" style={safetyErrorStyle}>Nothing was imported, because your current settings could not be backed up first. {error}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
        <SafetyButton label={action ? 'Cancel' : 'Close'} onClick={onClose} autoFocus />
        {action && <SafetyButton label={action} accent={accent} disabled={busy} onClick={() => {
          setBusy(true);
          setError(null);
          onApply().catch((err) => { setError(String(err)); setBusy(false); });
        }} />}
      </div>
    </SafetyDialog>
  );
}

/** "Done, and here is the way back." Goes away by itself after 20 seconds;
 *  Settings, Backups still has the copy after that. */
export function UndoNotice({ label, accent, onUndo, onClose }: {
  label: string;
  accent: string;
  onUndo: () => void;
  onClose: () => void;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const id = setTimeout(() => closeRef.current(), 20_000);
    return () => clearTimeout(id);
  }, []);
  return (
    <div role="status" style={{
      position: 'fixed', bottom: 48, left: '50%', transform: 'translateX(-50%)', zIndex: 2060,
      display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 10,
      background: 'var(--surface-overlay, rgba(20,22,28,0.98))', color: '#fff', fontSize: 12.5,
      border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
      animation: 'toast-in var(--dur-base) var(--ease-out)',
    }}>
      <span>{label}</span>
      <SafetyButton label="Undo" accent={accent} onClick={onUndo} />
      <SafetyButton label="Dismiss" onClick={onClose} />
    </div>
  );
}
