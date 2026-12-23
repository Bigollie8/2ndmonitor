import React, { useEffect, useRef, useState } from 'react';
import { animate } from '../state/motion';

const SIZE = 64;
const FADE_MS = 800;

/** The url inside a `Track.cover` background string, or null for a gradient. */
export function coverUrl(cover: string): string | null {
  return /url\("(.*)"\)/.exec(cover)?.[1] ?? null;
}

/** Shrink the cover to a few pixels and back up. Stretched over the tile that is
 *  a heavy blur, done once per song instead of by a live filter every frame. */
function blurInto(canvas: HTMLCanvasElement, image: HTMLImageElement): void {
  const tiny = document.createElement('canvas');
  tiny.width = tiny.height = 12;
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  tiny.getContext('2d')?.drawImage(
    image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 12, 12,
  );
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tiny, 0, 0, SIZE, SIZE);
}

interface Layer { id: number; cover: string; image: HTMLImageElement | null }

/** Blurred album art washed over the visualizer. It sits above the picture, not
 *  behind it: visualizers paint their own opaque background, so anything behind
 *  is never seen. Screen blending tints the dark areas and leaves bright ones
 *  alone. Mount only while the setting is on, since blending over a moving
 *  picture adds a full recomposite to each frame. The player tile overrides
 *  both through `style`: there it is a plain tint behind the content. */
export function ArtBackdrop({ cover, style }: { cover: string; style?: React.CSSProperties }) {
  const [layers, setLayers] = useState<Layer[]>([]);
  const nextId = useRef(1);
  useEffect(() => {
    let cancelled = false;
    let drop = 0;
    const show = (image: HTMLImageElement | null) => {
      if (cancelled) return;
      const layer = { id: nextId.current++, cover, image };
      setLayers((prev) => [...prev.slice(-1), layer]);
      drop = window.setTimeout(() => setLayers((prev) => prev.slice(-1)), FADE_MS * 1.25 + 50) /* the slowest theme's fade */;
    };
    const url = coverUrl(cover);
    if (url === null) {
      show(null);
    } else {
      const image = new Image();
      image.onload = () => show(image);
      image.src = url;
    }
    return () => { cancelled = true; window.clearTimeout(drop); };
  }, [cover]);
  return (
    <div style={{
      position: 'absolute', inset: 0, zIndex: 1, pointerEvents: 'none',
      mixBlendMode: 'screen', opacity: 0.35, ...style,
    }}>
      {layers.map((layer) => <ArtLayer key={layer.id} layer={layer} />)}
    </div>
  );
}

function ArtLayer({ layer }: { layer: Layer }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (ref.current && layer.image) blurInto(ref.current, layer.image);
  }, [layer]);
  useEffect(() => {
    const fade = animate(ref.current, [{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease' });
    return () => fade?.cancel();
  }, []);
  return (
    <canvas
      ref={ref} width={SIZE} height={SIZE}
      style={{
        position: 'absolute', inset: 0, width: '100%', height: '100%',
        background: layer.image ? undefined : layer.cover,
      }}
    />
  );
}
