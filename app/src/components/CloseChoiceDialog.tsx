import { useEffect } from 'react';
import { IS_MAC } from '../state/platform';
import { ModalPanel } from './ModalPanel';

/** Asked once, the first time the window is closed: the app keeps running in
 *  the tray by default, which otherwise looks like a program that vanished. */
export function CloseChoiceDialog({ accent, returned, onKeep, onQuit, onCancel }: {
  accent: string;
  /** The window was already hidden (Alt+F4, the taskbar) and has been brought
   *  back, so this explains what happened instead of holding up a close. */
  returned: boolean;
  onKeep: () => void;
  onQuit: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    // Capture: Esc must close this, not whatever overlay is underneath.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);
  const tray = IS_MAC ? 'menu bar' : 'system tray';
  const button: React.CSSProperties = {
    padding: '8px 16px', fontSize: 12.5, fontWeight: 600, borderRadius: 'var(--control-radius, 7px)', cursor: 'pointer',
  };
  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 2600, background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <ModalPanel label={returned ? 'The hub was still running' : 'Keep the hub running?'} style={{
        width: 440, maxWidth: 'calc(100vw - 48px)', padding: 22, borderRadius: 12,
        background: 'var(--surface-overlay, rgba(20,22,28,0.98))',
        border: '1px solid rgba(255,255,255,0.1)', boxShadow: '0 24px 80px rgba(0,0,0,0.6)',
      }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>
          {returned ? 'The hub was still running' : `Keep the hub running in the ${tray}?`}
        </div>
        <p style={{ fontSize: 12.5, lineHeight: 1.6, color: 'rgba(255,255,255,0.65)', margin: '0 0 18px' }}>
          {returned
            ? `Closing the window hides it in the ${tray} instead of quitting. Is that what you want?`
            : `It stays ready in the background. Click its icon in the ${tray} to bring it back${IS_MAC ? '' : ' (Windows may tuck the icon behind the ^ arrow)'}.`}
          {' '}You can change this later in Settings, under System.
        </p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button onClick={onQuit} style={{
            ...button, background: 'transparent', color: 'rgba(255,255,255,0.75)', border: '1px solid rgba(255,255,255,0.15)',
          }}>{returned ? 'Quit when I close it' : 'Quit'}</button>
          <button autoFocus onClick={onKeep} style={{
            ...button, background: accent, color: '#000', border: '1px solid transparent',
          }}>Keep running</button>
        </div>
      </ModalPanel>
    </div>
  );
}
