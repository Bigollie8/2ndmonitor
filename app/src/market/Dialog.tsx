import { useEffect, useRef } from 'react';
import { ModalPanel } from '../components/ModalPanel';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

/** How many of these are on screen. The store's own key handlers read this
 *  through `isDialogOpen` and stand down: a dialog on top owns the keyboard. */
let openCount = 0;
export const isDialogOpen = (): boolean => openCount > 0;

/** The one modal shell for the store and the Library.
 *
 *  Escape cancels THIS dialog and nothing underneath it. Focus moves in on
 *  open (to the element marked `data-dialog-initial`, which should be Cancel,
 *  so a stray Enter never grants anything), stays in while it is open, and
 *  goes back where it was on close (ModalPanel does that, and makes the
 *  dashboard behind inert). */
export function Dialog({ title, width, busy = false, zIndex = 70, onCancel, children }: {
  title: string;
  width: number | string;
  /** Work is running that closing would not stop, so Escape does nothing. */
  busy?: boolean;
  /** Raise it for a dialog that can open over something higher than the store. */
  zIndex?: number;
  onCancel: () => void;
  children: React.ReactNode;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    openCount += 1;
    const panel = overlayRef.current?.querySelector<HTMLElement>('[data-modal-panel]');
    panel?.querySelector<HTMLElement>('[data-dialog-initial]')?.focus();

    // Window + capture, so it runs even after focus has been lost to the body
    // (a focused button that becomes disabled drops it there) and before the
    // app's own bubble-phase shortcuts.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!busyRef.current) cancelRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const stops = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!first || !last) { e.preventDefault(); return; }
      const at = document.activeElement;
      const inside = panel.contains(at) && at !== panel;
      if (e.shiftKey ? (!inside || at === first) : (!inside || at === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      openCount -= 1;
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  return (
    <div
      ref={overlayRef}
      // Typing in a dialog must not reach the dashboard's single-key shortcuts.
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed', inset: 0, zIndex,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0,0,0,0.55)',
      }}
    >
      <ModalPanel
        label={title}
        style={{
          width, maxWidth: '94vw', maxHeight: '84vh', overflowY: 'auto', padding: 18,
          boxSizing: 'border-box', borderRadius: 12,
          background: 'rgba(18,20,26,0.98)', border: '1px solid rgba(255,255,255,0.1)',
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 700, color: 'rgba(255,255,255,0.92)' }}>
          {title}
        </div>
        {children}
      </ModalPanel>
    </div>
  );
}
