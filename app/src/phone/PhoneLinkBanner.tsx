// Small status pill shown on the phone while the link to the PC is down.
import { useEffect, useState } from 'react';
import { onPhoneLinkState, phoneConfig, phoneLinkState, type PhoneLinkState } from './env';

const TEXT: Record<PhoneLinkState, string | null> = {
  connecting: 'Connecting to your PC…',
  ready: null,
  offline: 'PC unreachable — retrying',
  unpaired: 'This phone was removed on the PC. Pair again from the Hub Remote menu.',
};

export function PhoneLinkBanner() {
  const [state, setState] = useState<PhoneLinkState>(phoneLinkState());
  useEffect(() => onPhoneLinkState(setState), []);
  const text = TEXT[state];
  if (!text) return null;
  const hub = phoneConfig()?.hubName;
  return (
    <div role="status" style={{
      position: 'fixed', left: '50%', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 40px)',
      transform: 'translateX(-50%)', zIndex: 5000, maxWidth: '90vw',
      padding: '8px 14px', borderRadius: 999, fontSize: 12, fontWeight: 600,
      background: state === 'unpaired' ? 'rgba(127,29,29,0.92)' : 'rgba(20,20,24,0.92)',
      border: '1px solid rgba(255,255,255,0.12)', color: 'rgba(255,255,255,0.9)',
      boxShadow: '0 6px 24px rgba(0,0,0,0.45)', textAlign: 'center',
    }}>
      {text}{hub && state !== 'unpaired' ? ` (${hub})` : ''}
    </div>
  );
}
