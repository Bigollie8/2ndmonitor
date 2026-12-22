import { useEffect, useRef, useState } from 'react';
import type { Profile, Todo } from '../types';
import { isPhone, onPhoneLinkState, phoneLinkState } from '../phone/env';
import { planImport, storedProblem } from '../state/settingsImport';
import {
  backupReasonLabel, listBackups, openSettingsFolder, readBackup, setAsideDamaged, type SettingsBackup,
} from '../state/settingsBackups';
import { upgradeStored, type LoadProblem } from '../state/useTweaks';
import { wireframeDataUri } from '../state/layoutWireframe';
import { SafetyButton, SafetyDialog, safetyErrorStyle, safetyTextStyle } from './SettingsDialogs';

type Raw = Record<string, unknown>;
type Current = Raw & { profiles: Profile[]; todos: Todo[] };
type Migrate = (loaded: Raw) => Raw;

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Check and upgrade a stored or picked settings object, or throw the reason. */
function usable(raw: Raw, current: Current, migrate: Migrate): Raw {
  const plan = planImport(raw, current, migrate);
  if (plan.kind === 'settings') return plan.values;
  throw new Error(plan.kind === 'error' ? plan.message : 'This file is a shared profile or setup, not a settings backup.');
}

function rejects(raw: Raw, migrate: Migrate): boolean {
  try { upgradeStored(raw, { migrate, validate: storedProblem }); return false; } catch { return true; }
}

function summaryOf(backup: SettingsBackup): string {
  const profiles = backup.profiles.map((p) => `${p.name} (${p.landscape} landscape, ${p.portrait} portrait tiles)`).join(', ') || 'no profiles';
  return `${profiles} · ${backup.todos} to-do${backup.todos === 1 ? '' : 's'}`;
}

function ProfilePreview({ profile, accent, busy, onRestore }: {
  profile: Profile; accent: string; busy: boolean; onRestore: () => void;
}) {
  const orientation = profile.landscape.tiles.length ? 'landscape' : 'portrait';
  const src = wireframeDataUri({
    v: 1, landscape: profile.landscape.tiles, portrait: profile.portrait.tiles,
    theme: { accent: profile.color, accent2: profile.color, density: 'compact', glass: false, vizMode: '' },
  }, orientation);
  return (
    <div style={{ width: 200 }}>
      <img src={src} alt={`${profile.name} ${orientation} layout`} style={{ width: '100%', display: 'block', borderRadius: 6, border: '1px solid rgba(255,255,255,0.08)' }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{profile.name}</span>
        <SafetyButton label="Restore this" accent={accent} disabled={busy} onClick={onRestore} />
      </div>
    </div>
  );
}

/** Settings → Advanced → Backups. The restore callbacks reject when the current
 *  settings could not be copied first; nothing has changed in that case. */
export function BackupsDialog({ accent, current, migrate, onRestoreAll, onRestoreProfile, onClose }: {
  accent: string;
  current: Current;
  migrate: Migrate;
  onRestoreAll: (values: Raw) => Promise<void>;
  /** `tileData` is what the backup holds for the tiles of all its profiles. */
  onRestoreProfile: (profile: Profile, tileData: unknown) => Promise<void>;
  onClose: () => void;
}) {
  const [backups, setBackups] = useState<SettingsBackup[] | null>(null);
  const [open, setOpen] = useState<{ id: string; values: Raw } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    listBackups()
      .then((list) => { if (!cancelled) setBackups(list); })
      .catch((err) => { if (!cancelled) { setBackups([]); setError(String(err)); } });
    return () => { cancelled = true; };
  }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    setBusy(false);
  };
  const toggle = (id: string) => run(async () => {
    if (open?.id === id) { setOpen(null); return; }
    setOpen({ id, values: usable(await readBackup(id), current, migrate) });
  });

  return (
    <SafetyDialog title="Backups" width={720} onClose={onClose}>
      <div style={safetyTextStyle}>
        A copy of your profiles, to-dos, scratchpad notes and preferences is kept every day, and before an import, a layout reset, a deleted profile or an app update. Saved sign-ins and tokens are never included, but the settings you typed into installed tiles are.
      </div>
      {error && <div role="alert" style={safetyErrorStyle}>{error}</div>}
      <div style={{ overflowY: 'auto', marginTop: 12, minHeight: 60 }}>
        {backups === null && <div style={safetyTextStyle}>Loading…</div>}
        {backups?.length === 0 && !error && <div style={safetyTextStyle}>No backups yet. The first one is made the next time your settings are saved.</div>}
        {backups?.map((b) => (
          <div key={b.id} style={{ borderTop: '1px solid var(--hairline, rgba(255,255,255,0.06))', padding: '10px 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {when(b.createdAt)}
                  <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}> · {backupReasonLabel(b.reason)} · v{b.version}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>{summaryOf(b)}</div>
              </div>
              <SafetyButton label={open?.id === b.id ? 'Hide' : 'Look inside'} disabled={busy} onClick={() => { void toggle(b.id); }} />
              <SafetyButton label="Restore everything" accent={accent} disabled={busy} onClick={() => {
                void run(async () => onRestoreAll(usable(await readBackup(b.id), current, migrate)));
              }} />
            </div>
            {open?.id === b.id && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 10 }}>
                {((open.values.profiles as Profile[] | undefined) ?? []).map((p) => (
                  <ProfilePreview key={p.id} profile={p} accent={accent} busy={busy} onRestore={() => { void run(() => onRestoreProfile(p, open.values.tileData)); }} />
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <SafetyButton label="Open folder" onClick={() => { void run(openSettingsFolder); }} />
        <SafetyButton label="Close" onClick={onClose} autoFocus />
      </div>
    </SafetyDialog>
  );
}

/** Shown instead of a dashboard that would look like a wiped install when the
 *  saved settings could not be loaded. Nothing is saved until one of the
 *  actions succeeds, and a damaged file is renamed, never deleted. */
export function SettingsRecovery({ problem, accent, current, migrate, onRetry, onRestore }: {
  problem: LoadProblem;
  accent: string;
  /** The defaults: what an import is checked against. */
  current: Current;
  migrate: Migrate;
  onRetry: () => void;
  onRestore: (values: Raw | null) => void;
}) {
  const damaged = problem.kind === 'corrupt';
  const [backups, setBackups] = useState<SettingsBackup[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!damaged) return;
    let cancelled = false;
    listBackups()
      .then((list) => { if (!cancelled) setBackups(list); })
      .catch((err) => console.warn('settings backups unavailable:', err));
    return () => { cancelled = true; };
  }, [damaged]);

  // Every failed attempt reports a new problem object, which ends a Retry.
  useEffect(() => { setBusy(false); }, [problem]);

  // A phone gets here by losing its PC, so the link coming back is the cue to
  // try again. It may already be back by the time the last attempt gave up.
  const retryRef = useRef(onRetry);
  retryRef.current = onRetry;
  useEffect(() => {
    if (!isPhone || damaged) return;
    if (phoneLinkState() === 'ready') retryRef.current();
    return onPhoneLinkState((state) => { if (state === 'ready') retryRef.current(); });
  }, [damaged]);

  // `find` returns undefined to mean "never mind" (a cancelled file picker).
  const recover = async (find: () => Promise<Raw | null | undefined>) => {
    setBusy(true);
    setError(null);
    try {
      const values = await find();
      if (values !== undefined) {
        await setAsideDamaged(problem.rejected && ((raw) => rejects(raw, migrate)));
        onRestore(values);
        return;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  };
  const latest = backups[0];

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 3000, background: '#090a0d', color: '#fff',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, boxSizing: 'border-box',
    }}>
      <div style={{ width: 640, maxWidth: '100%', maxHeight: '100%', overflowY: 'auto' }}>
        <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>
          {damaged ? 'Your settings file is damaged' : isPhone ? 'Your layout could not be loaded' : 'Your settings could not be read'}
        </div>
        <div style={safetyTextStyle}>
          {damaged
            ? (isPhone
              ? 'The layout saved for this phone cannot be read. Starting fresh replaces it with a new one.'
              : 'It cannot be read, so your profiles and preferences did not load. Nothing has been overwritten. Whatever you choose here, the damaged file is kept next to the new one.')
            : isPhone
              ? 'This phone could not load its layout from the PC. It tries again by itself when the connection returns. Nothing has been overwritten.'
              : 'The file is there but could not be opened. Another program, such as a backup tool or antivirus, may be using it. Nothing has been overwritten.'}
        </div>
        {(problem.path || problem.reason) && (
          <div style={{ ...safetyErrorStyle, color: 'var(--text-muted)', fontSize: 11, fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
            {[problem.path, problem.reason].filter(Boolean).join(' · ')}
          </div>
        )}
        {damaged && latest && (
          <div style={{ ...safetyTextStyle, marginTop: 14 }}>
            Last good copy: <strong style={{ color: '#fff' }}>{when(latest.createdAt)}</strong>. {summaryOf(latest)}
          </div>
        )}
        {error && <div role="alert" style={safetyErrorStyle}>{error}</div>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 18 }}>
          {damaged && latest && (
            <SafetyButton label="Restore last good copy" accent={accent} disabled={busy} onClick={() => {
              // Newest first; fall back to an older copy if one turns out unusable.
              void recover(async () => {
                let failure: unknown;
                for (const b of backups) {
                  try { return usable(await readBackup(b.id), current, migrate); } catch (err) { failure ??= err; }
                }
                throw failure;
              });
            }} />
          )}
          {damaged && !isPhone && (
            <SafetyButton label="Import a settings file…" disabled={busy} onClick={() => {
              void recover(async () => {
                const { invoke } = await import('@tauri-apps/api/core');
                const text = await invoke<string | null>('tweaks_import');
                return text ? usable(JSON.parse(text) as Raw, current, migrate) : undefined;
              });
            }} />
          )}
          {damaged && <SafetyButton label="Start fresh" disabled={busy} onClick={() => { void recover(async () => null); }} />}
          <SafetyButton label="Retry" accent={damaged ? undefined : accent} disabled={busy} onClick={() => { setBusy(true); setError(null); onRetry(); }} />
          {!isPhone && <SafetyButton label="Open folder" onClick={() => { openSettingsFolder().catch((err) => setError(String(err))); }} />}
        </div>
      </div>
    </div>
  );
}
