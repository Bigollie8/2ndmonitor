import { useCallback, useEffect, useRef, useState } from 'react';
import { releaseNoteLines, shouldPrompt, SNOOZE_MS } from '../state/updater';
import { checkForUpdate } from '../state/updaterClient';
import { useUpdateInstall } from '../state/useUpdateInstall';

// ─────────────────────────────────────────────────────────────────────────────
// Auto-update toast: checks the release endpoint on mount and every 6h, and
// offers to download it, then to restart into it. The prompt DECISION lives in
// state/updater.ts (pure, tested); this component owns the effects.
//
// Snooze is deliberately localStorage, not the tweaks store: it is per-device
// UI throttling, not a user setting — it must not ride along in settings
// export/import, and it should survive without a store hydration cycle.
//
// The plugin modules are imported dynamically inside the effect (same pattern
// as every other tauri import in this codebase) so the component renders
// harmlessly in a plain browser during development.
// ─────────────────────────────────────────────────────────────────────────────

const SNOOZE_KEY = 'hub:updater:snooze:v1';
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const MONO = '"JetBrains Mono", ui-monospace, monospace';

function readSnooze(): { version: string; until: number } | null {
  try {
    const raw = localStorage.getItem(SNOOZE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (typeof p?.version === 'string' && typeof p?.until === 'number') return p;
  } catch { /* corrupt entry — treat as absent */ }
  return null;
}

export function UpdateToast({ accent }: { accent: string }) {
  const [offered, setOffered] = useState<{ version: string; notes: string | null } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const { phase, percent, error, offer, download, install } = useUpdateInstall();
  // Once per version per session — a ref, not state: it must survive re-renders
  // without triggering them, and reset only on a fresh app session.
  const promptedRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const runCheck = async () => {
      // checkForUpdate never throws and never downloads; 'error' (endpoint
      // unreachable, no releases yet, dev without tauri) is silently fine —
      // the next interval tick tries again.
      const result = await checkForUpdate();
      if (cancelled || result.kind !== 'update') return;
      const snooze = readSnooze();
      const ok = shouldPrompt({
        // `current` isn't in the result's update arm; comparing offered to
        // running is already done inside checkForUpdate, so pass a sentinel
        // that can never equal a real version string.
        currentVersion: '',
        offeredVersion: result.version,
        promptedThisSession: promptedRef.current,
        snoozedVersion: snooze?.version ?? null,
        snoozedUntil: snooze?.until ?? null,
      }, Date.now());
      if (!ok) return;
      promptedRef.current = result.version;
      offer(result);
      setOffered({ version: result.version, notes: result.notes });
    };
    void runCheck();
    const id = setInterval(() => { void runCheck(); }, CHECK_EVERY_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [offer]);

  const later = useCallback(() => {
    if (offered) {
      try {
        localStorage.setItem(SNOOZE_KEY, JSON.stringify({ version: offered.version, until: Date.now() + SNOOZE_MS }));
      } catch { /* storage full/blocked — session throttle still applies */ }
    }
    setOffered(null);
  }, [offered]);

  if (!offered) return null;
  const notes = releaseNoteLines(offered.notes);
  const busy = phase === 'downloading' || phase === 'installing';
  return (
    <div style={{
      position: 'fixed', right: 16, bottom: 44, zIndex: 60, width: 320, maxWidth: 'calc(100vw - 32px)',
      background: 'var(--surface-chrome, rgba(10,11,15,0.92))', backdropFilter: 'blur(12px)',
      border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10,
      padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8,
      animation: 'toast-in var(--dur-base) var(--ease-out)',
    }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'rgba(255,255,255,0.9)' }}>
        {phase === 'ready' ? 'Update downloaded' : 'Update available'}
      </div>
      <div style={{ fontSize: 10.5, fontFamily: MONO, color: 'var(--text-muted)' }}>
        {phase === 'downloading' ? `Downloading v${offered.version}${percent === null ? '…' : ` · ${percent}%`}`
          : phase === 'installing' ? `Installing v${offered.version}…`
            : phase === 'ready' ? `Restart to finish installing v${offered.version}.`
              : `v${offered.version} is ready to download.`}
      </div>
      {phase === 'downloading' && (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}
          style={{ height: 4, borderRadius: 2, overflow: 'hidden', background: 'rgba(255,255,255,0.1)' }}>
          <div style={{ height: '100%', width: `${percent ?? 0}%`, background: accent, transition: 'width var(--dur-base) linear' }} />
        </div>
      )}
      {notes.length > 0 && (
        <ul style={{
          margin: 0, paddingLeft: 16, listStyle: 'disc', fontSize: 11, lineHeight: 1.5, color: 'rgba(255,255,255,0.7)',
          maxHeight: showAll ? '40vh' : undefined, overflowY: showAll ? 'auto' : 'hidden',
        }}>
          {(showAll ? notes : notes.slice(0, 3)).map((line, i) => (
            // Two lines each until expanded — a changelog entry can be a paragraph.
            <li key={i} style={{ marginBottom: 5 }}>
              <span style={showAll ? undefined : {
                display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden',
              }}>{line}</span>
            </li>
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <button onClick={() => setShowAll((v) => !v)} style={{
          alignSelf: 'flex-start', padding: 0, fontSize: 11, background: 'transparent', border: 'none', color: accent, cursor: 'pointer',
        }}>{showAll ? 'Show less' : 'See what is new'}</button>
      )}
      {error && (
        <div style={{ fontSize: 10, color: '#fb7185' }}>
          Update failed: {error}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button
          onClick={later}
          disabled={busy}
          style={{
            padding: '4px 10px', fontSize: 10.5, fontWeight: 600, borderRadius: 6,
            background: 'transparent', color: 'rgba(255,255,255,0.55)',
            border: '1px solid rgba(255,255,255,0.14)', cursor: busy ? 'not-allowed' : 'pointer',
          }}
        >Later</button>
        <button
          onClick={() => { void (phase === 'ready' ? install() : download()); }}
          disabled={busy}
          style={{
            padding: '4px 10px', fontSize: 10.5, fontWeight: 600, borderRadius: 6,
            background: `${accent}22`, color: accent,
            border: `1px solid ${accent}55`, cursor: busy ? 'not-allowed' : 'pointer',
          }}
        >{phase === 'ready' ? 'Restart now' : phase === 'downloading' ? 'Downloading…' : phase === 'installing' ? 'Installing…' : 'Download'}</button>
      </div>
    </div>
  );
}
