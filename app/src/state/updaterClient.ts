// ─────────────────────────────────────────────────────────────────────────────
// The one effectful update-check path, shared by the passive UpdateToast and
// the Settings "Check for updates" row — kept out of updater.ts on purpose:
// that module is pure (node-testable), this one talks to the tauri plugins.
//
// A check NEVER downloads anything. The returned `download` closure is the
// only thing that does, and only when the user invokes it; `install` then
// applies what was downloaded and restarts.
// ─────────────────────────────────────────────────────────────────────────────

import { downloadPercent } from './updater';
import { announceUpdateInstall } from './recovery';
import { flushTweaks } from './useTweaks';

export interface AvailableUpdate {
  version: string;
  notes: string | null;
  /** Reports whole percents, or null when the total size is unknown. */
  download: (onProgress: (percent: number | null) => void) => Promise<void>;
  install: () => Promise<void>;
}

export type UpdateCheckResult =
  | ({ kind: 'update' } & AvailableUpdate)
  | { kind: 'current'; version: string }
  | { kind: 'error'; message: string };

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  try {
    const [{ check }, { getVersion }] = await Promise.all([
      import('@tauri-apps/plugin-updater'),
      import('@tauri-apps/api/app'),
    ]);
    const [update, currentVersion] = await Promise.all([check(), getVersion()]);
    if (!update || update.version === currentVersion) {
      return { kind: 'current', version: currentVersion };
    }
    return {
      kind: 'update',
      version: update.version,
      notes: update.body ?? null,
      download: async (onProgress) => {
        let total: number | undefined;
        let received = 0;
        await update.download((e) => {
          if (e.event === 'Started') total = e.data.contentLength;
          else if (e.event === 'Progress') received += e.data.chunkLength;
          onProgress(downloadPercent(received, total));
        });
      },
      install: async () => {
        // On Windows install() hands over to the installer and exits this
        // process, so a settings change still in its save delay would be lost.
        await flushTweaks();
        // Same for the window's place. Never a reason not to update.
        await import('@tauri-apps/api/core').then(({ invoke }) => invoke('prepare_restart'))
          .catch((e) => console.warn('window place not saved before the update:', e));
        await announceUpdateInstall(true);
        try {
          await update.install();
        } catch (e) {
          await announceUpdateInstall(false);
          throw e;
        }
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
      },
    };
  } catch (e) {
    return { kind: 'error', message: String(e instanceof Error ? e.message : e) };
  }
}
