// How low the disk is where Kestrel keeps its worktrees (worker-nodes.md 17.4; Matt, 2026-12-11: "warn under 20 GB free,
// urgent under 5 GB"). One rule says the level and one sentence words it, for `kestrel node status`, a node's page, the
// `disk` notification and the clean-up's log. Pure and browser-safe.
import { sizeText } from './node-host.ts';

export type DiskLevel = 'ok' | 'warn' | 'urgent';

const GB = 1024 ** 3;
/** Below this much free, the disk is low. */
export const DISK_WARN_BYTES = 20 * GB;
/** Below this much free, Kestrel removes safe worktrees at once, whatever their idle age. */
export const DISK_URGENT_BYTES = 5 * GB;

/** How often the disk is looked at while a turn runs (a test run fills a disk mid-turn). */
export const DISK_CHECK_MS = 5 * 60 * 1000;

const RANK: Readonly<Record<DiskLevel, number>> = { ok: 0, warn: 1, urgent: 2 };

/** The level for this much free disk; ok when it could not be measured (nothing is said about what is not known). */
export function diskLevelOf(freeBytes: number | null): DiskLevel {
  if (freeBytes === null || !Number.isFinite(freeBytes)) return 'ok';
  if (freeBytes < DISK_URGENT_BYTES) return 'urgent';
  return freeBytes < DISK_WARN_BYTES ? 'warn' : 'ok';
}

/** Whether going from `before` to `after` is a rise: what the `disk` notification is said for, once per rise. */
export const diskRose = (before: DiskLevel, after: DiskLevel): boolean => RANK[after] > RANK[before];

export const isDiskLevel = (value: unknown): value is DiskLevel => value === 'ok' || value === 'warn' || value === 'urgent';

/** "Disk low: 4.2 GB free." for warn and urgent; null when the disk is fine or was not measured. */
export function diskLowText(freeBytes: number | null): string | null {
  if (freeBytes === null || diskLevelOf(freeBytes) === 'ok') return null;
  return `Disk low: ${sizeText(freeBytes)} free.`;
}

/**
 * What the `disk` notification is made from (shared/notifications.ts): this computer's low disk, keyed once per rise of
 * its level, so it is told once and never again while the level stays.
 */
export interface DiskNotice {
  key: string;
  /** The computer's name. */
  machine: string;
  level: Exclude<DiskLevel, 'ok'>;
  freeBytes: number;
  /** What the clean-up freed or why it could not, in the user's words; '' when it did not run (warn). */
  cleanup: string;
}

/** The notification's two lines. */
export function diskNoticeLines(notice: DiskNotice): { title: string; body: string } {
  return { title: `${notice.machine}: disk low`, body: [diskLowText(notice.freeBytes) ?? `Disk low: ${sizeText(notice.freeBytes)} free.`, notice.cleanup].filter(Boolean).join(' ') };
}
