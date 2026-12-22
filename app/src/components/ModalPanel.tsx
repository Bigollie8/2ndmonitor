import React, { useLayoutEffect, useRef, useState } from 'react';
import { firstConnected, wrapTab } from '../state/focusTrap';
import { animate, DUR, EASE } from '../state/motion';
import { useLeaving } from './Presence';

/** Open dialogs, topmost last. While there is one, everything marked
 *  `data-modal-background` is inert. */
const openPanels: HTMLElement[] = [];
/** What to give focus back to when a panel closes: its opener, then that
 *  opener's own openers, because one dialog often replaces another. */
const openersOf = new WeakMap<Element, HTMLElement[]>();

const TABBABLE = 'a[href], button, input, select, textarea, summary, iframe, [contenteditable="true"], [tabindex]';

function tabbables(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => {
    // checkVisibility also sees through a closed <details>; WKWebView before
    // 17.4 lacks it.
    const visible = typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0;
    if (el.tabIndex < 0 || el.matches(':disabled') || !visible) return false;
    // A radio group is one tab stop: its checked option.
    return !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked);
  });
}

function setBackgroundInert(inert: boolean) {
  // By attribute: React 18 has no `inert` prop.
  for (const el of document.querySelectorAll('[data-modal-background]')) el.toggleAttribute('inert', inert);
}

/** The dimmed layer around a dialog: its parent, unless the panel covers the
 *  screen by itself or sits inside another panel. */
function scrimOf(panel: HTMLElement): HTMLElement | null {
  const parent = panel.parentElement;
  if (!parent || parent.matches('[data-modal-panel], [data-canvas-root]')) return null;
  const { position } = getComputedStyle(parent);
  return position === 'fixed' || position === 'absolute' ? parent : null;
}

/** `scale` and `translate`, not `transform`: Settings keeps its counter-zoom
 *  there. The exit is Presence's. */
function enter(panel: HTMLElement, page: boolean): () => void {
  const timing = { duration: DUR.base, easing: EASE.out };
  const scrim = page ? null : scrimOf(panel);
  const playing = scrim
    ? [
      animate(scrim, [{ opacity: 0 }, { opacity: 1 }], { duration: DUR.fast, easing: EASE.out }),
      animate(panel, [{ scale: 0.98, translate: '0 8px' }, { scale: 1, translate: '0 0' }], timing),
    ]
    : [animate(panel, [{ opacity: 0, translate: '0 12px' }, { opacity: 1, translate: '0 0' }], timing)];
  return () => { for (const a of playing) a?.cancel(); };
}

/** The panel of a modal dialog. Names it for assistive tech, takes focus on
 *  open, keeps Tab inside, makes the dashboard behind it inert, and hands
 *  focus back on close. Escape stays with the callers: App owns the order in
 *  which stacked surfaces close. */
export function ModalPanel({ label, role = 'dialog', page = false, children, ...rest }: {
  /** The dialog's spoken name; match its visible title. */
  label: string;
  role?: 'dialog' | 'alertdialog';
  /** Covers the whole screen itself, so it slides in rather than popping up. */
  page?: boolean;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'role' | 'tabIndex'>) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Read while rendering: an `autoFocus` input inside has already taken focus
  // by the time any effect runs.
  const [opener] = useState(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body) return { chain: [], keyboard: false };
    const from = el.closest('[data-modal-panel]');
    return { chain: [el, ...((from && openersOf.get(from)) ?? [])], keyboard: el.matches(':focus-visible') };
  });

  const leaving = useLeaving();
  useLayoutEffect(() => enter(ref.current!, page), [page]);

  const giveFocusBack = () => {
    const target = firstConnected(opener.chain);
    target?.focus({ preventScroll: true });
    // Opened by mouse, closed by Escape: a ring nobody asked for (and it
    // would hold the auto-hide top bar open). Dropping focus here still
    // leaves Tab continuing from this spot.
    if (!opener.keyboard && target?.matches(':focus-visible')) target.blur();
  };

  // Layout, not passive: its cleanup runs while the panel is still in the
  // document, so the browser sees focus move from a real element and judges
  // :focus-visible by how the user got here.
  useLayoutEffect(() => {
    if (leaving) {
      // On its way out (Presence), but the dashboard is usable already. Again
      // here because React puts focus back where it was after the cleanup
      // below, the old panel being still in the document. Skipped when the
      // panel that replaced this one has taken focus.
      if (!openPanels[openPanels.length - 1]?.contains(document.activeElement)) giveFocusBack();
      return;
    }
    const panel = ref.current!;
    openersOf.set(panel, opener.chain);
    openPanels.push(panel);
    setBackgroundInert(true);
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || openPanels[openPanels.length - 1] !== panel) return;
      const active = document.activeElement;
      const items = tabbables(panel);
      const index = items.indexOf(active as HTMLElement);
      if (index === -1 && active !== panel && panel.contains(active)) return;
      const target = items.length === 0 ? panel : items[wrapTab(index, items.length, e.shiftKey) ?? -1];
      if (!target) return;
      e.preventDefault();
      target.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openPanels.splice(openPanels.indexOf(panel), 1);
      if (openPanels.length === 0) setBackgroundInert(false);
      giveFocusBack();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- giveFocusBack reads only opener
  }, [opener, leaving]);

  return (
    <div {...rest} ref={ref} role={role} aria-modal="true" aria-label={label} tabIndex={-1} data-modal-panel="">
      {children}
    </div>
  );
}
