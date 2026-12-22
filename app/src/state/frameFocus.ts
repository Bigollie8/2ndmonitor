// ─────────────────────────────────────────────────────────────────────────────
// Keeps the keyboard with the page.
//
// A click on a sandboxed frame moves keyboard focus into that frame's document,
// and key presses are then delivered there, never to the page that embeds it.
// A visualizer bundle fills its whole tile with such a frame, so one click on
// the picture silenced every shortcut (V, F11, Esc, Ctrl+K) until something else
// in the page was clicked. Bundles get pointer events either way, and none of
// them is handed the keyboard by the sandbox contract.
// ─────────────────────────────────────────────────────────────────────────────

interface FrameLike { blur(): void }
interface DocLike { activeElement: unknown; hasFocus(): boolean }
interface WinLike {
  addEventListener(type: 'blur', fn: () => void): void;
  removeEventListener(type: 'blur', fn: () => void): void;
  focus(): void;
  setTimeout(fn: () => void, ms: number): unknown;
}

/** While mounted, give focus back to the page whenever it lands in `frame`.
 *  Returns the function that stops it. */
export function keepKeyboardOutOf(
  frame: () => FrameLike | null,
  win: WinLike = window,
  doc: DocLike = document,
): () => void {
  const reclaim = () => {
    const f = frame();
    // `hasFocus` is true while this window, or a frame inside it, is the one
    // being typed into. When it is false the person went to another program,
    // and taking focus back would pull the app in front of what they are doing.
    if (!f || doc.activeElement !== f || !doc.hasFocus()) return;
    f.blur();
    win.focus();
  };
  // The page's own `blur` is the signal: it fires as focus enters a frame. Look
  // again on the next task too, for the browsers that update `activeElement`
  // only after the event.
  const onBlur = () => { reclaim(); win.setTimeout(reclaim, 0); };
  win.addEventListener('blur', onBlur);
  return () => win.removeEventListener('blur', onBlur);
}
