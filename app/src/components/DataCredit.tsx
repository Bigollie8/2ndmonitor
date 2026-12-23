import type { CSSProperties, ReactNode } from 'react';
import { DATA_SOURCES, type TileCredit } from '../state/dataSources';
import { openLink } from '../phone/openLink';
import { isTauri } from '../state/tauri';

/** A link that opens in the system browser, on the PC as on a phone. */
export function CreditLink({ url, style, children }: { url: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <a
      href={url} target="_blank" rel="noreferrer" data-no-drag style={style}
      onClick={(e) => {
        e.stopPropagation();
        if (!isTauri) return;
        e.preventDefault();
        openLink(url);
      }}
    >{children}</a>
  );
}

/** The line at the foot of a tile saying whose data it shows. */
export function TileCreditLine({ credit }: { credit: TileCredit }) {
  return (
    <div style={{ flexShrink: 0, padding: '1px 8px 3px', textAlign: 'right', fontSize: 11, lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      <CreditLink url={credit.url} style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>{credit.text}</CreditLink>
    </div>
  );
}

/** Settings → System → Data sources. */
export function DataSourcesList() {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11, lineHeight: 1.45 }}>
      {DATA_SOURCES.map((s) => (
        <li key={s.name} style={{ display: 'flex', flexWrap: 'wrap', columnGap: 8 }}>
          <span style={{ color: 'var(--text-muted)' }}>{s.provides}</span>
          <CreditLink url={s.url} style={{ color: 'rgba(255,255,255,0.85)' }}>{s.name}</CreditLink>
          {s.licence && <span style={{ color: 'var(--text-muted)' }}>{s.licence}</span>}
        </li>
      ))}
    </ul>
  );
}
