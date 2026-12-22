// Settings → Phone (desktop only). Turns the opt-in phone server on/off,
// pairs a phone by QR, lists paired phones and revokes them. Backed by the
// `phone_*` commands in src-tauri/src/phone/mod.rs.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { isTauri } from '../state/tauri';

interface Host { addr: string; kind: 'lan' | 'tailscale' }
interface Grants { shortcuts: boolean; content: boolean }
interface PhoneDevice { id: string; name: string; createdAt: number; lastSeenAt: number; connected: boolean; grants: Grants }
type Networks = 'all' | 'lan' | 'tailscale';
export interface PhoneStatus {
  enabled: boolean;
  port: number;
  networks: Networks;
  running: boolean;
  error: string | null;
  hubName: string;
  hosts: Host[];
  devices: PhoneDevice[];
  pairing: boolean;
}
interface Pairing { link: string; svg: string; expiresAt: number }

const NETWORKS: { id: Networks; label: string }[] = [
  { id: 'all', label: 'Both' },
  { id: 'lan', label: 'Home network' },
  { id: 'tailscale', label: 'Tailscale' },
];

const MONO = "'JetBrains Mono', ui-monospace, monospace";

/** "Connected", "Last seen 3 min ago", "Never connected". Exported for tests. */
export function seenLabel(d: Pick<PhoneDevice, 'connected' | 'lastSeenAt'>, now: number): string {
  if (d.connected) return 'Connected';
  if (!d.lastSeenAt) return 'Never connected';
  const min = Math.round((now - d.lastSeenAt) / 60000);
  if (min < 1) return 'Last seen just now';
  if (min < 60) return `Last seen ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `Last seen ${h} h ago`;
  return `Last seen ${Math.round(h / 24)} days ago`;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export function PhonePanel({ accent }: { accent: string }) {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const deviceCount = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await call<PhoneStatus>('phone_status');
      setStatus(s);
      // A new phone appeared while the QR was up: pairing finished.
      if (deviceCount.current !== null && s.devices.length > deviceCount.current) setPairing(null);
      deviceCount.current = s.devices.length;
    } catch (e) { setError(String(e)); }
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    void refresh();
    let un: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen('phone:status-changed', () => void refresh()).then((f) => { un = f; }));
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { un?.(); clearInterval(tick); };
  }, [refresh]);

  useEffect(() => {
    if (pairing && now > pairing.expiresAt) setPairing(null);
  }, [now, pairing]);

  if (!isTauri) return <Note text="Phone pairing runs in the desktop app." />;
  if (!status) return <Note text="…" />;

  const toggle = async (enabled: boolean) => {
    setError(null);
    try {
      setStatus(await call<PhoneStatus>('phone_set_enabled', { enabled }));
      if (!enabled) setPairing(null);
    } catch (e) { setError(String(e)); }
  };
  const pair = async () => {
    setError(null);
    try { setPairing(await call<Pairing>('phone_begin_pairing')); } catch (e) { setError(String(e)); }
  };
  const cancel = async () => { setPairing(null); await call('phone_cancel_pairing').catch(() => {}); };
  const revoke = async (d: PhoneDevice) => {
    if (!window.confirm(`Remove ${d.name}? It will need to pair again, and its layout on this PC is deleted.`)) return;
    try { await call('phone_revoke', { id: d.id }); await refresh(); } catch (e) { setError(String(e)); }
  };

  const setNetworks = async (networks: Networks) => {
    setError(null);
    try { setStatus(await call<PhoneStatus>('phone_set_networks', { networks })); setPairing(null); } catch (e) { setError(String(e)); }
  };
  const setGrants = async (d: PhoneDevice, patch: Partial<Grants>) => {
    setError(null);
    try { await call('phone_set_grants', { id: d.id, grants: { ...d.grants, ...patch } }); await refresh(); } catch (e) { setError(String(e)); }
  };

  const lan = status.hosts.filter((h) => h.kind === 'lan');
  const tailscale = status.hosts.filter((h) => h.kind === 'tailscale');
  const secsLeft = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 11.5, color: 'rgba(255,255,255,0.8)' }}>
      <Row>
        <span>Allow phones to connect</span>
        <Btn accent={status.enabled ? accent : undefined} onClick={() => void toggle(!status.enabled)}
          label={status.enabled ? 'On' : 'Off'} />
      </Row>

      {status.enabled && (
        <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
          {status.running
            ? <>Listening on port <code style={{ fontFamily: MONO }}>{status.port}</code>
              {lan.length > 0 && status.networks !== 'tailscale' && <> · Wi-Fi: <code style={{ fontFamily: MONO }}>{lan.map((h) => h.addr).join(', ')}</code></>}
              <br />
              {status.networks === 'lan'
                ? <>Phones can only connect at home, on the same network as this PC.</>
                : tailscale.length > 0
                ? <>Away from home: Tailscale <code style={{ fontFamily: MONO }}>{tailscale[0]!.addr}</code> is included, so a phone on your tailnet connects from anywhere.</>
                : <>Away from home: install Tailscale on this PC and the phone, then open the hub on the phone once at home. It learns the Tailscale address by itself.</>}
            </>
            : <span style={{ color: '#fca5a5' }}>{status.error ?? 'Not running'}</span>}
        </div>
      )}

      {status.enabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <Row>
            <span>Connect over</span>
            <span style={{ display: 'flex', gap: 6 }}>
              {NETWORKS.map((n) => (
                <Btn key={n.id} accent={status.networks === n.id ? accent : undefined} label={n.label}
                  onClick={() => { if (status.networks !== n.id) void setNetworks(n.id); }} />
              ))}
            </span>
          </Row>
          {status.networks !== 'tailscale' && (
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Any network this PC joins counts as its home network. If you take it to public Wi-Fi, choose Tailscale.
            </div>
          )}
        </div>
      )}

      {status.running && !pairing && (
        <Row>
          <span>Add a phone</span>
          <Btn accent={accent} onClick={() => void pair()} label="Pair a phone…" />
        </Row>
      )}

      {pairing && (
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }}>
          {/* The SVG is generated by the `qrcode` crate from our own link; it
              carries no external input. */}
          <div style={{ width: 180, height: 180, background: '#fff', borderRadius: 6, padding: 6, flexShrink: 0 }}
            dangerouslySetInnerHTML={{ __html: pairing.svg.replace(/<\?xml[^>]*>/, '').replace('<svg ', '<svg width="100%" height="100%" ') }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>Scan with the Hub Remote app</div>
            <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
              Open Hub Remote on your phone, tap <b>Pair a PC</b> and point the camera here.
              The phone must be on the same Wi-Fi (or your Tailscale network). Expires in {secsLeft}s.
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <Btn onClick={() => void navigator.clipboard?.writeText(pairing.link)} label="Copy link" />
              <Btn onClick={() => void cancel()} label="Cancel" />
            </div>
          </div>
        </div>
      )}

      {status.devices.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 10, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Paired phones</div>
          {status.devices.map((d) => (
            <div key={d.id} style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '6px 0' }}>
            <Row>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span style={{ width: 7, height: 7, borderRadius: 4, flexShrink: 0, background: d.connected ? accent : 'rgba(255,255,255,0.2)' }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
                <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{seenLabel(d, now)}</span>
              </span>
              <Btn onClick={() => void revoke(d)} label="Remove" />
            </Row>
            <Permission accent={accent} on={d.grants.shortcuts}
              label="Send shortcuts, open links and copy text on this PC"
              onClick={() => void setGrants(d, { shortcuts: !d.grants.shortcuts })} />
            <Permission accent={accent} on={d.grants.content}
              label="Install and edit add-ons, and post to the marketplace"
              onClick={() => void setGrants(d, { content: !d.grants.content })} />
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.5 }}>
        Each phone has its own profiles and layout, edited on the phone. A paired phone can show tiles and control
        media and volume. Anything more is off until you allow it above. Accounts, saved keys and tokens stay on this PC.
        What tiles show and what you tap is encrypted with a key exchanged when you pair. The page itself is not:
        it loads over plain HTTP each time you open it, so someone who controls the network could change it.
        Use this on networks you trust. Over Tailscale everything is encrypted.
      </div>
      {error && <div style={{ fontSize: 10.5, color: '#fca5a5' }}>{error}</div>}
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>{children}</div>;
}

function Permission({ label, on, onClick, accent }: { label: string; on: boolean; onClick: () => void; accent: string }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 15, fontSize: 10.5, color: 'rgba(255,255,255,0.65)', cursor: 'pointer' }}>
      <input type="checkbox" checked={on} onChange={onClick} style={{ accentColor: accent, margin: 0 }} />
      {label}
    </label>
  );
}

function Btn({ label, onClick, accent }: { label: string; onClick: () => void; accent?: string }) {
  return (
    <button type="button" onClick={onClick} style={{
      padding: '5px 14px', fontSize: 11.5, fontWeight: 600, flexShrink: 0,
      borderRadius: 'var(--control-radius, 6px)', cursor: 'pointer',
      background: accent ? `${accent}22` : 'var(--control-bg, rgba(255,255,255,0.08))',
      border: accent ? `1px solid ${accent}44` : '1px solid var(--control-border, rgba(255,255,255,0.12))',
      color: accent ?? 'rgba(255,255,255,0.85)',
    }}>{label}</button>
  );
}

function Note({ text }: { text: string }) {
  return <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{text}</div>;
}
