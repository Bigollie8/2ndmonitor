import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { animate, DUR, EASE, exitMs } from '../state/motion';
import { skippedBack } from '../state/tauri';
import { coverUrl } from './art-backdrop';

interface Layer { id: number; cover: string }

/** Album art that fades from one song to the next. The new picture is decoded
 *  first, so the fade never starts on an empty frame. */
export function CoverArt({ cover, style, children }: {
  /** `Track.cover`: a CSS background, either a gradient or a url. */
  cover: string;
  style: CSSProperties;
  children?: ReactNode;
}) {
  const [layers, setLayers] = useState<Layer[]>([{ id: 0, cover }]);
  const shown = useRef(cover);
  const nextId = useRef(1);
  useEffect(() => {
    if (cover === shown.current) return;
    let cancelled = false;
    let drop = 0;
    const show = () => {
      if (cancelled) return;
      shown.current = cover;
      const layer = { id: nextId.current++, cover };
      setLayers((prev) => [...prev.slice(-1), layer]);
      drop = window.setTimeout(() => setLayers((prev) => prev.slice(-1)), DUR.track * 2);
    };
    const url = coverUrl(cover);
    if (url === null) show();
    else {
      const image = new Image();
      image.src = url;
      image.decode().then(show, show);
    }
    return () => { cancelled = true; window.clearTimeout(drop); };
  }, [cover]);
  return (
    <div style={{ position: 'relative', overflow: 'hidden', ...style }}>
      {layers.map((layer) => <CoverLayer key={layer.id} cover={layer.cover} first={layer.id === 0} />)}
      {children}
    </div>
  );
}

function CoverLayer({ cover, first }: { cover: string; first: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (first) return;
    const fade = animate(ref.current, [{ opacity: 0, scale: 1.04 }, { opacity: 1, scale: 1 }], { duration: DUR.track, easing: EASE.standard });
    return () => fade?.cancel();
  }, [first]);
  return <div ref={ref} style={{ position: 'absolute', inset: 0, background: cover, backgroundSize: 'cover', backgroundPosition: 'center' }} />;
}

const OUT_MS = 120;

/** Lines about the current song. On a new one the old lines step out and the
 *  new ones in, forwards for Next and backwards for Previous. */
export function TrackText({ song, children }: { song: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(song);
  const lines = useRef(children);
  if (shown === song) lines.current = children;
  const away = useRef(1);

  useLayoutEffect(() => {
    if (shown === song) return;
    away.current = skippedBack() ? 1 : -1;
    const out = animate(ref.current, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: `${away.current * 8}px 0` }],
      { duration: OUT_MS, easing: EASE.in, fill: 'forwards' });
    const id = setTimeout(() => setShown(song), exitMs(OUT_MS));
    return () => { clearTimeout(id); out?.cancel(); };
  }, [song, shown]);

  const arrived = useRef(shown);
  useLayoutEffect(() => {
    if (arrived.current === shown) return;
    arrived.current = shown;
    animate(ref.current, [{ opacity: 0, translate: `${away.current * -8}px 0` }, { opacity: 1, translate: '0 0' }],
      { duration: DUR.base, easing: EASE.out });
  }, [shown]);

  return <div ref={ref} style={{ minWidth: 0 }}>{lines.current}</div>;
}
