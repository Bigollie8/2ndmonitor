// Desktop side of the phone bridge. The Rust server forwards a paired phone's
// invoke as a `phone://invoke` event to this (main) webview; we run the real
// command here — so any command the app has, now or later, works for the
// phone — and hand the result back with `phone_relay_reply`.
//
// The Rust side (phone/route.rs) already refused everything the phone must not
// reach; the prefix check below is a second gate, not the policy.

export interface RelayRequest { rid: number; cmd: string; args?: Record<string, unknown> }

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export function relayAllowed(cmd: string): boolean {
  return typeof cmd === 'string' && cmd.length > 0 && !cmd.startsWith('plugin:') && !cmd.startsWith('phone_');
}

/** JSON-safe form of whatever a command rejected with. */
export function errorValue(err: unknown): unknown {
  if (err instanceof Error) return err.message;
  try { return JSON.parse(JSON.stringify(err ?? null)); } catch { return String(err); }
}

export async function runRelayed(req: RelayRequest, invoke: Invoke): Promise<void> {
  if (!relayAllowed(req.cmd)) {
    await invoke('phone_relay_reply', { rid: req.rid, ok: false, error: 'Not allowed from the phone' });
    return;
  }
  try {
    const value = await invoke(req.cmd, req.args ?? {});
    await invoke('phone_relay_reply', { rid: req.rid, ok: true, value: value === undefined ? null : value });
  } catch (err) {
    await invoke('phone_relay_reply', { rid: req.rid, ok: false, error: errorValue(err) }).catch(() => {});
  }
}

/** Start relaying. Call once from the desktop app; returns an unlisten. */
export async function startPhoneRelay(): Promise<() => void> {
  const [{ invoke }, { listen }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ]);
  return listen<RelayRequest>('phone://invoke', (e) => {
    void runRelayed(e.payload, invoke as Invoke);
  });
}
