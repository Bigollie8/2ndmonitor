// Who is in front: the streaming browser is a native child webview that paints
// above all HTML, whatever the z-index. An alert says where it needs to be
// seen, the browser gives up that part of its tile, and the alert only counts
// as seen once the view has really moved.

export interface ViewRect { left: number; top: number; width: number; height: number }

/** Space left between the native view and an alert. */
const GAP = 8;
/** Smaller than this and the browser is hidden instead of squeezed. */
const MIN_W = 240;
const MIN_H = 135;

let view: { rect: ViewRect; visible: boolean } | null = null;
let alertRect: ViewRect | null = null;
const listeners = new Set<() => void>();

const notify = () => { for (const l of listeners) l(); };
const same = (a: ViewRect | null, b: ViewRect | null) => a === b
  || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

export function subscribeNativeView(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Where the native view last confirmed to be, in CSS pixels. Null: there is none. */
export function setNativeView(rect: ViewRect | null, visible = true): void {
  if (same(view?.rect ?? null, rect) && (view?.visible ?? visible) === visible) return;
  view = rect && { rect, visible };
  notify();
}

export function setNativeViewVisible(visible: boolean): void {
  if (view) setNativeView(view.rect, visible);
}

/** True while there is a native view, hidden or not. */
export const hasNativeView = (): boolean => view !== null;

/** Where the alert card or dot is, or null when there is none. */
export function setAlertRect(rect: ViewRect | null): void {
  if (same(alertRect, rect)) return;
  alertRect = rect;
  notify();
}

export const readAlertRect = (): ViewRect | null => alertRect;

function overlaps(a: ViewRect, b: ViewRect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width
    && a.top < b.top + b.height && b.top < a.top + a.height;
}

export function isAlertCovered(): boolean {
  return !!view?.visible && !!alertRect && overlaps(view.rect, alertRect);
}

/** The largest part of `rect` that stays off `keepOff`: `rect` itself when they
 *  do not touch, null when what is left is too small to watch. */
export function clearOf(rect: ViewRect, keepOff: ViewRect | null): ViewRect | null {
  if (!keepOff || !overlaps(rect, keepOff)) return rect;
  const right = rect.left + rect.width, bottom = rect.top + rect.height;
  const below = keepOff.top + keepOff.height + GAP, after = keepOff.left + keepOff.width + GAP;
  const best = [
    { ...rect, height: keepOff.top - GAP - rect.top },
    { ...rect, top: below, height: bottom - below },
    { ...rect, width: keepOff.left - GAP - rect.left },
    { ...rect, left: after, width: right - after },
  ].filter((r) => r.width >= MIN_W && r.height >= MIN_H)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  return best ?? null;
}
