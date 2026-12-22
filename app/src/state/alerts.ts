// The one place any part of the app says "look over here". Sources raise
// alerts; components/AlertLayer.tsx, mounted once in App, shows them whatever
// profile or tiles are on screen.

export type AlertSource = 'todo' | 'pomodoro';

export interface AlertAction { label: string; run: () => void }

export interface AlertInput {
  /** Identity: raising a key that is already up does nothing. */
  key: string;
  source: AlertSource;
  /** Small line above the title: what kind of alert this is. */
  label: string;
  title: string;
  /** Stands in for title and body in streamer mode. Set it whenever the title
   *  holds something the user typed. */
  privateTitle?: string;
  body?: string;
  /** Defaults to the accent. */
  color?: string;
  /** First one is the primary. Dismiss is always added. */
  actions: AlertAction[];
  /** The user dismissed it, or it was on a visible screen long enough. */
  onSeen?: () => void;
}

export interface HubAlert extends AlertInput { seq: number }

let alerts: readonly HubAlert[] = [];
let nextSeq = 1;
const listeners = new Set<() => void>();

function set(next: readonly HubAlert[]): void {
  alerts = next;
  for (const l of listeners) l();
}

/** Oldest first. The same array until something changes. */
export function readAlerts(): readonly HubAlert[] {
  return alerts;
}

export function subscribeAlerts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** False when that key is already up. */
export function raiseAlert(input: AlertInput): boolean {
  if (alerts.some((a) => a.key === input.key)) return false;
  set([...alerts, { ...input, seq: nextSeq++ }]);
  return true;
}

export function dismissAlert(key: string): void {
  if (alerts.some((a) => a.key === key)) set(alerts.filter((a) => a.key !== key));
}

/** Drop this source's alerts whose reason is gone (todo deleted, timer reset). */
export function retainAlerts(source: AlertSource, keys: ReadonlySet<string>): void {
  const kept = alerts.filter((a) => a.source !== source || keys.has(a.key));
  if (kept.length !== alerts.length) set(kept);
}
