import { useEffect, useId, useRef, useState } from 'react';
import { useMarketplaceAuth, register, verifyAccount, sendLink, sendsMail } from '../state/marketplaceAuth';
import { cfgUrl } from '../state/marketplaceConfig';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

// Same stacked-field styling the Settings panes use — this component lived
// there until 0.9.0 moved the whole profile system into its own surface, and
// keeping the field look identical is what makes the move read as a move
// rather than a redesign.
const fieldInputStyle: React.CSSProperties = {
  width: '100%', fontSize: 11.5, padding: '6px 9px', marginTop: 3,
  background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 6, color: '#fff', boxSizing: 'border-box',
};
const fieldLabelStyle: React.CSSProperties = {
  fontSize: 11, color: 'var(--text-muted)',
};

function ActionButton({ label, onClick, accent }: { label: string; onClick: () => void; accent?: string }) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: '5px 12px', fontSize: 11, fontWeight: 600, borderRadius: 6,
        background: accent ? `${accent}22` : 'rgba(255,255,255,0.05)',
        color: accent ?? 'rgba(255,255,255,0.7)',
        border: accent ? `1px solid ${accent}44` : '1px solid rgba(255,255,255,0.12)',
        cursor: 'pointer',
      }}
    >{label}</button>
  );
}

/** Sign in, create an account, or sign out.
 *
 *  Moved out of Settings (where it was `MarketplaceAccountEditor`) into the
 *  profile popout — behaviour unchanged. The comments below each document a
 *  deliberate decision; they moved with the code so nobody "simplifies" them
 *  away. */
export function AccountSignIn({ accent, autoFocus = false }: { accent: string; autoFocus?: boolean }) {
  const { state, signIn, signOut } = useMarketplaceAuth();
  const fieldId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Until 0.9.0 there was no way to create an account from inside the app at
  // all -- the only one that existed had been made by hand with curl. A
  // marketplace built around a community of creators needs a door.
  const [mode, setMode] = useState<'sign-in' | 'register'>('sign-in');
  const [registering, setRegistering] = useState(false);
  const [registerNote, setRegisterNote] = useState('');
  const [registerError, setRegisterError] = useState('');
  const [invite, setInvite] = useState('');
  const [hasInvite, setHasInvite] = useState(false);
  const [mail, setMail] = useState<boolean | null>(null);
  useEffect(() => {
    if (mode !== 'register') return;
    let cancelled = false;
    sendsMail(cfgUrl()).then((v) => { if (!cancelled) setMail(v); }).catch(() => { /* not known */ });
    return () => { cancelled = true; };
  }, [mode]);

  const busy = state.status === 'checking' || state.status === 'signing-in' || registering;
  const canSubmit = !busy && email.trim() !== '' && password !== '';

  // Disabled until the session check is back, so `autoFocus` itself can't work.
  const emailRef = useRef<HTMLInputElement>(null);
  const checking = state.status === 'checking';
  useEffect(() => { if (autoFocus && !checking) emailRef.current?.focus(); }, [autoFocus, checking]);

  // The password only ever needs to live in this state for the duration of
  // one sign-in attempt — leaving it in the JS heap for the rest of the
  // popout's lifetime is pointless exposure. Cleared on success; deliberately
  // NOT cleared on failure, so a typo is one correction away rather than a
  // full retype.
  useEffect(() => {
    if (state.status === 'signed-in') { setPassword(''); setEmail(''); }
  }, [state.status]);

  // The server URL is user-editable (Settings -> Marketplace -> Server &
  // signing key, or anything else that can write the marketplace.url
  // localStorage key) and, unlike the signed index, a login POST has no
  // pinned-key verification of its own — an https:// URL pointed at an
  // attacker's host is indistinguishable from the real one by the https
  // check alone. Surfacing the exact host the password is about to be sent
  // to turns a silent redirect into a visible one.
  const targetHost = (() => {
    try { return new URL(cfgUrl()).host; } catch { return cfgUrl(); }
  })();

  const handleSignIn = () => {
    if (!canSubmit) return;
    void signIn(email.trim(), password);
  };

  const handleRegister = async () => {
    if (!canSubmit) return;
    setRegistering(true);
    setRegisterError('');
    setRegisterNote('');
    try {
      const { verifyToken, verified } = await register(
        cfgUrl(), email.trim(), password, invite,
      );
      if (verified || verifyToken) {
        if (verifyToken) {
          // The server is in dev-email mode and handed the token straight
          // back, so finish the job rather than asking someone to go and
          // find an email that was only ever printed to a log. (An invite
          // (`verified`) already proved a human vouched for them — nothing
          // to confirm at all.)
          await verifyAccount(cfgUrl(), verifyToken);
        }
        // The account is immediately usable — sign straight in with the
        // credentials just typed instead of dumping the user back onto an
        // empty sign-in form (the 0.9.8 "it should be fluid" report). The
        // password stays in state only until this resolves; the signed-in
        // effect above then clears both fields, and the popout re-renders
        // into its signed-in view without being reopened. On sign-in
        // failure the hook surfaces the server's message through the error
        // line below with the form still filled — one click from retry.
        setRegisterNote('Account created — signing you in…');
        await signIn(email.trim(), password);
      } else {
        // Real email confirmation happens out-of-band — stay in the same
        // panel with the form intact; after confirming, sign-in is one
        // click away with everything still filled in.
        setMode('sign-in');
        setRegisterNote('Account created. Click the confirmation link in your email, then press Sign in — your details are still filled in.');
      }
    } catch (e) {
      // The server's own words: "already exists", "not accepting new
      // accounts", a password rule. All different problems that read
      // differently, so none of them become a generic failure message.
      setRegisterError(String(e));
    } finally {
      setRegistering(false);
    }
  };

  const handleSendLink = async (kind: 'reset' | 'verify') => {
    const to = email.trim();
    setRegisterError('');
    setRegisterNote('');
    if (!to) {
      setRegisterError('Type your email address above first.');
      return;
    }
    setRegistering(true);
    try {
      await sendLink(cfgUrl(), kind, to);
      // "If": the server does not say whether the address has an account.
      setRegisterNote(kind === 'reset'
        ? `If ${to} has an account, an email with a link to choose a new password is on its way.`
        : `If ${to} still needs confirming, a new link is on its way.`);
    } catch (e) {
      setRegisterError(String(e));
    } finally {
      setRegistering(false);
    }
  };

  if (state.status === 'signed-in') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.75)' }}>
          Signed in{state.email ? <> as <span style={{ fontFamily: MONO, color: accent }}>{state.email}</span></> : ''}
        </div>
        <ActionButton label="Sign out" onClick={() => void signOut()} />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460 }}>
      {state.status === 'signed-out' && state.ended && (
        <div role="status" style={{ color: '#fbbf24', fontSize: 11 }}>Your session ended. Sign in again.</div>
      )}
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        {mode === 'register' ? 'Creating an account on' : 'Signing in to'}{' '}
        <span style={{ fontFamily: MONO, color: accent }}>{targetHost}</span>
      </div>
      <div>
        <label htmlFor={`${fieldId}-email`} style={fieldLabelStyle}>Email</label>
        <input
          id={`${fieldId}-email`}
          type="email" value={email} ref={emailRef}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
          spellCheck={false}
          autoComplete="username"
          style={fieldInputStyle}
        />
      </div>
      <div>
        <label htmlFor={`${fieldId}-password`} style={fieldLabelStyle}>Password</label>
        <input
          id={`${fieldId}-password`}
          type="password" value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            if (mode === 'register') void handleRegister(); else handleSignIn();
          }}
          style={fieldInputStyle}
        />
        {mode === 'register' && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
            At least 8 characters.
          </div>
        )}
      </div>
      {mode === 'register' && mail && !hasInvite && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          We’ll email you a link to confirm the address.{' '}
          <button
            type="button" onClick={() => setHasInvite(true)}
            style={{ background: 'transparent', border: 'none', padding: 0, font: 'inherit', color: 'rgba(255,255,255,0.7)', textDecoration: 'underline', cursor: 'pointer' }}
          >I have an invite code</button>
        </div>
      )}
      {mode === 'register' && (!mail || hasInvite) && (
        <div>
          <label htmlFor={`${fieldId}-invite`} style={fieldLabelStyle}>Invite code</label>
          <input
            id={`${fieldId}-invite`}
            value={invite}
            onChange={(e) => setInvite(e.target.value)}
            placeholder="XXXX-XXXX-XXXX"
            disabled={busy}
            spellCheck={false}
            autoCapitalize="characters"
            style={{ ...fieldInputStyle, fontFamily: MONO, letterSpacing: '0.06em' }}
          />
          {/* "Leave it blank" only works on a server that can send mail. */}
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
            {mail
              ? 'A code gets you in straight away, without a confirmation email.'
              : mail === false
                ? 'This marketplace is invite-only for now. You need a code to join.'
                : 'A code gets you in straight away. Without one you need to confirm your email address first.'}
          </div>
        </div>
      )}
      {/* On failure, the server's own message (wrong password vs. unverified
         vs. unreachable server are different problems and read differently
         here) — never a generic "sign-in failed". See login_status_message
         in marketplace.rs. */}
      {state.status === 'error' && (
        <div style={{ color: '#fb7185', fontSize: 11 }}>
          {state.message}
          {state.message.includes('not verified') && (
            <button
              disabled={busy}
              onClick={() => void handleSendLink('verify')}
              style={{
                background: 'transparent', border: 'none', padding: 0, marginLeft: 8, cursor: 'pointer',
                fontSize: 11, color: 'rgba(255,255,255,0.7)', textDecoration: 'underline',
              }}
            >
              Send the link again
            </button>
          )}
        </div>
      )}
      {registerError && (
        <div style={{ color: '#fb7185', fontSize: 11 }}>{registerError}</div>
      )}
      {registerNote && (
        <div style={{ color: '#7cf5d4', fontSize: 11 }}>{registerNote}</div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        {mode === 'sign-in' ? (
          <ActionButton
            label={state.status === 'signing-in' ? 'Signing in…' : 'Sign in'}
            onClick={handleSignIn}
            accent={canSubmit ? accent : undefined}
          />
        ) : (
          <ActionButton
            label={registering ? 'Creating…' : 'Create account'}
            onClick={() => { void handleRegister(); }}
            accent={canSubmit ? accent : undefined}
          />
        )}
        <button
          onClick={() => {
            setMode(mode === 'sign-in' ? 'register' : 'sign-in');
            setRegisterError('');
            setRegisterNote('');
          }}
          style={{
            background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
            fontSize: 11, color: 'var(--text-muted)', textDecoration: 'underline',
          }}
        >
          {mode === 'sign-in' ? 'Create an account' : 'I already have an account'}
        </button>
        {mode === 'sign-in' && (
          <button
            disabled={busy}
            onClick={() => void handleSendLink('reset')}
            style={{
              background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
              fontSize: 11, color: 'var(--text-muted)', textDecoration: 'underline',
            }}
          >
            Forgot password?
          </button>
        )}
      </div>
    </div>
  );
}
