// Thin wrappers over the Rust side of settings backups and recovery
// (src-tauri/src/tweaks_backup.rs, tweaks.rs). Browser dev has no file to
// protect and a phone keeps its own blob on the PC, so both are no-ops there.
import { isPhone } from '../phone/env';
import { isTauri } from './tauri';

export type BackupReason = 'import' | 'reset' | 'delete' | 'restore';

export interface SettingsBackup {
  id: string;
  createdAt: number;
  /** One of BackupReason, or "daily" / "update" for the automatic ones. */
  reason: string;
  version: string;
  profiles: { name: string; landscape: number; portrait: number }[];
  todos: number;
}

const available = isTauri && !isPhone;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** Copy the saved settings before something replaces them. Rejects when the
 *  copy could not be written; callers decide whether to go on without it. */
export async function createBackup(reason: BackupReason): Promise<void> {
  if (available) await call('tweaks_backup_create', { reason });
}

/** For changes the user has already confirmed or can undo: a failed copy is
 *  worth a warning, not a refusal. */
export function createBackupQuietly(reason: BackupReason): void {
  createBackup(reason).catch((err) => console.warn('settings backup failed:', err));
}

export async function listBackups(): Promise<SettingsBackup[]> {
  return available ? call<SettingsBackup[]>('tweaks_backups_list') : [];
}

export async function readBackup(id: string): Promise<Record<string, unknown>> {
  return call<Record<string, unknown>>('tweaks_backup_read', { id });
}

/** Rename a damaged tweaks.json so a new one can be written. Rust judges the
 *  damage itself unless the file parsed and the app rejected its contents:
 *  then pass `rejects`, which is asked again about the file as it is now, so
 *  one that was repaired by hand in the meantime stays where it is. */
export async function setAsideDamaged(rejects?: (raw: Record<string, unknown>) => boolean): Promise<void> {
  if (!available) return;
  if (rejects) {
    // A failed read is for the command below to judge and report.
    const now = await call<Record<string, unknown> | null>('tweaks_load').catch(() => null);
    if (now && !rejects(now)) throw new Error('The settings file can be read again. Press Retry to load it.');
  }
  await call('tweaks_set_aside_damaged', { rejected: !!rejects });
}

export async function openSettingsFolder(): Promise<void> {
  if (available) await call('tweaks_open_folder');
}

const REASONS: Record<string, string> = {
  daily: 'Automatic',
  update: 'Before an app update',
  import: 'Before an import',
  reset: 'Before a layout reset',
  delete: 'Before deleting a profile',
  restore: 'Before a restore',
};

export const backupReasonLabel = (reason: string): string => REASONS[reason] ?? 'Backup';
