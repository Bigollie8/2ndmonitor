import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from '../market/Dialog';
import { useMarketplaceAuth } from '../state/marketplaceAuth';
import { AccountSignIn } from './AccountSignIn';

/** Above every surface that can ask for a sign-in; Settings is the highest. */
export const SIGN_IN_Z = 2100;

function SignInDialog({ accent, onSignedIn, onCancel }: { accent: string; onSignedIn: () => void; onCancel: () => void }) {
  const { state } = useMarketplaceAuth();
  const done = useRef(false);
  useEffect(() => {
    if (state.status !== 'signed-in' || done.current) return;
    done.current = true;
    onSignedIn();
  }, [state.status, onSignedIn]);
  return (
    <Dialog title="Sign in to the marketplace" width={440} zIndex={SIGN_IN_Z} onCancel={onCancel}>
      <div style={{ marginTop: 12 }}><AccountSignIn accent={accent} autoFocus /></div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <button
          type="button" onClick={onCancel}
          style={{
            padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6, cursor: 'pointer',
            background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.12)',
          }}
        >Not now</button>
      </div>
    </Dialog>
  );
}

/** For actions that need an account: `ask(then)` opens the sign-in form over
 *  whatever is on screen and runs `then` once signed in. Render `dialog`. */
export function useSignInGate(accent: string): { ask: (then: () => void) => void; dialog: ReactNode } {
  const [then, setThen] = useState<(() => void) | null>(null);
  return {
    ask: (fn) => setThen(() => fn),
    // In the body: callers sit inside cards and panels that would clip it.
    dialog: then && createPortal(
      <SignInDialog accent={accent} onCancel={() => setThen(null)} onSignedIn={() => { setThen(null); then(); }} />,
      document.body,
    ),
  };
}

/** "Sign in" as a button, followed by what for. */
export function SignInPrompt({ accent, to, style }: { accent: string; to: string; style?: React.CSSProperties }) {
  const { ask, dialog } = useSignInGate(accent);
  return (
    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', ...style }}>
      <button
        type="button" onClick={() => ask(() => {})}
        style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: accent, textDecoration: 'underline', cursor: 'pointer' }}
      >Sign in</button>
      {' '}{to}
      {dialog}
    </div>
  );
}
