import { useState, type FocusEvent } from 'react';

/** True while a control inside the element holds KEYBOARD focus. For chip rows
 *  that are invisible until hovered: they stay in the tab order, so tabbing
 *  into one has to reveal it. Gated on :focus-visible because a mouse click
 *  also leaves focus behind, and that must not pin the chips on screen after
 *  the pointer has gone. */
export function useKeyboardFocusWithin() {
  const [focusWithin, setFocusWithin] = useState(false);
  return {
    focusWithin,
    focusProps: {
      onFocusCapture: (e: FocusEvent<HTMLElement>) => setFocusWithin(e.target.matches(':focus-visible')),
      onBlurCapture: (e: FocusEvent<HTMLElement>) => {
        const next = e.relatedTarget as Node | null;
        if (next === null || !e.currentTarget.contains(next)) setFocusWithin(false);
      },
    },
  };
}
