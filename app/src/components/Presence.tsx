import { createContext, Fragment, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animate, EASE } from '../state/motion';

/** How long a closing panel stays mounted. Its fade is a little shorter, so the
 *  last frame is never seen at full strength. */
export const EXIT_MS = 130;
const EXIT_ANIM_MS = 120;

const LeavingContext = createContext(false);
/** True while the surrounding Presence is playing its exit. */
export const useLeaving = (): boolean => useContext(LeavingContext);

/** Keeps `children` on screen for a moment after they become null, so closing
 *  fades instead of vanishing. While it leaves, the old content is inert and
 *  shows its last props. Reopening mid-exit starts fresh.
 *
 *  Wrap the condition: `<Presence>{open && <Panel />}</Presence>`. Entrances
 *  belong to the content (ModalPanel animates its own). */
export function Presence({ children }: { children: ReactNode }) {
  const present = Boolean(children);
  const [seen, setSeen] = useState({ present, opening: 0 });
  const [leaving, setLeaving] = useState(false);
  if (seen.present !== present) {
    setSeen({ present, opening: seen.opening + (present ? 1 : 0) });
    setLeaving(!present);
  }
  const lastRef = useRef<ReactNode>(null);
  if (present) lastRef.current = children;

  const boxRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!leaving) return;
    const box = boxRef.current;
    box?.toggleAttribute('inert', true); // by attribute: React 18 has no prop for it
    const root = box?.firstElementChild;
    const exit = { duration: EXIT_ANIM_MS, easing: EASE.in, fill: 'forwards' } as const;
    const fade = animate(root, [{ opacity: 1 }, { opacity: 0 }], exit);
    const panel = root?.matches('[data-modal-panel]') ? root : root?.querySelector('[data-modal-panel]');
    const drop = animate(panel, [{ translate: '0 0' }, { translate: '0 6px' }], exit);
    const id = setTimeout(() => { lastRef.current = null; setLeaving(false); }, EXIT_MS);
    return () => { clearTimeout(id); box?.toggleAttribute('inert', false); fade?.cancel(); drop?.cancel(); };
  }, [leaving]);

  if (!present && !leaving) return null;
  return (
    <div ref={boxRef} style={{ display: 'contents' }}>
      <LeavingContext.Provider value={leaving}>
        <Fragment key={seen.opening}>{lastRef.current}</Fragment>
      </LeavingContext.Provider>
    </div>
  );
}

/** Stands in while a panel's code loads, so the first click visibly does
 *  something at once. */
export function PendingScrim() {
  return <div style={{ position: 'fixed', inset: 0, zIndex: 58, background: 'rgba(0,0,0,0.5)', animation: 'fade-in var(--dur-fast) var(--ease-out)' }} />;
}
