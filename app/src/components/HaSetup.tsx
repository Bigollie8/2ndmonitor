import React, { useEffect, useMemo, useState } from 'react';
import {
  type HaEntitySummary,
  HaError,
  domainOf,
  listEntities,
  normalizeHaUrl,
  testConnection,
} from '../state/homeAssistant';
import { connectHa } from '../state/haConnection';
import { TileError, TileSkeleton } from './tileStates';

// Setup shared by the two Home Assistant tiles (Smart home and Energy).

const MONO = '"JetBrains Mono", ui-monospace, monospace';
/** Rows drawn at once; a big install has thousands and the search narrows it. */
const MAX_ROWS = 150;

export function HaConnectPanel({ accent, initialUrl }: { accent: string; initialUrl: string }) {
  const [u, setU] = useState(initialUrl || 'http://homeassistant.local:8123');
  const [tok, setTok] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; canSave: boolean } | null>(null);
  const ready = !!u.trim() && !!tok.trim() && !busy;

  const save = async (test: boolean) => {
    const url = normalizeHaUrl(u);
    const token = tok.trim();
    if (!url || !token) return;
    setBusy(true);
    setProblem(null);
    try {
      if (test) await testConnection(url, token);
      await connectHa(url, token); // unmounts this panel
    } catch (err) {
      setProblem({
        text: err instanceof Error ? err.message : 'Could not save the connection.',
        // Setting up while Home Assistant happens to be off is fine; a wrong
        // token or address is not worth keeping.
        canSave: err instanceof HaError && err.kind === 'unreachable',
      });
      setBusy(false);
    }
  };

  return (
    <div style={{
      flex: 1, minHeight: 0, padding: 10, overflowY: 'auto',
      display: 'flex', flexDirection: 'column', gap: 8, justifyContent: 'safe center',
    }}>
      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.7)', lineHeight: 1.5 }}>
        Connect to Home Assistant with a long-lived access token. Create one in HA at{' '}
        <span style={{ color: accent, fontFamily: 'monospace' }}>Profile → Security</span>.
      </div>
      <input
        value={u}
        onChange={(e) => setU(e.target.value)}
        placeholder="http://homeassistant.local:8123"
        aria-label="Home Assistant address"
        style={haInputStyle}
      />
      <input
        type="password"
        value={tok}
        onChange={(e) => setTok(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && ready) void save(true); }}
        placeholder="Long-lived access token"
        aria-label="Long-lived access token"
        style={haInputStyle}
      />
      {problem && (
        <div role="alert" style={{ fontSize: 10.5, color: '#fca5a5', lineHeight: 1.5 }}>
          {problem.text}
          {problem.canSave && (
            <>
              {' '}
              <button onClick={() => void save(false)} style={{
                background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                color: accent, fontSize: 10.5, textDecoration: 'underline',
              }}>Save anyway</button>
            </>
          )}
        </div>
      )}
      <button
        onClick={() => void save(true)}
        disabled={!ready}
        style={{
          padding: '7px 12px', fontSize: 11, fontWeight: 700,
          background: ready ? accent : 'rgba(255,255,255,0.06)',
          color: ready ? '#000' : 'rgba(255,255,255,0.4)',
          border: 'none', borderRadius: 5, flexShrink: 0,
          cursor: ready ? 'pointer' : 'not-allowed',
        }}
      >{busy ? 'Checking…' : 'Connect'}</button>
    </div>
  );
}

/** Searchable list of everything Home Assistant has, grouped by domain.
 *  `prefer` narrows it until something is searched for. An id that isn't in the
 *  list can still be typed in full and added. */
export function HaEntityPicker({ url, token, accent, selected, onPick, prefer }: {
  url: string;
  token: string;
  accent: string;
  selected: string[];
  onPick: (entityId: string) => void;
  prefer?: (e: HaEntitySummary) => boolean;
}) {
  const [all, setAll] = useState<HaEntitySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError(null);
    listEntities(url, token)
      .then((list) => { if (!cancelled) setAll(list); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    return () => { cancelled = true; };
  }, [url, token, attempt]);

  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const known = all ?? [];
    // Chosen ids Home Assistant doesn't list (a typo, a removed device) are
    // shown too, or there would be no way to take them out.
    const missing = selected
      .filter((id) => !known.some((e) => e.entity_id === id))
      .map((id): HaEntitySummary => ({ entity_id: id, name: id, unit: null, device_class: null }));
    const narrowed = !q && prefer ? known.filter((e) => prefer(e) || selected.includes(e.entity_id)) : known;
    const matches = [...missing, ...(narrowed.length > 0 ? narrowed : known)]
      .filter((e) => !q || e.entity_id.includes(q) || e.name.toLowerCase().includes(q));
    const byDomain = new Map<string, HaEntitySummary[]>();
    for (const e of matches.slice(0, MAX_ROWS)) {
      const domain = domainOf(e.entity_id);
      byDomain.set(domain, [...(byDomain.get(domain) ?? []), e]);
    }
    return { byDomain: [...byDomain], hidden: Math.max(0, matches.length - MAX_ROWS) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, q, selected.join(','), prefer]);

  const typedId = /^[a-z0-9_]+\.[a-z0-9_]+$/.test(q)
    && !selected.includes(q) && !all?.some((e) => e.entity_id === q) ? q : null;

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search your entities"
        aria-label="Search your entities"
        style={{ ...haInputStyle, flexShrink: 0 }}
      />
      <div style={{ flex: 1, minHeight: 60, position: 'relative', overflowY: 'auto' }}>
        {typedId && (all || error) && (
          <PickRow id={typedId} name={`Add ${typedId}`} on={false} accent={accent} onClick={() => { onPick(typedId); setQuery(''); }} />
        )}
        {!all && !error && <TileSkeleton rows={4} />}
        {!all && error && !typedId && <TileError line={error} onRetry={() => setAttempt((n) => n + 1)} />}
        {all && groups.byDomain.map(([domain, list]) => (
          <div key={domain}>
            <div style={{
              fontSize: 9, color: 'rgba(255,255,255,0.4)', padding: '6px 6px 2px',
              textTransform: 'uppercase', letterSpacing: '.06em', fontFamily: MONO,
            }}>{domain.replace(/_/g, ' ')}</div>
            {list.map((e) => (
              <PickRow
                key={e.entity_id} id={e.entity_id} name={e.name} accent={accent}
                on={selected.includes(e.entity_id)} onClick={() => onPick(e.entity_id)}
              />
            ))}
          </div>
        ))}
        {all && groups.byDomain.length === 0 && !typedId && (
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', padding: 8 }}>Nothing matches.</div>
        )}
        {groups.hidden > 0 && (
          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.45)', padding: 6 }}>
            {groups.hidden} more. Search to narrow the list.
          </div>
        )}
      </div>
    </div>
  );
}

function PickRow({ id, name, on, accent, onClick }: {
  id: string; name: string; on: boolean; accent: string; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      title={id}
      style={{
        display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
        padding: '4px 6px', fontSize: 11, borderRadius: 4, cursor: 'pointer',
        background: on ? `${accent}18` : 'transparent', border: 'none',
        color: on ? '#fff' : 'rgba(255,255,255,0.75)',
      }}
    >
      <span style={{ width: 10, color: accent, flexShrink: 0 }}>{on ? '✓' : ''}</span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
      {name !== id && (
        <span style={{
          flexShrink: 1, minWidth: 0, maxWidth: '45%', fontSize: 9.5, color: 'rgba(255,255,255,0.4)', fontFamily: MONO,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{id}</span>
      )}
    </button>
  );
}

export const haInputStyle: React.CSSProperties = {
  fontSize: 11, padding: '6px 10px', borderRadius: 4,
  background: 'rgba(255,255,255,0.04)', color: '#fff',
  border: '1px solid rgba(255,255,255,0.1)',
  fontFamily: MONO, outline: 'none',
};

export const haSmallBtnStyle: React.CSSProperties = {
  padding: '4px 10px', fontSize: 10, fontWeight: 600, borderRadius: 4,
  background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.7)',
  border: '1px solid rgba(255,255,255,0.08)', cursor: 'pointer',
};
