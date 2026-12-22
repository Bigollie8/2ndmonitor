import { useEffect, useState } from 'react';
import { highlightsToShow } from '../state/updater';
import { WHATS_NEW, type Highlight } from '../state/whatsNew';

// Per-device, like UpdateToast's snooze: not a setting, so it stays out of
// settings export/import.
const LAST_SEEN_KEY = 'hub:lastSeenVersion:v1';

/** Shown once, on the first start after an update. */
export function WhatsNewCard({ accent, existingUser, onOpen }: {
  accent: string;
  /** Setup was already finished when this start loaded its settings. */
  existingUser: boolean;
  onOpen: (target: NonNullable<Highlight['open']>) => void;
}) {
  const [entry, setEntry] = useState<(typeof WHATS_NEW)[number] | null>(null);
  useEffect(() => {
    let lastSeen: string | null = null;
    try {
      lastSeen = localStorage.getItem(LAST_SEEN_KEY);
      localStorage.setItem(LAST_SEEN_KEY, __APP_VERSION__);
    } catch { return; /* storage blocked — it would reappear on every start */ }
    const found = highlightsToShow({ currentVersion: __APP_VERSION__, lastSeen, existingUser, notes: WHATS_NEW });
    // Only ever set, never clear: StrictMode runs this twice, and the second
    // run already sees the version as seen.
    if (found) setEntry(found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!entry) return null;
  return (
    <div role="region" aria-label="What's new" style={{
      position: 'fixed', left: 16, bottom: 44, zIndex: 60, width: 320, maxWidth: 'calc(100vw - 32px)',
      background: 'var(--surface-overlay, rgba(20,22,28,0.97))',
      border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, padding: '12px 14px',
      boxShadow: '0 12px 40px rgba(0,0,0,0.5)', display: 'flex', flexDirection: 'column', gap: 12,
      animation: 'toast-in var(--dur-base) var(--ease-out)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 700 }}>What's new in {__APP_VERSION__}</span>
        <button onClick={() => setEntry(null)} aria-label="Dismiss" style={{
          width: 24, height: 24, border: 'none', background: 'transparent', color: 'var(--text-muted)', fontSize: 14, cursor: 'pointer',
        }}>×</button>
      </div>
      {entry.highlights.map((h) => (
        <div key={h.title} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>{h.title}</div>
            <div style={{ fontSize: 11, lineHeight: 1.45, color: 'rgba(255,255,255,0.55)' }}>{h.text}</div>
          </div>
          {h.open && (
            <button onClick={() => { setEntry(null); onOpen(h.open!); }} style={{
              padding: '4px 10px', fontSize: 10.5, fontWeight: 600, borderRadius: 6, flexShrink: 0,
              background: `${accent}22`, color: accent, border: `1px solid ${accent}55`, cursor: 'pointer',
            }}>Try it</button>
          )}
        </div>
      ))}
    </div>
  );
}
