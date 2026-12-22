import { useEffect, useState } from 'react';
import { IS_MAC } from '../state/platform';
import {
  HOTKEY_ACTIONS, assignHotkey, captureHotkey, hotkeyLabel,
  type GlobalHotkeys, type HotkeyAction, type HotkeyProblems,
} from '../state/globalHotkeys';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

export interface GlobalHotkeySettings {
  value: GlobalHotkeys;
  problems: HotkeyProblems;
  set: (next: GlobalHotkeys) => void;
  setRecording: (on: boolean) => void;
}

/** One line per action: its shortcut, recorded by pressing it. */
export function GlobalHotkeysEditor({ value, problems, set, setRecording, accent }: GlobalHotkeySettings & { accent: string }) {
  const [recording, setRecordingFor] = useState<HotkeyAction | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const record = (action: HotkeyAction | null) => {
    setRefusal(null);
    setRecordingFor(action);
    setRecording(action !== null);
  };
  // Settings can close mid-recording; the saved shortcuts must come back.
  useEffect(() => () => setRecording(false), [setRecording]);

  const onKeyDown = (action: HotkeyAction) => (e: React.KeyboardEvent) => {
    if (recording !== action || e.key === 'Tab') return;
    // Everything pressed now is the answer, not a command to the app.
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { record(null); return; }
    const pressed = captureHotkey(e.nativeEvent, IS_MAC);
    if (pressed.kind === 'waiting') return;
    if (pressed.kind === 'refused') { setRefusal(pressed.why); return; }
    set(assignHotkey(value, action, pressed.keys));
    record(null);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {HOTKEY_ACTIONS.map(({ id, label }) => {
        const keys = value[id];
        const active = recording === id;
        const note = active ? refusal : keys ? problems[id] : undefined;
        return (
          <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minHeight: 32 }}>
            <span style={{ flex: '1 1 160px', fontSize: 12, color: 'rgba(255,255,255,0.8)' }}>{label}</span>
            <button
              // WebKit (macOS) does not focus a button on click, and recording
              // lives on this button's key and blur events. While recording, a
              // press must not take the focus away either, or it would end the
              // recording and the click would start it again.
              onMouseDown={(e) => { if (active) e.preventDefault(); }}
              onClick={(e) => { e.currentTarget.focus(); record(active ? null : id); }}
              onKeyDown={onKeyDown(id)}
              onBlur={() => { if (active) record(null); }}
              aria-label={active ? `Press the shortcut for ${label}` : `${label}: ${keys ? hotkeyLabel(keys, IS_MAC) : 'no shortcut'}. Change it`}
              style={{
                minWidth: 150, padding: '5px 12px', fontSize: 11.5, fontFamily: MONO, cursor: 'pointer',
                borderRadius: 'var(--control-radius, 6px)',
                background: active ? `${accent}22` : 'var(--control-bg, rgba(0,0,0,0.3))',
                color: active ? accent : keys ? '#fff' : 'var(--text-muted)',
                border: `1px solid ${active ? accent : 'var(--control-border, rgba(255,255,255,0.1))'}`,
              }}
            >{active ? 'Press the keys…' : keys ? hotkeyLabel(keys, IS_MAC) : 'Set shortcut'}</button>
            <button
              onClick={() => set(assignHotkey(value, id, null))}
              aria-label={`Remove the shortcut for ${label}`}
              title="Remove"
              style={{
                width: 24, height: 24, border: 'none', background: 'transparent', cursor: 'pointer',
                color: 'var(--text-muted)', fontSize: 14, visibility: keys ? 'visible' : 'hidden',
              }}
            >×</button>
            {note && <span role="status" style={{ fontSize: 11, color: '#facc15', flexBasis: '100%', marginBottom: 6 }}>{note}</span>}
          </div>
        );
      })}
    </div>
  );
}
