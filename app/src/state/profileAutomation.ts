import { UI_SCALE_MAX, UI_SCALE_MIN } from './uiScale';
export interface ProfileRule { app: string; profileId: string }
export interface DisplayProfile { display: string; profileId: string; uiScale: number }
/** What happens once the app that caused a switch is no longer in front. */
export type AutomationFallback = 'stay' | 'previous' | `profile:${string}`;
/** `fallback` is missing from settings saved before 0.9.24, and must stay out
 *  of the defaults: they are merged into those settings on load, which would
 *  hide that the user set up their rules when a switch was permanent. */
export interface ProfileAutomation { enabled: boolean; rules: ProfileRule[]; displays: DisplayProfile[]; fallback?: AutomationFallback }
export const DEFAULT_AUTOMATION: ProfileAutomation = { enabled: false, rules: [], displays: [] };
export function parseAutomation(raw: unknown): ProfileAutomation {
  const value = raw as Partial<ProfileAutomation> | null;
  const inUse = value?.enabled === true || (Array.isArray(value?.rules) && value.rules.length > 0);
  const saved: unknown = value?.fallback;
  return {
    fallback: saved === 'stay' || saved === 'previous' || (typeof saved === 'string' && saved.startsWith('profile:'))
      ? saved as AutomationFallback : inUse ? 'stay' : 'previous',
    enabled: value?.enabled === true,
    rules: Array.isArray(value?.rules) ? value.rules.filter(r => r && typeof r.app === 'string' && r.app.trim() && typeof r.profileId === 'string').slice(0, 50) : [],
    displays: Array.isArray(value?.displays) ? value.displays.filter(r => r && typeof r.display === 'string' && typeof r.profileId === 'string' && Number.isFinite(r.uiScale) && r.uiScale >= UI_SCALE_MIN && r.uiScale <= UI_SCALE_MAX).slice(0, 20) : [],
  };
}
export const normalizeApp = (app: string) => app.trim().toLowerCase().replace(/\.exe$/, '');
/** In front without meaning that the user left their app: the hub itself
 *  (clicking a tile mid-game), and the Start menu, search and lock screens. */
const NEUTRAL_APPS = new Set([
  'second-monitor-hub', 'second-monitor hub', 'com.secondmonitor.hub', 'startmenuexperiencehost', 'searchhost', 'searchapp',
  'shellexperiencehost', 'lockapp', 'logonui', 'com.apple.dock', 'com.apple.loginwindow', 'com.apple.spotlight',
]);
export const isNeutralApp = (app: string) => !app || NEUTRAL_APPS.has(normalizeApp(app));
/** The profile to go back to, or null to stay. */
export function fallbackProfile(fallback: AutomationFallback | undefined, previous: string, profileIds: string[]): string | null {
  const id = fallback === 'previous' ? previous : fallback?.startsWith('profile:') ? fallback.slice('profile:'.length) : null;
  return id !== null && profileIds.includes(id) ? id : null;
}
export class StableProfileMatch {
  constructor(private readonly stableMs = 4000) {}
  private candidate = '';
  private since = 0;
  reset() { this.candidate = ''; this.since = 0; }
  update(candidate: string | null, now: number): string | null {
    if (!candidate) { this.reset(); return null; }
    if (candidate !== this.candidate) { this.candidate = candidate; this.since = now; return null; }
    return now - this.since >= this.stableMs ? candidate : null;
  }
}
/** `app` is every name the front app goes by: its executable or display name,
 *  and on macOS its bundle identifier too. A rule may hold any of them. */
export function matchingProfile(rules: ProfileRule[], app: string | string[], profileIds: string[]): string | null {
  const names = [app].flat().filter(Boolean).map(normalizeApp);
  return rules.find(r => names.includes(normalizeApp(r.app)) && profileIds.includes(r.profileId))?.profileId ?? null;
}
