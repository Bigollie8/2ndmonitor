// Installs a stand-in for `window.__TAURI_INTERNALS__` when the hub UI runs in
// the phone shell, so every existing `@tauri-apps/api` call — invoke, listen,
// window/webview helpers — works unchanged over the bridge to the PC.
//
// MUST be the first import in main.tsx: several modules capture
// `isTauri = '__TAURI_INTERNALS__' in window` at import time.
import { Bridge, type SocketLike } from './bridge';
import { isPermissionRefusal, phoneConfig, postToShell, setPhoneLinkState, showPhoneNotice } from './env';

type Handler = (ev: { event: string; id: number; payload: unknown }) => void;

/** Answers for Tauri plugin commands, which never go to the PC (the server
 *  denies `plugin:*`). Window/webview queries get phone-shaped values; actions
 *  on the PC's window are no-ops; anything else is unavailable. Exported for tests. */
export function localPluginAnswer(cmd: string, view: { w: number; h: number; dpr: number }):
  { ok: true; value: unknown } | { ok: false; error: string } {
  const [plugin, name = ''] = cmd.slice('plugin:'.length).split('|');
  const size = { width: Math.round(view.w * view.dpr), height: Math.round(view.h * view.dpr) };
  const monitor = {
    name: 'Phone', size, position: { x: 0, y: 0 }, scaleFactor: view.dpr,
    workArea: { position: { x: 0, y: 0 }, size },
  };
  if (plugin === 'window' || plugin === 'webview') {
    if (name === 'create_webview' || name === 'create_webview_window' || name === 'create') {
      return { ok: false, error: 'Browser tiles only run on the PC' };
    }
    if (name.startsWith('is_')) return { ok: true, value: name === 'is_visible' || name === 'is_focused' };
    if (name === 'scale_factor') return { ok: true, value: view.dpr };
    if (name === 'inner_size' || name === 'outer_size' || name === 'size') return { ok: true, value: size };
    if (name === 'inner_position' || name === 'outer_position' || name === 'position') return { ok: true, value: { x: 0, y: 0 } };
    if (name === 'current_monitor' || name === 'primary_monitor' || name === 'monitor_from_point') return { ok: true, value: monitor };
    if (name === 'available_monitors') return { ok: true, value: [monitor] };
    if (name === 'title') return { ok: true, value: 'Second-Monitor Hub' };
    if (name === 'get_all_windows' || name === 'get_all_webviews') return { ok: true, value: [] };
    return { ok: true, value: null };
  }
  if (plugin === 'autostart' && name === 'is_enabled') return { ok: true, value: false };
  if (plugin === 'updater' && name === 'check') return { ok: true, value: null };
  if (plugin === 'app' && name === 'version') return { ok: true, value: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0' };
  return { ok: false, error: 'Not available on the phone' };
}

function openSocket(url: string): SocketLike {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer'; // audio frames
  return ws as unknown as SocketLike;
}

export function installPhoneShim(connect: (url: string) => SocketLike = openSocket): void {
  const cfg = phoneConfig();
  if (!cfg || '__TAURI_INTERNALS__' in window) return;

  const callbacks = new Map<number, (data: unknown) => void>();
  const newCallbackId = () => {
    let id = 0;
    do { id = (crypto.getRandomValues(new Uint32Array(1))[0] >>> 1) || 1; } while (callbacks.has(id));
    return id;
  };

  // event name → (local listener id → handler)
  const listeners = new Map<string, Map<number, Handler>>();
  let nextListener = 1;

  const dispatch = (event: string, payload: unknown) => {
    const set = listeners.get(event);
    if (!set) return;
    for (const [id, h] of [...set]) {
      try { h({ event, id, payload }); } catch (e) { console.error(e); }
    }
  };

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const bridgeUrl = (host: string) => `${proto}//${host}/bridge?device=${encodeURIComponent(cfg.deviceId)}`;
  let linkHost = location.host;
  const bridge = new Bridge({
    url: bridgeUrl(linkHost),
    key: cfg.key,
    connect,
    onState: setPhoneLinkState,
    onEvent: dispatch,
    onHosts: (hosts) => { if (Array.isArray(hosts)) postToShell({ type: 'hosts', hosts }); },
    onReload: () => {
      // Once the link moved, this page's own address may be dead: the shell loads the other one.
      if (linkHost === location.host) location.reload(); else postToShell({ type: 'replaced' });
    },
    isUnpaired: async () => {
      // Bounded: reconnecting waits for this answer.
      const ctl = new AbortController();
      const limit = setTimeout(() => ctl.abort(), 5000);
      const r = await fetch(`/api/device?device=${encodeURIComponent(cfg.deviceId)}`, { cache: 'no-store', signal: ctl.signal })
        .finally(() => clearTimeout(limit));
      if (!r.ok) return false;
      const j = (await r.json()) as { paired?: boolean };
      return j.paired === false;
    },
  });

  const removeListener = (event: string, id: number) => {
    const set = listeners.get(event);
    if (!set) return;
    set.delete(id);
    if (set.size === 0) {
      listeners.delete(event);
      bridge.unlisten(event);
    }
  };

  const eventPlugin = (name: string, args: Record<string, unknown>): unknown => {
    const event = String(args.event ?? '');
    switch (name) {
      case 'listen': {
        const cbId = args.handler as number;
        const id = nextListener++;
        const handler: Handler = (ev) => callbacks.get(cbId)?.(ev);
        let set = listeners.get(event);
        if (!set) { set = new Map(); listeners.set(event, set); bridge.listen(event); }
        set.set(id, handler);
        return id;
      }
      case 'unlisten':
        removeListener(event, Number(args.eventId));
        return null;
      case 'emit':
      case 'emit_to':
        // Front-end-only events stay on the phone.
        queueMicrotask(() => dispatch(event, args.payload));
        return null;
      default:
        return null;
    }
  };

  const internals = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
    plugins: { path: { sep: '/', delimiter: ':' } },
    callbacks,
    transformCallback(callback?: (data: unknown) => void, once = false): number {
      const id = newCallbackId();
      callbacks.set(id, (data) => {
        if (once) callbacks.delete(id);
        callback?.(data);
      });
      return id;
    },
    unregisterCallback(id: number) { callbacks.delete(id); },
    runCallback(id: number, data: unknown) { callbacks.get(id)?.(data); },
    convertFileSrc(path: string): string { return path; },
    async invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
      if (cmd.startsWith('plugin:event|')) return eventPlugin(cmd.slice('plugin:event|'.length), args);
      if (cmd.startsWith('plugin:')) {
        const a = localPluginAnswer(cmd, { w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 });
        if (a.ok) return a.value;
        throw a.error;
      }
      try {
        return await bridge.invoke(cmd, args);
      } catch (e) {
        if (isPermissionRefusal(e)) showPhoneNotice(e);
        throw e;
      }
    },
  };

  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: internals, configurable: false });
  Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
    value: { unregisterListener: removeListener },
    configurable: false,
  });
  (window as unknown as { isTauri: boolean }).isTauri = true;
  bridge.start();
  window.__HUB_MOVE__ = (host) => {
    if (!/^[0-9.]+$/.test(host)) return;
    linkHost = `${host}:${location.port}`;
    bridge.moveTo(bridgeUrl(linkHost));
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) bridge.wake(); });
}

installPhoneShim();
