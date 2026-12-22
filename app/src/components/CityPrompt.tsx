import { useEffect, useState } from 'react';
import { geocode, type GeocodeResult } from '../state/weatherLocation';
import type { WeatherLocation } from '../types';

/** Asks for a city inside a tile that cannot work without one, instead of
 *  showing somewhere the user does not live. */
export function CityPrompt({ accent, streamer, onPick }: {
  accent: string;
  /** Streamer mode: typing a city would show it to viewers. */
  streamer: boolean;
  onPick: (loc: WeatherLocation) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [note, setNote] = useState('');
  useEffect(() => {
    const q = query.trim();
    setResults([]);
    if (q.length < 2) { setNote(''); return; }
    let cancelled = false;
    setNote('Searching…');
    const id = setTimeout(() => {
      geocode(q)
        .then((r) => { if (!cancelled) { setResults(r); setNote(r.length ? '' : 'No city found'); } })
        .catch(() => { if (!cancelled) setNote('Search failed. Check your connection.'); });
    }, 350);
    return () => { cancelled = true; clearTimeout(id); };
  }, [query]);
  return (
    <div style={{
      height: '100%', overflowY: 'auto', padding: 'var(--tile-state-pad, 12px)', display: 'flex', flexDirection: 'column',
      alignItems: 'center', gap: 8, fontSize: 11.5, color: 'rgba(255,255,255,0.65)', textAlign: 'center',
    }}>
      <div style={{ marginTop: results.length ? 0 : 'auto' }}>
        {streamer ? 'Turn off streamer mode to set your city.' : 'Set your city to use this tile.'}
      </div>
      {!streamer && (
        <input
          value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search a city…" aria-label="Search a city" spellCheck={false}
          style={{
            width: '100%', maxWidth: 280, padding: '7px 10px', fontSize: 12, color: '#fff', fontFamily: 'inherit',
            background: 'var(--control-bg, rgba(0,0,0,0.3))', borderRadius: 'var(--control-radius, 6px)',
            border: '1px solid var(--control-border, rgba(255,255,255,0.12))',
          }}
        />
      )}
      {note && <div role="status" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{note}</div>}
      <div style={{ width: '100%', maxWidth: 280, marginBottom: 'auto' }}>
        {results.map((r) => (
          <button key={`${r.lat},${r.lon}`} onClick={() => onPick({ label: r.label, lat: r.lat, lon: r.lon })} style={{
            display: 'block', width: '100%', padding: '6px 10px', fontSize: 11.5, textAlign: 'left', cursor: 'pointer',
            color: accent, background: 'transparent', border: 'none', borderRadius: 5,
          }}>{r.label}</button>
        ))}
      </div>
    </div>
  );
}
