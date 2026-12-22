import type { CatalogItem } from '../state/catalog';
import type { PublishedLayout } from '../state/layoutPublish';
import { uniqueLayoutName, type LayoutResolution } from '../state/layoutInstall';
import { planMultiInstall } from '../state/installPlan';
import { ProfileDashboard } from '../community/ProfileDashboard';
import { Dialog } from './Dialog';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

const Head = ({ children }: { children: React.ReactNode }) => (
  <div style={{
    fontSize: 9, fontFamily: MONO, fontWeight: 700, letterSpacing: '0.12em',
    color: 'rgba(255,255,255,0.28)', textTransform: 'uppercase', margin: '14px 0 6px',
  }}>{children}</div>
);

/** Consent for installing a layout and whatever tiles it needs.
 *
 *  The capability list comes from `planMultiInstall` — the same function the
 *  collection "Install all" uses — so a layout cannot become a way to acquire
 *  permissions with less scrutiny than installing the same bundles directly.
 *
 *  It says plainly that a new layout is added rather than an existing one
 *  replaced, because "Install" on something called a layout is exactly where
 *  a person would fear losing their dashboard. */
export function InstallLayoutDialog({
  layoutName, layout, resolution, appVersion, accent, busy, progress, existingNames, onCancel, onConfirm,
}: {
  layoutName: string;
  layout: PublishedLayout;
  resolution: LayoutResolution;
  appVersion: string;
  accent: string;
  busy: boolean;
  progress: string;
  /** Only used to show what the new layout will be called. */
  existingNames: string[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const plan = planMultiInstall(resolution.installable as CatalogItem[], appVersion);
  const tileCount = [layout.landscape, layout.portrait]
    .flat().filter((t) => !resolution.unsupported.includes(t.type)).length;

  return (
    <Dialog
      title={`Add “${layoutName}”?`}
      width="min(500px, 94vw)"
      busy={busy}
      onCancel={onCancel}
    >
      <div style={{ marginTop: 12 }}>
        <ProfileDashboard layout={layout} accent={accent} height={200} />
      </div>

      {/* The single most reassuring sentence in the dialog. */}
      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)', marginTop: 10, lineHeight: 1.5 }}>
        This adds a <strong>new profile</strong> with {tileCount} tile{tileCount === 1 ? '' : 's'}.
        Your existing profiles are not touched. Tiles arrive unconfigured — you set your own
        location, accounts and preferences.
      </div>

      {plan.toInstall.length > 0 && (
        <>
          <Head>Also installs</Head>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {plan.toInstall.map((e) => (
              <li key={e.item.key} style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.75)' }}>
                · {e.item.name}
              </li>
            ))}
          </ul>
        </>
      )}

      {plan.grants.length > 0 && (
        <>
          <Head>Those will be able to</Head>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 5 }}>
            {plan.grants.map((g) => (
              <li key={g.permission} style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.75)' }}>
                · {g.description}
                <span style={{ color: 'rgba(255,255,255,0.4)', fontFamily: MONO, fontSize: 10 }}>
                  {' '}— for {g.wantedBy.join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {resolution.alreadyInstalled.length > 0 && (
        <>
          <Head>Already installed</Head>
          <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.5)' }}>
            {resolution.alreadyInstalled.map((i) => i.name).join(', ')}
          </div>
        </>
      )}

      {(plan.blocked.length > 0 || resolution.unsupported.length > 0) && (
        <>
          <Head>Cannot be added</Head>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', fontSize: 11.5, color: 'rgba(255,255,255,0.5)' }}>
            {plan.blocked.map((b) => <li key={b.item.key}>· {b.item.name} — {b.reason}</li>)}
            {resolution.unsupported.map((t) => <li key={t}>· {t} — not in this version of the app</li>)}
          </ul>
        </>
      )}

      {/* Said before the button, not discovered after: these tiles land as
          placeholders so the arrangement survives, and the user can see
          exactly which ones. */}
      {resolution.unavailable.length > 0 && (
        <>
          <Head>Not in the marketplace</Head>
          <div style={{ fontSize: 11.5, color: '#fbbf24' }}>
            {resolution.unavailable.join(', ')}
          </div>
          <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.4)', marginTop: 3 }}>
            These keep their place in the layout and show as missing, so the arrangement stays
            intact and you can fill the gaps later.
          </div>
        </>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 18 }}>
        {busy && progress && (
          <span style={{ fontSize: 10.5, fontFamily: MONO, color: 'rgba(255,255,255,0.5)' }}>{progress}</span>
        )}
        <div style={{ flex: 1 }} />
        <button
          data-dialog-initial
          onClick={onCancel}
          disabled={busy}
          style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
            background: 'transparent', color: 'rgba(255,255,255,0.65)',
            border: '1px solid rgba(255,255,255,0.12)',
            cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.5 : 1,
          }}
        >Cancel</button>
        <button
          onClick={onConfirm}
          disabled={busy}
          style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
            background: `${accent}22`, color: accent, border: `1px solid ${accent}44`,
            cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.5 : 1,
          }}
        >{busy ? 'Installing…' : plan.toInstall.length ? `Add profile and ${plan.toInstall.length} tile${plan.toInstall.length === 1 ? '' : 's'}` : 'Add profile'}</button>
      </div>

      <div style={{ fontSize: 10, fontFamily: MONO, color: 'rgba(255,255,255,0.3)', marginTop: 8 }}>
        saves as “{uniqueLayoutName(layoutName, existingNames)}”
      </div>
    </Dialog>
  );
}
