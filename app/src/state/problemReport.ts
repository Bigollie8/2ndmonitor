// The text of a problem report. Pure except for the small context slot at the
// bottom. The report is shown in full before the user copies or saves it, and
// nothing in the app sends it anywhere.
import { redactDetail } from './errorReport';
import type { Boot } from './recovery';

/** Where "Open report page" goes. */
export const REPORT_PAGE_URL = 'https://github.com/Bigollie8/2ndmonitor/issues/new';

/** Mirrors `Diagnostics` in src-tauri/src/problem_report.rs. */
export interface Diagnostics {
  appVersion: string;
  os: string;
  webview: string | null;
  gpus: { name: string | null; driverVersion: string | null }[];
  monitors: { width: number; height: number; scale: number }[];
  dumps: number;
  newestDump: string | null;
  log: string;
}

/** What the dashboard was showing. Types and counts only: no names, notes,
 *  to-dos, places or tile settings. */
export interface ReportContext {
  perfMode: string;
  vizMode: string;
  glass: boolean;
  uiScale: number;
  window: string;
  tiles: Record<string, number>;
}

const SECRET_NAME = '[\\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization|client[_-]?id)[\\w-]*';

/** On top of redactDetail (URL queries, home folders): the log also holds
 *  native error text, which nothing has cleaned yet, and reports are public. */
export function scrub(text: string): string {
  return redactDetail(text)
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/g, '$1 (removed)')
    .replace(/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, '(removed)')
    .replace(new RegExp(`(\\b${SECRET_NAME}["']?\\s*[:=]\\s*)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s,;"'}]+)`, 'gi'), (whole, head: string) => {
      const quote = /["']$/.exec(whole)?.[0] ?? '';
      return `${head}${quote}(removed)${quote}`;
    })
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, '(email removed)')
    .replace(/(["']?\b(?:lat|lon|lng|latitude|longitude)\b["']?\s*[:=]\s*)-?\d+(?:\.\d+)?/gi, '$1(removed)')
    .replace(/-?\b\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/g, '(location removed)');
}

export function countTypes(tiles: { type: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { type } of tiles) counts[type] = (counts[type] ?? 0) + 1;
  return counts;
}

export function buildReport(whatHappened: string, pc: Diagnostics | null, boot: Boot, context: ReportContext | null): string {
  const lines: string[] = [];
  if (pc) {
    lines.push(
      `App: ${pc.appVersion}`,
      `System: ${pc.os}`,
      `WebView: ${pc.webview ?? 'unknown'}`,
      `Graphics: ${pc.gpus.filter((g) => g.name).map((g) => `${g.name}${g.driverVersion ? ` (driver ${g.driverVersion})` : ''}`).join('; ') || 'unknown'}`,
      `Displays: ${pc.monitors.map((m) => `${m.width}x${m.height} at ${Math.round(m.scale * 100)}%`).join('; ') || 'unknown'}`,
    );
  }
  lines.push(
    `Last run: ${boot.unclean ? 'did not close properly' : 'closed normally'}`,
    `Safe mode: ${boot.safeMode ? (boot.automatic ? 'on, after repeated crashes' : 'on') : 'off'}`,
  );
  if (pc?.dumps) lines.push(`Crash dumps on this PC: ${pc.dumps}, newest ${pc.newestDump} (not included)`);
  if (context) {
    lines.push(
      `Performance mode: ${context.perfMode}`,
      `Visualizer: ${context.vizMode}`,
      `Glass: ${context.glass ? 'on' : 'off'}`,
      `Window: ${context.window}, interface scale ${context.uiScale}`,
      `Tiles: ${Object.entries(context.tiles).sort(([a], [b]) => a.localeCompare(b)).map(([type, n]) => (n > 1 ? `${type} x${n}` : type)).join(', ') || 'none'}`,
    );
  }
  const log = scrub(pc?.log.trim() || '(empty)').replace(/```/g, "'''");
  return [
    'What happened', whatHappened.trim() || '(nothing written)', '',
    'Details', scrub(lines.join('\n')), '',
    'Crash log, newest lines last', '```', log, '```', '',
  ].join('\n');
}

export async function readDiagnostics(): Promise<Diagnostics> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<Diagnostics>('problem_report_info');
}

/** False when the user cancelled the file picker. */
export async function saveReport(text: string): Promise<boolean> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<boolean>('problem_report_save', { text });
}

// The report can be opened from the panel that replaces a crashed dashboard,
// so the last known context is kept outside React.
let context: ReportContext | null = null;
export const setReportContext = (next: ReportContext): void => { context = next; };
export const reportContext = (): ReportContext | null => context;

export const REPORT_EVENT = 'hub:report-problem';
/** Ask App to open the report, from anywhere under it. */
export const openProblemReport = (): void => { window.dispatchEvent(new Event(REPORT_EVENT)); };
