// Opens something to read (a headline, an article) where the person is: the
// system browser on this PC, or the phone's own browser when they tapped it on
// their phone. Actions meant for the PC (Stream Deck links, an install page)
// call appActions.openUrl instead.
import { appActions } from '../state/tauri';
import { isPhone } from './env';

export interface LinkTarget {
  phone: boolean;
  /** The shell turns any navigation away from the hub into an external open. */
  navigate: (url: string) => void;
  openOnPc: (url: string) => Promise<unknown>;
}

const here: LinkTarget = {
  phone: isPhone,
  navigate: (url) => { window.location.href = url; },
  openOnPc: appActions.openUrl,
};

export function openLink(url: string, target: LinkTarget = here): void {
  if (!target.phone) {
    void target.openOnPc(url).catch(() => { /* logged by invokeRpc */ });
    return;
  }
  // Links come from remote feeds; a script URL would run inside the hub page.
  if (/^https?:\/\//i.test(url)) target.navigate(url);
}
