import { createContext, useContext } from 'react';
import type { BuiltinTileType } from '../state/layout';
import { hidesPrivateText } from '../state/streamer';

/** Whether streamer mode is on. Provided once, by App. */
export const StreamerContext = createContext(false);

/** True while streamer mode is on and this tile holds private text. */
export function useStreamerHides(type: BuiltinTileType): boolean {
  return hidesPrivateText(type, useContext(StreamerContext));
}

/** A plain bar in place of private text. The width is the caller's, never the
 *  text's, so it says nothing about what is behind it. */
export function Redacted({ width = 120 }: { width?: number }) {
  return (
    <span role="img" aria-label="Hidden in streamer mode" title="Hidden in streamer mode" style={{
      display: 'inline-block', width, maxWidth: '100%', height: '0.7em', borderRadius: 3,
      background: 'rgba(255,255,255,0.18)', verticalAlign: 'middle',
    }} />
  );
}
