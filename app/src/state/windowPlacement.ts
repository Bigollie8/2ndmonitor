/** Moves the main window: fullscreen on a display, windowed again, and the
 *  reaction to monitors coming and going. One controller per app, shared by
 *  F11, Settings, onboarding and the tray menu.
 *
 *  Fullscreen is deliberately NOT `setFullscreen()` (0.8.3). Windows'
 *  fullscreen state drops the window's transparency, so glass went flat grey.
 *  Borderless instead: strip decorations and size the window to the monitor,
 *  and it stays an ordinary composited window. The trade is the taskbar: a
 *  normal window at monitor bounds sits UNDER it, so covering it means being
 *  always-on-top for the duration.
 *
 *  macOS is the exception: it keeps the menu bar and Dock above a borderless
 *  window, so there the window gets the system's own fullscreen (`native`),
 *  which the green button and the app menu can also switch. */

import { useSyncExternalStore } from 'react';
import type { Window } from '@tauri-apps/api/window';
import { atTarget, convergeOnRect, type ConvergeResult, type Rect, type WindowDriver } from './f11';
import {
  centredOn, DEFAULT_PLACEMENT, displayUnder, onDisplaysChanged, parsePlacement, windowedRect,
  type Display, type Placement, type Windowed,
} from './placement';
import { IS_MAC } from './platform';
import { isTauri } from './tauri';
import { isPhone } from '../phone/env';

export interface PlacementDriver extends WindowDriver {
  displays(): Promise<Display[]>;
  isMaximized(): Promise<boolean>;
  isMinimized(): Promise<boolean>;
  isVisible(): Promise<boolean>;
  maximize(): Promise<void>;
  unmaximize(): Promise<void>;
  minimize(): Promise<void>;
  /** Undo minimize without taking the keyboard from another app. */
  restoreQuietly(): Promise<void>;
  setAlwaysOnTop(on: boolean): Promise<void>;
  /** On: an ordinary window. Off: borderless, not resizable, any size. */
  setFramed(on: boolean): Promise<void>;
  /** The system's own fullscreen, where filling a display has to use it.
   *  `set` resolves once the change has played out. */
  native?: { get(): Promise<boolean>; set(on: boolean): Promise<void> };
}

export interface PlacementStore { load(): Placement; save(p: Placement): void }

export interface PlacementState {
  /** The window is covering a display right now. */
  filling: boolean;
  /** Why it could not be made to cover it, for the diagnostic card. */
  report: string | null;
  /** The display the window is on, once known. */
  on: string | null;
}

export function createPlacement(win: PlacementDriver, store: PlacementStore) {
  let state: PlacementState = { filling: false, report: null, on: null };
  let placement = store.load();
  /** We minimized the window because its display went away. */
  let steppedAside = false;
  const listeners = new Set<() => void>();
  /** The last attempt to cover a display that did not work out: what was
   *  wanted and where the window ended up. */
  let missed: { target: Rect; settled: Rect } | null = null;
  const set = (next: Partial<PlacementState>) => {
    if ((Object.keys(next) as (keyof PlacementState)[]).every((k) => state[k] === next[k])) return;
    state = { ...state, ...next };
    for (const l of [...listeners]) l();
  };
  const remember = (next: Placement) => { placement = next; store.save(next); };

  // One move at a time: a display change during an F11 would otherwise read
  // half-applied geometry and save it.
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };

  const client = async (): Promise<Rect> => {
    const [p, s] = [await win.innerPosition(), await win.innerSize()];
    return { ...p, ...s };
  };

  const fillNative = async (native: NonNullable<PlacementDriver['native']>, d: Display, displays: Display[]) => {
    let on = await native.get();
    const there = displayUnder(await client(), displays)?.id === d.id;
    if (state.filling && on && there) return;
    // Entered with the green button there is no windowed rect to read; the
    // system still knows it.
    const windowed = placement.fill && placement.windowed ? placement.windowed
      : on ? null : { ...await win.outerPosition(), ...await win.innerSize(), max: false };
    remember({ fill: true, display: d.id, windowed });
    steppedAside = false;
    const goThere = async () => {
      if (!there) await place({ ...centredOn(d, windowed ?? await win.innerSize()), max: false });
    };
    // A window that is not on screen yet cannot enter fullscreen: `recheck`
    // does the rest once it is.
    if (!on && !await win.isVisible()) {
      await goThere();
      set({ on: d.id });
      return;
    }
    if (on && !there) { await native.set(false); on = false; }
    if (!on) {
      await goThere();
      await native.set(true);
    }
    set({ filling: true, on: d.id, report: null });
  };

  const fill = async (d: Display, displays: Display[]) => {
    if (win.native) { await fillNative(win.native, d, displays); return; }
    const before = await client();
    if (!state.filling) {
      // Windows refuses to move or resize a MAXIMIZED window. Capture the rect
      // AFTER unmaximizing: that is the true restore-down geometry.
      const max = await win.isMaximized();
      if (max) await win.unmaximize();
      // Already meant to be filling (a new run, or the display came back): the
      // window may still have the monitor's size, so keep the rect we know.
      const windowed: Windowed | null = placement.fill && placement.windowed
        ? placement.windowed
        : { ...await win.outerPosition(), ...await win.innerSize(), max };
      remember({ fill: true, display: d.id, windowed });
      set({ filling: true, on: d.id });
      // Not resizable: an undecorated resizable window keeps invisible resize
      // handles on its edges, and the page never sees the pointer there.
      await win.setFramed(false);
    } else {
      remember({ ...placement, fill: true, display: d.id });
      set({ on: d.id });
    }
    steppedAside = false;
    missed = null;
    const target: Rect = { x: d.x, y: d.y, w: d.w, h: d.h };
    const result = await convergeOnRect(win, target, {
      onMiss: (pass, s) => console.warn(
        `F11: settled at ${s.x},${s.y} ${s.w}x${s.h}, wanted ${d.x},${d.y} ${d.w}x${d.h} (pass ${pass})`,
      ),
    });
    if (!result.converged) {
      // Park on the plain target: the last correction came from measurements
      // the loop just proved it cannot trust.
      await win.setPosition(target.x, target.y);
      await win.setSize(target.w, target.h);
      await win.wait(120);
      missed = { target, settled: await client() };
    }
    set({ report: result.converged ? null : describe(result, target, before, d, displays) });
    await win.setAlwaysOnTop(true);
  };

  const unfill = async (rect: Windowed | null) => {
    set({ filling: false, report: null });
    if (win.native) {
      if (await win.native.get()) await win.native.set(false);
    } else {
      await win.setAlwaysOnTop(false);
      await win.setFramed(true);
    }
    if (rect) await place(rect);
  };

  /** Put an ordinary window at an outer position and client size. Position
   *  first: crossing to a display with another scale makes Windows resize the
   *  window, possibly after our own resize, hence the second look. */
  const place = async (rect: Windowed) => {
    for (let pass = 0; pass < 2; pass++) {
      await win.setPosition(rect.x, rect.y);
      await win.setSize(rect.w, rect.h);
      await win.wait(120);
      const [p, s] = [await win.outerPosition(), await win.innerSize()];
      if (p.x === rect.x && p.y === rect.y && s.w === rect.w && s.h === rect.h) break;
    }
    if (rect.max) await win.maximize();
  };

  const here = async (displays: Display[]) =>
    displayUnder(await client(), displays) ?? displays.find((d) => d.primary) ?? displays[0] ?? null;

  const settle = async (opened: boolean) => {
    const displays = await win.displays();
    // Nothing useful can be done to a minimized window. Only stop it being on
    // top of everything; the rest happens when it is opened (see `recheck`).
    if (await win.isMinimized()) {
      const back = placement.fill && displays.some((d) => d.id === placement.display);
      if (!back) {
        if (state.filling && displays.length > 0) await win.setAlwaysOnTop(false);
        return;
      }
      if (!steppedAside) return;
      await win.restoreQuietly();
      if (await win.isMinimized()) return;
    }
    const now = await client();
    const act = onDisplaysChanged(placement, state.filling, now, displays);
    // Trying again from where the last attempt left it would only move the
    // window about and bring back a report the user has dismissed.
    const hopeless = act.do === 'fill' && state.filling && missed !== null
      && atTarget(missed.target, act.on) && atTarget(missed.settled, now);
    if (act.do === 'fill' && !hopeless) await fill(act.on, displays);
    else if (act.do === 'step-aside') {
      const old = placement.windowed;
      const rect = windowedRect(old, displays, null);
      // It never had a place on the displays that are left, so do not drop it
      // on top of whatever is being done there, unless it was just asked for.
      const hide = rect !== old && !opened && await win.isVisible();
      // Maximizing takes the keyboard, now and again when it is undone.
      await unfill(hide && rect ? { ...rect, max: false } : rect);
      if (hide) {
        steppedAside = true;
        await win.minimize();
      }
    } else if (state.filling && !win.native) await win.setAlwaysOnTop(true);
    const d = await here(displays);
    if (d) set({ on: d.id });
  };

  return {
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    getSnapshot: () => state,
    displays: () => win.displays(),
    dismissReport: () => set({ report: null }),

    /** Once per page load, after the window-state plugin restored the window.
     *  If the app quit while filling a display, that restored a window of the
     *  display's size, so either fill again or put the real one back. */
    start: () => run(async () => {
      const displays = await win.displays();
      if (displays.length === 0) return;
      if (placement.fill) {
        const home = displays.find((d) => d.id === placement.display);
        if (home) { await fill(home, displays); return; }
        await unfill(windowedRect(placement.windowed, displays, null));
      }
      const d = await here(displays);
      if (d) set({ on: d.id });
    }),

    /** F11. */
    toggle: () => run(async () => {
      const displays = await win.displays();
      if (state.filling) {
        const rect = win.native && !placement.windowed ? null
          : windowedRect(placement.windowed, displays, placement.display);
        remember({ ...placement, fill: false });
        await unfill(rect);
      } else {
        const d = await here(displays);
        if (!d) { console.warn('F11: no monitor reported; ignoring'); return; }
        // A fresh choice: do not reuse a rect kept for an unplugged display.
        if (placement.fill) remember({ ...placement, fill: false });
        await fill(d, displays);
      }
    }),

    /** Live on this display, filling it if the window is filling one now. */
    moveTo: (id: string) => run(async () => {
      const displays = await win.displays();
      const d = displays.find((x) => x.id === id);
      if (!d) return;
      if (state.filling) { await fill(d, displays); return; }
      const max = await win.isMaximized();
      if (max) await win.unmaximize();
      const rect = centredOn(d, await win.innerSize());
      remember({ ...placement, fill: false });
      await place({ ...rect, max });
      set({ on: d.id });
    }),

    /** The set of monitors changed and has settled. `opened`: the window was
     *  shown or restored, and may have missed a change while it was away. */
    recheck: (opened = false) => run(() => settle(opened)),

    /** The window changed size: the system's fullscreen may have been switched
     *  from outside. */
    syncNative: () => run(async () => {
      if (!win.native) return;
      const on = await win.native.get();
      if (on === state.filling) return;
      const displays = await win.displays();
      if (on) {
        const d = await here(displays);
        if (d) await fill(d, displays);
      } else if (displays.some((d) => d.id === placement.display)) {
        remember({ ...placement, fill: false });
        set({ filling: false });
      } else await settle(false); // its display went away, nobody left it
    }),
  };
}

function describe(r: ConvergeResult, target: Rect, before: Rect, on: Display, displays: Display[]): string {
  const { settled, request: req, frame } = r;
  const sign = (n: number) => `${n >= 0 ? '+' : ''}${n}`;
  const line = (d: Display) => `${d.id} at ${d.x},${d.y} ${d.w}x${d.h} scale ${d.scale}`;
  return [
    `target  : ${target.x},${target.y} ${target.w}x${target.h}`,
    `settled : ${settled.x},${settled.y} ${settled.w}x${settled.h}`,
    `request : ${req.x},${req.y} ${req.w}x${req.h}`,
    `frame   : client ${sign(frame.dx)},${sign(frame.dy)} inside outer; outer ${frame.dw}x${frame.dh} larger`,
    `window  : ${before.x},${before.y} ${before.w}x${before.h}`,
    `monitor : ${line(on)}`,
    ...displays.map((d, i) => `display${i}: ${line(d)}`),
  ].join('\n');
}

// ───────────────────────────── the real window ─────────────────────────────

/** Logical px, as in tauri.conf.json: narrower, and the top bar pushes the
 *  window's own close button out of view. Lifted while filling, so that a
 *  monitor smaller than this can still be covered. */
const MIN_W = 860;
const MIN_H = 480;

/** How long macOS takes to slide a window in or out of fullscreen. */
const MAC_TRANSITION_MS = 1000;

const api = () => import('@tauri-apps/api/window');
const current = async () => (await api()).getCurrentWindow();

/** What `measured` needs of Tauri's window. */
export type NativeWindow = Pick<Window,
  'scaleFactor' | 'setPosition' | 'setSize' | 'innerPosition' | 'innerSize' | 'outerPosition' | 'outerSize'>;

/** Measures and moves the window in the coordinates of `Display`. On macOS
 *  (`points`) tao converts with the scale of the display the window is on NOW,
 *  which is the wrong one while moving to another, so ask in points and undo
 *  the conversion when reading. */
export function measured(
  win: () => Promise<NativeWindow>, points: boolean,
): Omit<WindowDriver, 'wait'> {
  const dpi = () => import('@tauri-apps/api/dpi');
  const unit = async (w: NativeWindow) => (points ? w.scaleFactor() : 1);
  const at = async (read: 'innerPosition' | 'outerPosition') => {
    const w = await win();
    const [p, k] = [await w[read](), await unit(w)];
    return { x: p.x / k, y: p.y / k };
  };
  const size = async (read: 'innerSize' | 'outerSize') => {
    const w = await win();
    const [s, k] = [await w[read](), await unit(w)];
    return { w: s.width / k, h: s.height / k };
  };
  return {
    setPosition: async (x, y) => {
      const { LogicalPosition, PhysicalPosition } = await dpi();
      await (await win()).setPosition(points ? new LogicalPosition(x, y) : new PhysicalPosition(x, y));
    },
    setSize: async (w, h) => {
      const { LogicalSize, PhysicalSize } = await dpi();
      await (await win()).setSize(points ? new LogicalSize(w, h) : new PhysicalSize(w, h));
    },
    innerPosition: () => at('innerPosition'),
    innerSize: () => size('innerSize'),
    outerPosition: () => at('outerPosition'),
    outerSize: () => size('outerSize'),
  };
}

const tauriWindow: PlacementDriver = {
  ...measured(current, IS_MAC),
  displays: async () => (await import('@tauri-apps/api/core')).invoke<Display[]>('displays_list'),
  wait: (ms) => new Promise<void>((r) => { setTimeout(r, ms); }),
  isMaximized: async () => (await current()).isMaximized(),
  isMinimized: async () => (await current()).isMinimized(),
  isVisible: async () => (await current()).isVisible(),
  maximize: async () => (await current()).maximize(),
  unmaximize: async () => (await current()).unmaximize(),
  minimize: async () => (await current()).minimize(),
  restoreQuietly: async () => (await import('@tauri-apps/api/core')).invoke<void>('restore_quietly'),
  setAlwaysOnTop: async (on) => (await current()).setAlwaysOnTop(on),
  setFramed: async (on) => {
    const { LogicalSize } = await api();
    const win = await current();
    await win.setMinSize(on ? new LogicalSize(MIN_W, MIN_H) : null);
    // Windows lives undecorated for life (0.9.6), so never turned back on.
    if (!on) await win.setDecorations(false);
    await win.setResizable(on);
  },
  native: IS_MAC ? {
    get: async () => (await current()).isFullscreen(),
    set: async (on) => {
      await (await current()).setFullscreen(on);
      // It answers at once and then animates; a move made meanwhile is lost.
      await new Promise<void>((r) => { setTimeout(r, MAC_TRANSITION_MS); });
    },
  } : undefined,
};

const KEY = 'hub:placement:v1';
const localStore: PlacementStore = {
  load: () => {
    try { return parsePlacement(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return DEFAULT_PLACEMENT; }
  },
  save: (p) => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private or full: this run still works */ } },
};

/** Whether there is a window of ours to place. */
export const canPlace = isTauri && !isPhone;
export const windowPlacement = createPlacement(tauriWindow, localStore);
export const usePlacement = () => useSyncExternalStore(windowPlacement.subscribe, windowPlacement.getSnapshot);

/** Mirrors `PlacementRequest` in src-tauri/src/tray.rs. */
export interface PlacementRequest { display: string | null }

/** How often macOS is asked for its displays, and only while filling one. */
const MAC_CHECK_MS = 5000;

/** React to the tray menu, to monitors, and to being restored after either
 *  happened while minimized. Returns the way to stop. */
export function watchPlacement(): () => void {
  if (!canPlace) return () => {};
  let stopped = false;
  const offs: (() => void)[] = [];
  const attempt = (job: Promise<unknown>) => { job.catch((err) => console.warn('window placement failed:', err)); };
  const keep = (off: () => void) => { if (stopped) off(); else offs.push(off); };
  void (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    keep(await listen('hub://displays-changed', () => attempt(windowPlacement.recheck())));
    keep(await listen<boolean>('hub://window-visibility', (e) => { if (e.payload) attempt(windowPlacement.recheck(true)); }));
    keep(await listen<PlacementRequest>('hub://placement', (e) => attempt(
      e.payload.display === null ? windowPlacement.toggle() : windowPlacement.moveTo(e.payload.display),
    )));
    if (IS_MAC) {
      attempt(windowPlacement.syncNative());
      keep(await (await current()).onResized(() => attempt(windowPlacement.syncNative())));
    }
  })().catch((err) => console.warn('window placement events unavailable:', err));
  if (IS_MAC) {
    const timer = setInterval(() => { if (localStore.load().fill) attempt(windowPlacement.recheck()); }, MAC_CHECK_MS);
    offs.push(() => clearInterval(timer));
  }
  return () => { stopped = true; for (const off of offs) off(); };
}
