/** Background services inside the app that have stopped (supervise.rs). They
 *  restart themselves; only one that has given up is worth telling anybody. */

/** Mirrors `WorkerDown` in src-tauri/src/supervise.rs. */
export interface WorkerDown { name: string; restarting: boolean }

const LABELS: Record<string, string> = {
  audio: 'Audio analysis', 'audio-capture': 'Audio capture', claude: 'Claude sessions', discord: 'Discord',
  'discord-voice': 'Discord voice', lyrics: 'Lyrics', mixer: 'Audio mixer', 'nowplaying-poll': 'Now playing',
  power: 'Game mode and battery', spotify: 'Spotify', sysmon: 'System monitor', weather: 'Weather',
  'tiles-watcher': 'Installed tiles', 'visualizers-watcher': 'Installed visualizers',
};
export const workerLabel = (name: string) => LABELS[name] ?? 'A background task';

let stopped: string[] = [];
const listeners = new Set<() => void>();
export const workerHealth = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  getSnapshot: () => stopped,
  down({ name, restarting }: WorkerDown) {
    const label = workerLabel(name);
    if (restarting || stopped.includes(label)) return;
    stopped = [...stopped, label];
    for (const l of listeners) l();
  },
};
