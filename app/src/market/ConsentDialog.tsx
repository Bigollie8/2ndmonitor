import { describePermission } from '../state/permissionBadges';
import type { UpdateEntry } from '../state/permissionDelta';
import { Dialog } from './Dialog';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** One bundle's worth of permissions to agree to. */
export interface ConsentGroup {
  key: string;
  /** Shown above the list when more than one bundle is asking. */
  name: string;
  permissions: string[];
  warning?: string | null;
}

/** The permission question, asked the same way everywhere: a first install in
 *  the store, a single update, and the leftovers of "Update all". */
export function ConsentDialog({ title, summary, heading, groups, confirmLabel, accent, onCancel, onConfirm }: {
  title: string;
  summary?: string | null;
  heading: string;
  groups: ConsentGroup[];
  confirmLabel: string;
  accent: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog title={title} width={380} onCancel={onCancel}>
      {summary && (
        <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.6)', marginTop: 6 }}>{summary}</div>
      )}
      <div style={{
        fontSize: 9, fontFamily: MONO, fontWeight: 700, letterSpacing: '0.12em',
        color: 'rgba(255,255,255,0.28)', textTransform: 'uppercase', margin: '14px 0 7px',
      }}>{heading}</div>
      {groups.map((g) => (
        <div key={g.key} style={{ marginBottom: 10 }}>
          {groups.length > 1 && (
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'rgba(255,255,255,0.85)', marginBottom: 4 }}>
              {g.name}
            </div>
          )}
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 5 }}>
            {g.permissions.map((p) => (
              <li key={p} style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.7)' }}>· {describePermission(p)}</li>
            ))}
          </ul>
          {g.warning && (
            <div style={{ fontSize: 11, color: '#fbbf24', marginTop: 6, lineHeight: 1.4 }}>{g.warning}</div>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 }}>
        <button
          data-dialog-initial
          onClick={onCancel}
          style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
            background: 'transparent', color: 'rgba(255,255,255,0.65)',
            border: '1px solid rgba(255,255,255,0.12)', cursor: 'pointer',
          }}
        >Cancel</button>
        <button
          onClick={onConfirm}
          style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
            background: `${accent}22`, color: accent,
            border: `1px solid ${accent}44`, cursor: 'pointer',
          }}
        >{confirmLabel}</button>
      </div>
    </Dialog>
  );
}

/** The same dialog for one or more updates that gained permissions. Lists only
 *  what is new: repeating what was already agreed to would bury it. */
export function UpdateConsentDialog({ entries, accent, onCancel, onConfirm }: {
  entries: UpdateEntry[];
  accent: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const only = entries.length === 1 ? entries[0] : null;
  return (
    <ConsentDialog
      title={only ? `Update ${only.item.name}?` : `${entries.length} updates need your OK`}
      summary={only
        ? `Version ${only.bundle.version}. Until you agree, the version you have keeps running.`
        : 'They ask for something the versions you have do not. Until you agree, those keep running.'}
      heading={only ? 'This update also wants to' : 'New in these updates'}
      groups={entries.map((e) => ({
        key: e.item.key, name: e.item.name, permissions: e.delta.added, warning: e.delta.warning,
      }))}
      confirmLabel={only ? 'Update' : `Update ${entries.length}`}
      accent={accent}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
