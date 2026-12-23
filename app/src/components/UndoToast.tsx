import { useEffect } from 'react';

export interface UndoOffer {
  message: string;
  /** What the button does: takes the change back, unless `label` says otherwise. */
  undo: () => void;
  label?: string;
}

/** How long an undo stays on offer. */
const OFFER_MS = 10_000;

const TOAST: React.CSSProperties = {
  position: 'fixed', bottom: 48, left: '50%', transform: 'translateX(-50%)', zIndex: 2500,
  display: 'flex', alignItems: 'center', gap: 14, maxWidth: 'calc(100vw - 32px)',
  padding: '10px 10px 10px 16px', borderRadius: 10, fontSize: 12.5, color: 'rgba(255,255,255,0.9)',
  background: 'var(--surface-overlay, rgba(20,22,28,0.98))',
  border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
  animation: 'toast-in var(--dur-base) var(--ease-out)',
};

/** One line about something the app did by itself. Goes away on its own. */
export function NoticeToast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const id = setTimeout(onDone, OFFER_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message]);
  return <div role="status" style={{ ...TOAST, paddingRight: 16, pointerEvents: 'none' }}>{message}</div>;
}

/** One line about what just happened, with a way back. Above every overlay,
 *  because the action it undoes was usually taken inside one. */
export function UndoToast({ accent, offer, onDone }: { accent: string; offer: UndoOffer; onDone: () => void }) {
  useEffect(() => {
    const id = setTimeout(onDone, OFFER_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer]);
  return (
    <div role="status" style={TOAST}>
      <span>{offer.message}</span>
      <button
        onClick={() => { offer.undo(); onDone(); }}
        style={{
          padding: '5px 14px', fontSize: 12, fontWeight: 600, borderRadius: 6, cursor: 'pointer',
          background: `${accent}22`, color: accent, border: `1px solid ${accent}66`,
        }}
      >{offer.label ?? 'Undo'}</button>
    </div>
  );
}
