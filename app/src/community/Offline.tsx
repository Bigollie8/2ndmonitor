/** In place of a list that could not be loaded, so that an outage never looks
 *  like an empty room. */
export function Offline({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="status" style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-muted)' }}>
      {what} could not be loaded. The marketplace may be offline. Your dashboard and
      everything you have installed still work.{' '}
      <button
        onClick={onRetry}
        style={{
          background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
          fontSize: 11.5, color: 'rgba(255,255,255,0.7)', textDecoration: 'underline',
        }}
      >Try again</button>
    </div>
  );
}
