// Keeps an open hub page connected when the phone changes networks: finds
// another address of the same PC, moves the page's link there, and once that
// works loads the page itself from it. Pure apart from what it is given.

/** Tailscale hands out 100.64.0.0/10. */
export function isTailscale(host: string): boolean {
  const m = /^100\.(\d{1,3})\./.exec(host);
  return !!m && +m[1]! >= 64 && +m[1]! <= 127;
}

export interface FollowDeps {
  /** Every saved address of this PC, best first. */
  hosts: () => string[];
  /** The best of these where this PC proves who it is, or null. */
  find: (hosts: string[]) => Promise<string | null>;
  /** Reconnect the open page to this address without reloading it. */
  move: (host: string) => void;
  /** Load the page from this address. Loses anything not yet saved. */
  load: (host: string) => void;
  /** False while the app is in the background. */
  active: () => boolean;
}

/** The page retries its own address first; a blip should not start a search. */
const GRACE_MS = 4000;
const RETRY_MS = 8000;
/** After reconnecting, time for the page to send what it was waiting to save. */
const SETTLE_MS = 1500;

export class LinkFollower {
  /** Where the page was loaded from, and where its link points. */
  private page: string;
  private target: string;
  private up = false;
  private editing = false;
  private unsaved = false;
  /** The PC replaced the layout this page has; nothing in it is worth keeping. */
  private replaced = false;
  private searching = false;
  private stopped = false;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: string, private readonly deps: FollowDeps) {
    this.page = host;
    this.target = host;
  }

  stop(): void {
    this.stopped = true;
    this.clear();
  }

  /** The page reported its link state. */
  link(state: string): void {
    if (this.stopped) return;
    this.up = state === 'ready';
    this.settle(); // also calls off a load over a link that is gone again
    if (this.up) this.stopSearch();
    else if (state === 'offline') this.searchIn(GRACE_MS);
    else if (state === 'unpaired') this.stop();
  }

  /** The layout is being edited: a reload now would throw the work away. */
  setEditing(on: boolean): void {
    this.editing = on;
    this.settle();
  }

  /** The page has changes the PC has not confirmed: they only exist there. */
  setUnsaved(on: boolean): void {
    this.unsaved = on;
    this.settle();
  }

  /** The page's layout was replaced on the PC and it cannot reload itself,
   *  because it came from an address that may not work any more. */
  layoutReplaced(): void {
    this.replaced = true;
    this.settle();
  }

  /** The app came back to the front. Being on Tailscale while the home network
   *  also works is slower, so this is the one moment to go back; doing it any
   *  time would hop back and forth at the edge of the Wi-Fi. */
  async foreground(): Promise<void> {
    if (this.stopped) return;
    if (!this.up) {
      if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; await this.search(); }
      return;
    }
    if (!isTailscale(this.target) || this.editing) return;
    const host = await this.deps.find(this.deps.hosts().filter((h) => !isTailscale(h)));
    if (host && this.up && !this.editing && !this.stopped) this.moveTo(host);
  }

  private clear(): void {
    this.stopSearch();
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
  }

  private stopSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
  }

  private searchIn(ms: number): void {
    if (this.stopped || this.up || this.searching || this.searchTimer) return;
    this.searchTimer = setTimeout(() => { this.searchTimer = null; void this.search(); }, ms);
  }

  private async search(): Promise<void> {
    if (this.stopped || this.up || this.searching) return;
    if (this.deps.active()) {
      this.searching = true;
      const host = await this.deps.find(this.deps.hosts()).catch(() => null);
      this.searching = false;
      if (this.stopped || this.up) return;
      if (host) this.moveTo(host);
    }
    this.searchIn(RETRY_MS);
  }

  private moveTo(host: string): void {
    if (host === this.target) return;
    this.target = host;
    this.deps.move(host);
  }

  private settle(): void {
    if (this.loadTimer) { clearTimeout(this.loadTimer); this.loadTimer = null; }
    if (this.stopped || !this.up || this.target === this.page) return;
    if ((this.editing || this.unsaved) && !this.replaced) return;
    this.loadTimer = setTimeout(() => {
      this.loadTimer = null;
      this.page = this.target;
      this.up = this.editing = this.unsaved = this.replaced = false; // until the new page reports in
      this.deps.load(this.page);
    }, SETTLE_MS);
  }
}
