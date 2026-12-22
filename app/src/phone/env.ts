// Phone companion runtime flag. The Expo shell (2ndmonitor/mobile) injects
// `window.__HUB_PHONE__` before any page script runs; nothing else sets it.
// Pure module: safe to import from anywhere, including under `tsx` tests.

export interface HubPhoneConfig {
  /** Paired device id (hex). */
  deviceId: string;
  /** 32-byte device key, base64. */
  key: string;
  /** Display name of the PC, for the reconnect banner. */
  hubName?: string;
}

declare global {
  interface Window {
    __HUB_PHONE__?: HubPhoneConfig;
    ReactNativeWebView?: { postMessage(data: string): void };
  }
}

export function phoneConfig(): HubPhoneConfig | null {
  if (typeof window === 'undefined') return null;
  const c = window.__HUB_PHONE__;
  return c && typeof c.deviceId === 'string' && typeof c.key === 'string' ? c : null;
}

/** True when this page is the hub UI running inside the phone shell. */
export const isPhone: boolean = phoneConfig() !== null;

export type PhoneLinkState = 'connecting' | 'ready' | 'offline' | 'unpaired';

type StateListener = (s: PhoneLinkState) => void;
const listeners = new Set<StateListener>();
let current: PhoneLinkState = 'connecting';

export function phoneLinkState(): PhoneLinkState {
  return current;
}

export function onPhoneLinkState(fn: StateListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A short message for the person holding the phone (PhoneLinkBanner). */
const noticeListeners = new Set<(text: string) => void>();

export function onPhoneNotice(fn: (text: string) => void): () => void {
  noticeListeners.add(fn);
  return () => { noticeListeners.delete(fn); };
}

export function showPhoneNotice(text: string): void {
  for (const fn of noticeListeners) fn(text);
}

/** True for a refusal the owner can lift on the PC (route.rs, `NEEDS_*`).
 *  Buttons swallow command errors, so these are shown instead of nothing. */
export function isPermissionRefusal(err: unknown): err is string {
  return typeof err === 'string' && err.includes('Settings → Phone');
}

export function setPhoneLinkState(s: PhoneLinkState): void {
  if (s === current) return;
  current = s;
  for (const fn of listeners) fn(s);
  // Let the native shell show its own banner / offer re-pairing.
  try {
    window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'link', state: s }));
  } catch { /* not in the shell */ }
}
