import { HFTile } from './tiles';
import { useStreamerHides } from './Redacted';
import { TileEmpty } from './tileStates';
import { useTileData } from '../state/tileData';
import { flushTweaks } from '../state/useTweaks';
import type { Density } from '../types';

export interface ScratchpadTileProps {
  /** Per-instance storage key suffix; the same instance keeps its own buffer
   *  across reloads. */
  instanceId: string;
  density: Density;
  accent: string;
}

/** Free-form text buffer, one per tile. Saved with the settings half a second
 *  after typing stops, and at once when the text loses focus. */
export function ScratchpadTile({ instanceId, density, accent }: ScratchpadTileProps) {
  const hideText = useStreamerHides('scratchpad');
  const [stored, setText] = useTileData(instanceId, 'scratchpad');
  const text = typeof stored === 'string' ? stored : '';

  const charCount = text.length;
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;

  const headRight = (
    <span style={{
      fontSize: 11, color: 'var(--text-muted)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>{wordCount} w · {charCount} c</span>
  );

  return (
    <HFTile title="Scratchpad" headRight={headRight} accent={accent} density={density} bodyPadding="none" style={{ height: '100%' }}>
      {hideText ? <TileEmpty icon="sticky-note" line="Notes are hidden in streamer mode." /> : <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { void flushTweaks(); }}
        placeholder="Quick notes — saved per tile, persists across reloads."
        spellCheck={false}
        style={{
          position: 'absolute', inset: 0,
          width: '100%', height: '100%',
          padding: 'calc(var(--tile-pad) / var(--tile-zoom))', zoom: 'var(--tile-zoom)', resize: 'none',
          background: 'transparent', color: 'rgba(255,255,255,0.9)',
          border: 'none', outlineOffset: -2,
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          fontSize: 12, lineHeight: 1.5,
          boxSizing: 'border-box',
        }}
      />}
    </HFTile>
  );
}
