import { useEffect, useMemo, useState } from 'react';
import type { CatalogItem } from '../state/catalog';
import { parsePermission } from '../sandbox/manifest';
import { getSecret, bundleSecretKey } from '../state/secrets';
import { TileCredentialPanel } from '../components/TileCredentialPanel';
import { Dialog } from '../market/Dialog';

/** The credential form for one installed bundle, for the Library and the Store.
 *
 *  Config is per PLACED INSTANCE (see state/catalog.ts), so this catalog-level
 *  use passes an empty config list: secrets are namespaced per bundle and are
 *  exactly what `needsSetup` measures. */
export function SetupDialog({ item, accent, onClose, onSaved }: {
  item: CatalogItem;
  accent: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const keys = useMemo(() => item.permissions
    .map((p) => parsePermission(p))
    .flatMap((r) => (r.ok && r.perm.kind === 'secret' ? [r.perm.key] : [])), [item.permissions]);
  // Null until the store has answered: showing the form first would flash
  // "required" on a credential that is already saved.
  const [stored, setStored] = useState<string[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all(keys.map(async (k) => ((await getSecret(bundleSecretKey(item.id, k))) != null ? k : null)))
      .then((found) => { if (!cancelled) setStored(found.filter((k): k is string => k != null)); })
      .catch(() => { if (!cancelled) setStored([]); });
    return () => { cancelled = true; };
  }, [item.id, keys]);

  return (
    <Dialog title={`Set up ${item.name}`} width="min(420px, 92vw)" onCancel={onClose}>
      {stored && (
        <TileCredentialPanel
          bundleId={item.id}
          accent={accent}
          secrets={keys.map((key) => ({ key, label: key, kind: 'password' as const }))}
          config={[]}
          storedSecretKeys={stored}
          initialConfig={{}}
          onSaveConfig={() => {}}
          onSecretsSaved={onSaved}
        />
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
        <button
          data-dialog-initial
          onClick={onClose}
          style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
            background: 'transparent', color: 'rgba(255,255,255,0.65)',
            border: '1px solid rgba(255,255,255,0.12)', cursor: 'pointer',
          }}
        >Cancel</button>
      </div>
    </Dialog>
  );
}
