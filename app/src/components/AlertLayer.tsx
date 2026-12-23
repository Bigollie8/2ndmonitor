import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dismissAlert, readAlerts, subscribeAlerts, type HubAlert } from '../state/alerts';
import { isAppHidden, subscribeVisibility } from '../state/framePace';
import { hasNativeView, isAlertCovered, setAlertRect, subscribeNativeView } from '../state/nativeView';

/** How long a new alert stays large before it shrinks to the dot. */
const HOLD_MS = 20_000;

const CSS = `
@keyframes hub-alert-sweep { 0% { opacity: 0 } 25% { opacity: 1 } 100% { opacity: 0 } }
@keyframes hub-alert-rise { from { opacity: 0; transform: translateY(32px) } to { opacity: 1; transform: none } }
@keyframes hub-alert-fade { from { opacity: 0 } to { opacity: 1 } }
.hub-alert-sweep { opacity: 0; animation: hub-alert-sweep 0.6s ease-out 3; }
.hub-alert-card { animation: hub-alert-rise 0.35s ease-out; }
html[data-motion='reduced'] .hub-alert-sweep { animation: hub-alert-sweep 2.4s linear 1 !important; }
html[data-motion='reduced'] .hub-alert-card { animation: hub-alert-fade 0.1s linear !important; }`;

/** Shows state/alerts.ts over the whole hub: a glow around the window edge that
 *  can be caught from the corner of an eye, a large card, then a dot that stays
 *  until the alert is dealt with. While the window is hidden, or the
 *  streaming browser is still in front of the card, it waits. */
export function AlertLayer({ accent, streamer }: { accent: string; streamer: boolean }) {
  const alerts = useSyncExternalStore(subscribeAlerts, readAlerts);
  const hidden = useSyncExternalStore(subscribeVisibility, isAppHidden);
  const covered = useSyncExternalStore(subscribeNativeView, isAlertCovered);
  const nativeView = useSyncExternalStore(subscribeNativeView, hasNativeView);
  const box = useRef<HTMLElement | null>(null);
  /** 'new' glows and shrinks by itself; 'open' was asked for, so it stays. */
  const [view, setView] = useState<'new' | 'open' | 'dot'>('new');
  const newestSeq = useRef(0);
  const seen = useRef(new Set<number>());
  const current = alerts[alerts.length - 1];
  const seq = current?.seq;

  // Tell the browser tile where the card or dot is. Before the effect below,
  // which has to know whether it is covered. offset* because the card is still
  // sliding in, and a transform would shift getBoundingClientRect.
  useLayoutEffect(() => {
    const el = box.current;
    const frame = el?.offsetParent;
    if (!el || !frame) return;
    const report = () => {
      const at = frame.getBoundingClientRect();
      setAlertRect({ left: at.left + el.offsetLeft, top: at.top + el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    ro.observe(frame);
    window.addEventListener('resize', report);
    return () => { ro.disconnect(); window.removeEventListener('resize', report); setAlertRect(null); };
  }, [seq, hidden, view, nativeView]);

  // Layout, so a new alert never paints one frame in the last one's view.
  useLayoutEffect(() => {
    if (!current || hidden) return;
    const markSeen = () => { seen.current.add(current.seq); current.onSeen?.(); };
    if (seen.current.has(current.seq)) { setView((v) => (v === 'open' ? v : 'dot')); return; }
    // Uncovered by dismissing the one in front: the user is right here.
    const older = current.seq < newestSeq.current;
    if (!older) newestSeq.current = current.seq;
    setView(older ? 'open' : 'new');
    if (isAlertCovered()) return;
    if (older) { markSeen(); return; }
    const id = setTimeout(() => { setView('dot'); markSeen(); }, HOLD_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq, hidden, covered]);

  if (!current || hidden) return null;
  const color = current.color ?? accent;
  const dismiss = (a: HubAlert) => { dismissAlert(a.key); a.onSeen?.(); };
  const secondary: React.CSSProperties = {
    padding: '9px 16px', fontSize: 14, fontWeight: 600, borderRadius: 8, cursor: 'pointer',
    background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.85)', border: '1px solid rgba(255,255,255,0.12)',
  };

  return (
    <>
      <style>{CSS}</style>
      {view === 'new' && (
        <div key={current.seq} aria-hidden className="hub-alert-sweep" style={{
          position: 'fixed', inset: 0, zIndex: 2400, pointerEvents: 'none',
          boxShadow: `inset 0 0 0 3px ${color}, inset 0 0 90px 10px ${color}99`,
        }} />
      )}
      <div style={{
        position: 'fixed', left: 16, right: 16, zIndex: 2400,
        // The dot can stay for hours, so with the streaming browser on it goes in
        // the status bar, where it takes no room from the page.
        bottom: view === 'dot' && nativeView ? 2 : 'calc(56px + env(safe-area-inset-bottom, 0px))',
        display: 'flex', justifyContent: 'center', pointerEvents: 'none',
      }}>
        {view === 'dot' ? (
          <button
            ref={(el) => { box.current = el; }}
            onClick={() => setView('open')}
            title="Show the alert"
            style={{
              pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 8, padding: nativeView ? '4px 14px' : '7px 14px',
              borderRadius: 999, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', color: 'rgba(255,255,255,0.9)',
              background: 'var(--surface-overlay, rgba(20,22,28,0.98))', border: `1px solid ${color}88`,
            }}
          >
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: color, boxShadow: `0 0 8px ${color}` }} />
            {alerts.length === 1 ? current.label : `${alerts.length} alerts`}
          </button>
        ) : (
          <div key={current.seq} ref={(el) => { box.current = el; }} className="hub-alert-card" style={{
            pointerEvents: 'auto', width: 560, maxWidth: '100%', boxSizing: 'border-box',
            padding: '18px 20px', borderRadius: 14, display: 'flex', flexDirection: 'column', gap: 14,
            background: 'var(--surface-overlay, rgba(20,22,28,0.98))', border: `1px solid ${color}88`,
            boxShadow: '0 16px 50px rgba(0,0,0,0.6)',
          }}>
            <div role="alert">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12, fontWeight: 700 }}>
                <span style={{ color }}>{current.label}</span>
                {alerts.length > 1 && <span style={{ color: 'var(--text-muted)' }}>{alerts.length - 1} more waiting</span>}
              </div>
              <div style={{
                fontSize: 24, fontWeight: 700, lineHeight: 1.25, color: '#fff', marginTop: 4, overflowWrap: 'anywhere',
                display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden',
              }}>{streamer && current.privateTitle ? current.privateTitle : current.title}</div>
              {current.body && !(streamer && current.privateTitle) && (
                <div style={{ fontSize: 14, color: 'rgba(255,255,255,0.7)', marginTop: 4 }}>{current.body}</div>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {current.actions.map((action, i) => (
                <button
                  key={action.label}
                  onClick={() => { dismissAlert(current.key); action.run(); }}
                  style={i > 0 ? secondary : { ...secondary, background: `${color}2b`, color, border: `1px solid ${color}88` }}
                >{action.label}</button>
              ))}
              <div style={{ flex: 1 }} />
              {alerts.length > 1 && <button onClick={() => alerts.forEach(dismiss)} style={secondary}>Dismiss all</button>}
              <button onClick={() => dismiss(current)} style={secondary}>Dismiss</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
