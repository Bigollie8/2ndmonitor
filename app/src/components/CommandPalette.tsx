import { useEffect, useMemo, useRef, useState } from 'react';
import { ModalPanel } from './ModalPanel';
import { filterPalette, loadRecent, pushRecent, saveRecent, type PaletteItem } from '../state/palette';

const MONO = '"JetBrains Mono", ui-monospace, monospace';
/** A visualizer is tried on only once the highlight rests on it: each change
 *  rebuilds its sandbox. */
const PREVIEW_DELAY_MS = 250;

/** One box that reaches everything: type, arrow, Enter. Esc is App's. */
export function CommandPalette({ items, accent, onPreviewViz, onClose }: {
  items: PaletteItem[];
  accent: string;
  /** Show this style on the dashboard without choosing it; null puts it back. */
  onPreviewViz: (mode: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [recent] = useState(loadRecent);
  const groups = useMemo(() => filterPalette(items, query, recent), [items, query, recent]);
  const flat = groups.flatMap((g) => g.items);
  const selected = flat[Math.min(index, flat.length - 1)];

  const activeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }); }, [selected?.id]);

  const previewRef = useRef(onPreviewViz);
  previewRef.current = onPreviewViz;
  const mode = selected?.vizMode ?? null;
  useEffect(() => {
    const timer = setTimeout(() => previewRef.current(mode), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [mode]);
  useEffect(() => () => previewRef.current(null), []);

  const choose = (item: PaletteItem) => {
    saveRecent(pushRecent(recent, item.id));
    onClose();
    item.run();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step && flat.length > 0) {
      e.preventDefault();
      setIndex((Math.min(index, flat.length - 1) + step + flat.length) % flat.length);
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault();
      choose(selected);
    }
  };

  return (
    // Barely dimmed: a visualizer being tried on has to be seen.
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,0.25)' }}>
      <ModalPanel label="Find anything" className="palette-in" onClick={(e) => e.stopPropagation()} style={{
        position: 'absolute', top: '10vh', left: 'calc(50% - min(300px, 46vw))', width: 'min(600px, 92vw)', maxHeight: '70vh',
        display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 12,
        background: 'var(--surface-overlay, rgba(20,22,28,0.98))', border: '1px solid rgba(255,255,255,0.12)',
        boxShadow: '0 24px 80px rgba(0,0,0,0.6)', color: '#fff',
      }}>
        <input
          autoFocus value={query} spellCheck={false}
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={onKeyDown}
          placeholder="Find a tile, setting, profile, visualizer or action"
          role="combobox" aria-label="Find anything" aria-expanded aria-controls="palette-list" aria-autocomplete="list"
          aria-activedescendant={selected ? `palette-${selected.id}` : undefined}
          style={{
            flexShrink: 0, padding: '16px 18px', fontSize: 15, color: '#fff', background: 'transparent',
            border: 'none', outline: 'none', borderBottom: '1px solid rgba(255,255,255,0.08)',
          }}
        />
        <div id="palette-list" role="listbox" aria-label="Results" style={{ overflowY: 'auto', padding: '6px 8px 10px' }}>
          {flat.length === 0 && (
            <div style={{ padding: '18px 10px', fontSize: 12.5, color: 'var(--text-muted)' }}>Nothing matches “{query.trim()}”.</div>
          )}
          {groups.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <div aria-hidden style={{ padding: '10px 10px 4px', fontSize: 10, fontWeight: 600, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>{g.title}</div>
              {g.items.map((item) => {
                const on = item === selected;
                return (
                  <div
                    key={item.id} id={`palette-${item.id}`} ref={on ? activeRef : undefined}
                    role="option" aria-selected={on}
                    onMouseMove={() => { if (!on) setIndex(flat.indexOf(item)); }}
                    onClick={() => choose(item)}
                    style={{
                      display: 'flex', alignItems: 'baseline', gap: 12, padding: '8px 10px', borderRadius: 7, cursor: 'pointer',
                      fontSize: 13, background: on ? `${accent}22` : 'transparent', color: on ? '#fff' : 'rgba(255,255,255,0.8)',
                    }}
                  >
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                    {item.hint && <span style={{ flexShrink: 0, fontSize: 11, fontFamily: MONO, color: on ? accent : 'var(--text-muted)' }}>{item.hint}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </ModalPanel>
    </div>
  );
}
