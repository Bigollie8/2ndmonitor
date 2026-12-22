import { PREVIEW_ASPECT } from '../components/previewSource';

/** Two shelves' worth of empty cards, shown only while nothing at all is known
 *  yet: no cached index and no answer from the server. Sized like the real
 *  shelves so the page does not jump when they arrive. */
export function MarketSkeleton({ cardMin }: { cardMin: number }) {
  const bar = (width: string | number, height: number) => (
    <div style={{ width, height, borderRadius: 4, background: 'rgba(255,255,255,0.06)' }} />
  );
  return (
    <div role="status" aria-label="Loading the market" className="market-skel">
      <style>{`
        @keyframes market-skel { 0%, 100% { opacity: 1 } 50% { opacity: 0.55 } }
        .market-skel { animation: market-skel 2.6s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .market-skel { animation: none; } }
      `}</style>
      {[0, 1].map((row) => (
        <div key={row} style={{ marginBottom: 22 }}>
          <div style={{ marginBottom: 10 }}>{bar(110, 14)}</div>
          <div style={{ display: 'flex', gap: 12, overflow: 'hidden' }}>
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} style={{
                width: cardMin, flexShrink: 0, boxSizing: 'border-box',
                display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 12,
                background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)',
              }}>
                <div style={{ aspectRatio: PREVIEW_ASPECT, borderRadius: 8, background: 'rgba(255,255,255,0.05)' }} />
                {bar('60%', 15)}
                <div style={{ height: 30, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {bar('95%', 9)}{bar('70%', 9)}
                </div>
                {bar(56, 14)}
                {bar('100%', 11)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
