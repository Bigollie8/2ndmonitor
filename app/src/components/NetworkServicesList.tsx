import { NETWORK_SERVICES } from '../state/networkServices';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** Settings → Privacy: what the app contacts, from the same list as PRIVACY.md. */
export function NetworkServicesList() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
        No analytics, no ads, no crash reporting. Any service you contact sees your IP address;
        “Sends” is what goes out besides that.
      </div>
      {NETWORK_SERVICES.map((s) => (
        <div key={s.id} style={{
          padding: '9px 11px', borderRadius: 7,
          background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)',
        }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: '#fff' }}>{s.name}</div>
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', marginTop: 1 }}>{s.purpose}</div>
          <div style={{
            display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 10, rowGap: 2,
            marginTop: 6, fontSize: 11, lineHeight: 1.45, color: 'rgba(255,255,255,0.75)',
          }}>
            {([['Sends', s.sends], ['When', s.when], ['To stop', s.stop]] as const).map(([k, text]) => (
              <div key={k} style={{ display: 'contents' }}>
                <span style={{ color: 'rgba(255,255,255,0.4)' }}>{k}</span><span>{text}</span>
              </div>
            ))}
          </div>
          {s.hosts.length > 0 && (
            <div style={{ fontSize: 10, fontFamily: MONO, color: 'rgba(255,255,255,0.35)', marginTop: 5, overflowWrap: 'anywhere' }}>
              {s.hosts.join(' · ')}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
