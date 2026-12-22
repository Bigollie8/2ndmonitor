// Focus arithmetic behind components/ModalPanel. Pure, so node can test it.

/** Which control Tab must be sent to, or null to let the browser move focus
 *  itself. `index` is the focused control's position, -1 when focus is not on
 *  one of them. Only meaningful for count > 0. */
export function wrapTab(index: number, count: number, back: boolean): number | null {
  if (index === -1) return back ? count - 1 : 0;
  if (back) return index === 0 ? count - 1 : null;
  return index === count - 1 ? 0 : null;
}

/** The nearest opener still in the document. */
export function firstConnected<T extends { isConnected: boolean }>(openers: readonly T[]): T | undefined {
  return openers.find((el) => el.isConnected);
}
