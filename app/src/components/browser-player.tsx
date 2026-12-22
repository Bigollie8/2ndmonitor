import React from 'react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useBrowserWebview, type BrowserPage } from '../state/browserWebview';
import { clearOf, readAlertRect, subscribeNativeView } from '../state/nativeView';
import { isTauri } from '../state/tauri';
import { Launchpad } from './launchpad';
import { Icon } from './Icon';

export interface Bookmark {
  id: string;
  name: string;
  url: string;
  /** 1-3 chars or a single emoji. Drives the big label on the launchpad card. */
  letters: string;
  color: string;
}

/** Stable seed list used by both `migrateTweaks` (first launch / reset) and
 *  the "Restore defaults" affordance in Settings. Returns a fresh array each
 *  call so callers can mutate without aliasing the seed. */
export function defaultBookmarks(): Bookmark[] {
  const mk = (name: string, url: string, letters: string, color: string): Bookmark => ({
    id: newId(), name, url, letters, color,
  });
  return [
    mk('YouTube',       'https://www.youtube.com',      'YT', '#ff0000'),
    mk('Spotify',       'https://open.spotify.com',     'SP', '#22c55e'),
    mk('Apple Music',   'https://music.apple.com',      'AM', '#fa233b'),
    mk('YouTube Music', 'https://music.youtube.com',    'YM', '#ff0000'),
    mk('Netflix',       'https://www.netflix.com',      'NF', '#e50914'),
    mk('Disney+',       'https://www.disneyplus.com',   'D+', '#113ccf'),
    mk('Hulu',          'https://www.hulu.com',         'HU', '#1ce783'),
    mk('HBO Max',       'https://www.max.com',          'MX', '#002be7'),
    mk('Prime Video',   'https://www.primevideo.com',   'PV', '#00a8e1'),
    mk('Twitch',        'https://www.twitch.tv',        'TW', '#9146ff'),
    mk('Plex',          'https://app.plex.tv',          'PX', '#e5a00d'),
  ];
}

function newId(): string {
  return (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `bm_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

interface BrowserPlayerProps {
  enabled: boolean;
  currentUrl: string | null;
  bookmarks: Bookmark[];
  onNavigate: (url: string | null) => void;
  onExit: () => void;
  /** Any overlay open: hide the native webview (Webview.hide) so it cannot
   *  paint over the panel, while the page — its logged-in session AND its
   *  audio — stays alive underneath (0.8.6). One mechanism for every overlay;
   *  the park-offscreen and hard-close variants it replaces each had a failure
   *  mode (the Market black screen; Settings killing playback). */
  suppress: boolean;
}

export function BrowserPlayer({ enabled, currentUrl, bookmarks, onNavigate, onExit, suppress }: BrowserPlayerProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState<DOMRect | null>(null);

  // The webview exists whenever video is on and a URL is set; overlays merely
  // HIDE it (see BrowserPlayerProps.suppress). Third iteration of this logic:
  // destroy-on-overlay lost the session and stopped playback (Settings
  // "freezing" the app), park-offscreen could silently fail to move and
  // black-screen the Market. A hidden webview is not composited, so it cannot
  // cover a panel, and the page keeps playing underneath.
  const webviewActive = enabled && !!currentUrl;

  // Measure the placeholder div — initial measurement, on ResizeObserver, and on
  // window resize. The hook's reposition effect runs on every bounds change, so
  // we memoize on rect-value equality here to avoid per-frame IPC during a
  // sustained drag (e.g., the user dragging the window edge).
  const measureRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!webviewActive) { setBounds(null); return; }
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setBounds((prev) => {
        if (
          prev !== null &&
          prev.left === rect.left &&
          prev.top === rect.top &&
          prev.width === rect.width &&
          prev.height === rect.height
        ) {
          return prev; // same values → preserve reference, no re-render / no IPC
        }
        return rect;
      });
    };
    measure();
    measureRef.current = measure;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
      measureRef.current = () => {};
    };
  }, [webviewActive]);
  // A tile that moves without changing size triggers neither observer. Every
  // layout change re-renders the canvas, so look again then (a no-op unless the
  // rect really changed).
  useEffect(() => { measureRef.current(); });

  // An alert card or dot inside this tile takes its place from the page, which
  // keeps playing in the rest. Too little left: hidden, with its audio on.
  const alertRect = useSyncExternalStore(subscribeNativeView, readAlertRect);
  const room = useMemo(() => bounds && clearOf(bounds, alertRect), [bounds, alertRect]);
  const crowdedOut = bounds !== null && room === null;

  const { error, page } = useBrowserWebview({
    enabled: webviewActive,
    url: currentUrl,
    bounds: room ?? bounds,
    hidden: suppress || crowdedOut,
    measure: () => {
      const rect = bodyRef.current?.getBoundingClientRect();
      return rect ? clearOf(rect, readAlertRect()) ?? rect : null;
    },
  });

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface-canvas, #06070a)' }}>
      <ChromeBar page={webviewActive && !error ? page : null} open={webviewActive && !error} onHome={() => onNavigate(null)} onExit={onExit} />
      <div ref={bodyRef} style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
        {currentUrl === null && (
          <Launchpad bookmarks={bookmarks} onPick={(url) => onNavigate(url)} />
        )}
        {currentUrl !== null && error && (
          <BrowserUnavailable error={error} onExit={onExit} />
        )}
        {currentUrl !== null && !error && (suppress || crowdedOut) && (
          <SuppressedNotice />
        )}
        {/* When currentUrl is set and no error and not suppressed, the native
            child webview is positioned over this div. Nothing to render in HTML. */}
      </div>
    </div>
  );
}

function BrowserUnavailable({ error, onExit }: { error: string; onExit: () => void }) {
  return (
    <div style={{
      position: 'absolute', inset: 0, padding: 24,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: 'rgba(255,255,255,0.85)', textAlign: 'center', lineHeight: 1.55,
      fontSize: 13,
    }}>
      <div style={{ maxWidth: 380 }}>
        <Icon name="triangle-alert" size={32} style={{ marginBottom: 12 }} />
        <div style={{ fontWeight: 600, marginBottom: 6 }}>Browser unavailable</div>
        <div style={{
          color: 'rgba(255,255,255,0.55)', fontSize: 11,
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          marginBottom: 16, wordBreak: 'break-word',
        }}>{error}</div>
        <button onClick={onExit} style={{
          padding: '8px 16px', fontSize: 12, fontWeight: 600,
          background: '#fff', color: '#000', border: 'none',
          borderRadius: 6, cursor: 'pointer',
        }}>Return to visualizer</button>
      </div>
    </div>
  );
}

function SuppressedNotice() {
  return (
    <div style={{
      position: 'absolute', inset: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: 'var(--text-muted)', fontSize: 12,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>
      Browser hidden while overlay is open
    </div>
  );
}

/** The end of a host name is what says whose site it is, so a long one loses
 *  its beginning. */
export function shownHost(host: string): string {
  const h = host.replace(/^www\./, '');
  return h.length > 40 ? `…${h.slice(-39)}` : h;
}

/** The site, brightened for a moment whenever it changes: a sign-in page that
 *  turns out to live somewhere else is the thing to notice. */
function SiteName({ page }: { page: BrowserPage }) {
  return (
    <span
      title={`${page.host}\n${page.secure ? 'The connection is encrypted (https)' : 'Not encrypted: others on the network can read what you type'}`}
      style={{
        flex: 1, minWidth: 0, textAlign: 'center', fontSize: 12, color: 'rgba(255,255,255,0.8)',
        overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
      }}
    >
      <span key={page.host} role="status" style={{ padding: '3px 8px', borderRadius: 5, animation: 'site-changed 2.5s ease-out' }}>
        {page.secure
          ? <span role="img" aria-label="Encrypted" style={{ fontSize: 11, marginRight: 5 }}>🔒</span>
          : <span style={{ color: '#fbbf24', marginRight: 6 }}>Not secure</span>}
        {shownHost(page.host)}
      </span>
      <style>{'@keyframes site-changed { 0%, 40% { background: rgba(255,255,255,0.22); color: #fff } 100% { background: transparent } }'}</style>
    </span>
  );
}

function go(action: 'back' | 'reload' | 'external') {
  if (!isTauri) return;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('browser_tile_go', { action }))
    .catch((err) => console.warn(`browser_tile_go ${action} failed`, err));
}

export function ChromeBar({ page, open, onHome, onExit }: {
  page: BrowserPage | null;
  /** A site is open, so there is something to go back in, reload or hand over. */
  open: boolean;
  onHome: () => void;
  onExit: () => void;
}) {
  const btn: React.CSSProperties = {
    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
    color: 'rgba(255,255,255,0.85)', padding: '6px 10px', borderRadius: 6,
    cursor: 'pointer', fontSize: 12, fontWeight: 500,
  };
  return (
    <div style={{
      height: 36, flexShrink: 0,
      borderBottom: '1px solid rgba(255,255,255,0.06)',
      background: 'var(--surface-chrome, rgba(8,9,12,0.85))', backdropFilter: 'blur(10px)',
      display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px',
    }}>
      <button onClick={onHome} style={btn} title="Home" aria-label="Home"><Icon name="house" size={14} /></button>
      {open && <button onClick={() => go('back')} style={btn} title="Back" aria-label="Back"><Icon name="arrow-left" size={14} /></button>}
      {open && <button onClick={() => go('reload')} style={btn} title="Reload" aria-label="Reload"><Icon name="refresh-cw" size={13} /></button>}
      {page ? <SiteName page={page} /> : <div style={{ flex: 1 }} />}
      {open && <button onClick={() => go('external')} style={btn} title="Open in my browser" aria-label="Open in my browser"><Icon name="external-link" size={13} /></button>}
      <button onClick={onExit} style={btn} title="Exit to visualizer" aria-label="Exit to visualizer"><Icon name="x" size={14} /></button>
    </div>
  );
}
