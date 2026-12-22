import { describeNoPermissions, describePermission, permissionBadges } from '../state/permissionBadges';
import type { CatalogItem } from '../state/catalog';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** Every declared permission in plain English, from the same
 *  `describePermission` the install dialog and the card badges use.
 *
 *  An empty list gets its own line rather than an empty section, and what that
 *  line may claim depends on where the list came from: only a bundle in the
 *  signed index is held to it. */
export function PermissionList({ item, accent }: {
  item: CatalogItem;
  accent: string;
}) {
  const { permissions } = item;
  if (permissions.length === 0) {
    return (
      <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.5)' }}>
        {describeNoPermissions(item.trust, item.id)}
      </div>
    );
  }
  const tones = new Map(permissionBadges(permissions).map((b) => [b.text, b.tone]));
  const warn = tones.get('key') === 'warn' || tones.get('command') === 'warn' || tones.get('unknown') === 'warn';
  return (
    <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 5 }}>
      {permissions.map((p) => (
        <li key={p} style={{
          display: 'flex', gap: 8, alignItems: 'baseline',
          fontSize: 11.5, color: 'rgba(255,255,255,0.7)',
        }}>
          <span style={{ color: warn ? '#fbbf24' : accent, fontFamily: MONO, fontSize: 10 }}>▸</span>
          <span>{describePermission(p)}</span>
        </li>
      ))}
    </ul>
  );
}
