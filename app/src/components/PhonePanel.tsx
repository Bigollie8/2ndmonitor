// Settings → Phone (desktop only). Turns the opt-in phone server on/off,
// pairs a phone by QR, lists paired phones and revokes them. Backed by the
// `phone_*` commands in src-tauri/src/phone/mod.rs.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { isTauri } from '../state/tauri';
import { Btn, PairedCard, PairingCard, field, type Pairing } from './PhonePairing';

interface Host { addr: string; kind: 'lan' | 'tailscale' }
interface Grants { shortcuts: boolean; content: boolean }
interface PhoneDevice { id: string; name: string; createdAt: number; lastSeenAt: number; connected: boolean; hasLayout: boolean; grants: Grants }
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
  /** When anything on the network last reached the phone server. 0 = never. */
  lastRequestAt: number;
}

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
  /** The phone that just paired, until its card is closed. */
  const [arrived, setArrived] = useState<{ id: string; again: boolean } | null>(null);
  const [port, setPort] = useState('');

  const refresh = useCallback(async () => {
    try {
      setStatus(await call<PhoneStatus>('phone_status'));
    } catch (e) { setError(String(e)); }
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    void refresh();
    let gone = false;
    const un: (() => void)[] = [];
    const keep = (f: () => void) => { if (gone) f(); else un.push(f); };
    void import('@tauri-apps/api/event').then(({ listen }) => {
      void listen('phone:status-changed', () => void refresh()).then(keep);
      void listen<{ id: string; again: boolean }>('phone:paired', (e) => {
        void refresh().then(() => { if (!gone) { setPairing(null); setArrived(e.payload); } });
      }).then(keep);
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { gone = true; un.forEach((f) => f()); clearInterval(tick); };
  }, [refresh]);

  // While a code is up, see whether anything reaches this PC.
  const waiting = pairing !== null;
  useEffect(() => {
    if (!waiting) return;
    const poll = setInterval(() => void refresh(), 5000);
    return () => clearInterval(poll);
  }, [waiting, refresh]);

  if (!isTauri) return <Note text="Phone pairing runs in the desktop app." />;
  if (!status) return <Note text="…" />;

  const toggle = async (enabled: boolean, onPort?: number) => {
    setError(null);
    try {
      setStatus(await call<PhoneStatus>('phone_set_enabled', { enabled, port: onPort ?? null }));
      if (!enabled) setPairing(null);
    } catch (e) { setError(String(e)); }
  };
  const pair = async () => {
    setError(null);
    setArrived(null);
    const startedAt = Date.now();
    try {
      setPairing({ ...await call<Omit<Pairing, 'startedAt'>>('phone_begin_pairing'), startedAt });
      setNow(Date.now());
    } catch (e) { setError(String(e)); }
  };
  const cancel = async () => { setPairing(null); await call('phone_cancel_pairing').catch(() => {}); };
  const act = async (cmd: string, args?: Record<string, unknown>) => {
    setError(null);
    try { await call(cmd, args); await refresh(); } catch (e) { setError(String(e)); }
  };
  const copyLayout = (from: PhoneDevice, to: PhoneDevice) => {
    if (to.hasLayout && !window.confirm(`Replace the layout on ${to.name} with a copy of the one from ${from.name}?`)) return;
    void act('phone_copy_layout', { from: from.id, to: to.id });
  };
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
  const newPhone = arrived ? status.devices.find((d) => d.id === arrived.id) : undefined;
  const newPort = Number(port);
  const portOk = Number.isInteger(newPort) && newPort >= 1024 && newPort <= 65535;
  const copyFrom = (to: PhoneDevice) => {
    const others = status.devices.filter((d) => d.id !== to.id && d.hasLayout);
    return others.length === 0 ? undefined : (
      <select aria-label={`Copy a layout to ${to.name}`} value="" style={{ ...field, fontSize: 10.5, alignSelf: 'flex-start' }}
        onChange={(e) => { const from = others.find((d) => d.id === e.target.value); if (from) copyLayout(from, to); }}>
        <option value="">Copy layout from…</option>
        {others.map((d) => <option key={d.id} value={d.id}>{d.name} ({seenLabel(d, now).toLowerCase()})</option>)}
      </select>
    );
  };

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

      {status.enabled && !status.running && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <Row>
            <label htmlFor="phone-port">Another program may be using this port. Try a different one</label>
            <span style={{ display: 'flex', gap: 6 }}>
              <input id="phone-port" inputMode="numeric" value={port} placeholder={String(status.port + 1)}
                onChange={(e) => setPort(e.target.value.trim())} style={{ ...field, width: 70, fontFamily: MONO }} />
              <Btn accent={port === '' || portOk ? accent : undefined} label="Use port"
                onClick={() => { if (port === '') void toggle(true, status.port + 1); else if (portOk) void toggle(true, newPort); else setError('Use a port from 1024 to 65535'); }} />
            </span>
          </Row>
          {status.devices.length > 0 && (
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Phones remember the old port, so pair them again after a change. They keep their layout.
            </div>
          )}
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

      {pairing && status.running && (
        <PairingCard key={pairing.link} pairing={pairing} accent={accent} now={now} lastRequestAt={status.lastRequestAt} port={status.port}
          onNewCode={() => void pair()} onCancel={() => void cancel()} onFirewall={() => void act('phone_open_firewall_settings')} />
      )}
      {!pairing && newPhone && arrived && (
        <PairedCard key={newPhone.id} name={newPhone.name} again={arrived.again} accent={accent}
          copyFrom={arrived.again ? undefined : copyFrom(newPhone)}
          onRename={(name) => void act('phone_rename', { id: newPhone.id, name })} onDone={() => setArrived(null)} />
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
            {d.id !== newPhone?.id && <div style={{ display: 'flex', paddingLeft: 15 }}>{copyFrom(d)}</div>}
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

function Note({ text }: { text: string }) {
  return <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{text}</div>;
}
