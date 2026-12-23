// Desktop side of the phone bridge. The Rust server forwards a paired phone's
// invoke as a `phone://invoke` event to this (main) webview; we run the real
// command here and hand the result back with `phone_relay_reply`. Requests
// that need a saved credential are done here for the phone (pcCommands.ts).
//
// The Rust side (phone/route.rs) decides what a phone may reach and already
// refused the rest; the check below is a second gate, not the policy.
import { isPcCommand, runPcCommand } from './pcCommands';

export interface RelayRequest { rid: number; cmd: string; args?: Record<string, unknown> }

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export function relayAllowed(cmd: string): boolean {
  return typeof cmd === 'string' && cmd.length > 0 && !cmd.startsWith('plugin:') && !cmd.startsWith('phone_') && !cmd.startsWith('secret_');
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
    const args = req.args ?? {};
    const value = isPcCommand(req.cmd) ? await runPcCommand(req.cmd, args, invoke) : await invoke(req.cmd, args);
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
