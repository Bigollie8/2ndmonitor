/** The window is created hidden; this is the moment it is shown. */

import { IS_MAC } from './platform';
import { canPlace, windowPlacement } from './windowPlacement';

/** Mirrors `AppReady` in src-tauri/src/main_window.rs. */
export interface AppReady {
  /** False when the app was started in the tray. */
  visible: boolean;
  /** The page or the app was restarted after WebView2 failed. */
  recovered: boolean;
  /** Background workers that stopped before this page was listening. */
  workers_stopped: string[];
}

/** Moving the window normally takes one 120 ms pass. */
const PLACE_LIMIT_MS = 1500;

/** Put the window on its display, then let it be seen. Rust shows it regardless
 *  after four seconds. Nothing here may wait for an animation frame: a hidden
 *  window may never get one. */
export async function showWindow(): Promise<AppReady | null> {
  if (!canPlace) return null;
  try {
    await Promise.race([windowPlacement.start(), new Promise((r) => { setTimeout(r, PLACE_LIMIT_MS); })]);
  } catch (err) {
    console.warn('window placement failed:', err);
  }
  // Fades in as the window appears (styles.css), then gets out of the way:
  // opacity on the root would switch off the glass blur beneath it.
  const root = document.documentElement;
  root.setAttribute('data-entering', '');
  setTimeout(() => root.removeAttribute('data-entering'), 400);
  const { invoke } = await import('@tauri-apps/api/core');
  const ready = await invoke<AppReady>('app_ready');
  // macOS cannot put a hidden window in fullscreen, so finish that now.
  if (IS_MAC && ready.visible) windowPlacement.recheck().catch((err) => console.warn('window placement failed:', err));
  return ready;
}
