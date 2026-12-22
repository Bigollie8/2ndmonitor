import { useState } from 'react';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** Settings → System: the third-party licence file, readable in the app. The
 *  same file ships in the installer (resources/legal), but Windows has no
 *  default viewer for .md. It is most of a megabyte, so it is its own chunk
 *  that loads only when asked for. */
export function LicenceNotices() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next || text !== null) return;
    setFailed(false);
    import('../../src-tauri/resources/legal/THIRD-PARTY-LICENSES.md?raw')
      .then((m) => setText(m.default))
      .catch(() => setFailed(true));
  };

  return (
    <div>
      <button
        type="button" onClick={toggle} aria-expanded={open}
        style={{
          padding: '5px 14px', fontSize: 11.5, fontWeight: 600,
          borderRadius: 'var(--control-radius, 6px)', cursor: 'pointer',
          background: 'var(--control-bg, rgba(255,255,255,0.08))',
          border: '1px solid var(--control-border, rgba(255,255,255,0.12))',
          color: 'rgba(255,255,255,0.85)',
        }}
      >{open ? 'Hide' : 'View'}</button>
      {open && (
        <pre
          tabIndex={0} aria-label="Open-source licences"
          style={{
            margin: '8px 0 0', padding: 10, height: 320, overflow: 'auto',
            fontSize: 10.5, lineHeight: 1.5, fontFamily: MONO,
            whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text',
            color: 'rgba(255,255,255,0.7)', background: 'rgba(0,0,0,0.3)',
            border: '1px solid rgba(255,255,255,0.08)', borderRadius: 6,
          }}
        >{failed ? 'The licence file could not be loaded.' : text ?? 'Loading…'}</pre>
      )}
    </div>
  );
}
