import type { CatalogItem } from '../state/catalog';
import { detailActionsFor } from '../state/primaryAction';

/** The detail view's actions. Which ones, and in what order, is
 *  `detailActionsFor`'s decision; this only draws them. */
export function InstallButton({
  item, accent, appVersion, busy, settling, disabled, useLabel,
  onInstall, onUse, onSetup, onOpenLibrary,
}: {
  item: CatalogItem;
  accent: string;
  appVersion: string;
  busy: boolean;
  settling: boolean;
  disabled: boolean;
  /** Null when there is nothing to use yet. See state/useItem.ts. */
  useLabel: string | null;
  /** Installs, or updates when an update is available. */
  onInstall: () => void;
  onUse: () => void;
  onSetup: () => void;
  onOpenLibrary: () => void;
}) {
  const base = {
    padding: '7px 16px', fontSize: 12, fontWeight: 600, borderRadius: 7,
    cursor: 'pointer', border: `1px solid ${accent}44`,
    background: `${accent}22`, color: accent, whiteSpace: 'nowrap',
  } as const;
  const muted = {
    ...base,
    background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.6)',
    border: '1px solid rgba(255,255,255,0.12)',
  } as const;
  const run = {
    install: onInstall, update: onInstall, use: onUse, setup: onSetup, library: onOpenLibrary,
  };

  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {detailActionsFor(item, { appVersion, busy, settling, useLabel }).map((a, i) => {
        if (a.kind === 'working') {
          return (
            <button key={a.kind} disabled aria-live="polite" style={{
              ...base, cursor: 'wait', position: 'relative', overflow: 'hidden',
            }}>
              {/* There is no byte count to report, so the fill only says "still
                  going": it slows as it goes and never reaches the end. */}
              <style>{`
                @keyframes market-fill { from { transform: scaleX(0) } to { transform: scaleX(0.92) } }
                @media (prefers-reduced-motion: reduce) { .market-fill { animation: none !important; transform: scaleX(0.5); } }
              `}</style>
              <span className="market-fill" style={{
                position: 'absolute', inset: 0, background: `${accent}2e`, transformOrigin: 'left',
                animation: 'market-fill 8s cubic-bezier(0.1, 0.7, 0.2, 1) forwards',
              }} />
              <span style={{ position: 'relative' }}>{a.label}…</span>
            </button>
          );
        }
        if (a.kind === 'blocked') {
          return (
            <button
              key={a.kind}
              disabled
              title={`Requires app ${item.minAppVersion}`}
              style={{ ...muted, cursor: 'not-allowed', opacity: 0.6 }}
            >{a.label}</button>
          );
        }
        // Anything that writes to disk waits for the install already running.
        const off = disabled && (a.kind === 'install' || a.kind === 'update');
        return (
          <button
            key={a.kind}
            onClick={run[a.kind]}
            disabled={off}
            style={{
              ...(i === 0 ? base : muted),
              cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.55 : 1,
            }}
          >{a.label}</button>
        );
      })}
    </div>
  );
}
