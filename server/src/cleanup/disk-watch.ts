// Low disk (worker-nodes.md 17.4): how much is free where Kestrel keeps its worktrees, looked at when a turn starts or
// ends, when a worktree is made, and every five minutes while a turn runs; never otherwise on a timer. One `statfs`.
//
// The level is `diskLevelOf` (shared/disk-space.ts). When it rises, the notice the `disk` notification is made from
// changes its key, so `notificationsOf` tells it once per rise; at urgent the clean-up pass runs at once, whatever the
// idle age, and the notice says what it freed or why it could not. Whoever publishes the level (the node's offers record)
// is told of every change.
import { diskLevelOf, diskRose, DISK_CHECK_MS, type DiskLevel, type DiskNotice } from '@kestrel/agent-contract/shared/disk-space';
import { realTimers, type Timers } from '../background/runner.ts';
import type { CleanupOutcome } from './auto.ts';

export interface DiskWatchDeps {
  /** Free bytes where the worktrees are; null when it cannot be measured. */
  freeBytes(): number | null;
  /** This computer's name, for the notification. */
  machine(): string;
  /** Whether a turn runs now: the five-minute look runs only then. */
  running(): boolean;
  /** The clean-up pass at once, whatever the idle age, until the disk is above the warn line. */
  urgent(): Promise<CleanupOutcome>;
  /** The notice to show, or null when the disk is fine (Workspace.setDisk). */
  publish(notice: DiskNotice | null): void;
  timers?: Timers;
}

/** What the clean-up did about a low disk, in the user's words. */
export function cleanupWords(outcome: CleanupOutcome | null, sizeOf: (bytes: number) => string): string {
  if (!outcome) return '';
  const fetched = outcome.artifacts?.versions
    ? `Kestrel freed ${sizeOf(outcome.artifacts.bytes)} of artifact files that are also on Kestrel Connect; they download again when opened. `
    : '';
  if (fetched && !outcome.off && !outcome.removed.length && !outcome.kept.length && !outcome.failed.length) return fetched.trimEnd();
  return fetched + worktreeWords(outcome, sizeOf);
}

function worktreeWords(outcome: CleanupOutcome, sizeOf: (bytes: number) => string): string {
  const n = outcome.removed.length;
  if (outcome.off && n === 0) return 'Kestrel does not remove worktrees by itself on this computer (Settings → Git).';
  if (n > 0) return `Kestrel removed ${n === 1 ? '1 worktree' : `${n} worktrees`} whose work is safe elsewhere${outcome.freedBytes ? ` and freed ${sizeOf(outcome.freedBytes)}` : ''}.`;
  if (outcome.kept.length > 0) return `No worktree could be removed: ${outcome.kept.length === 1 ? '1 holds' : `${outcome.kept.length} hold`} work that lives nowhere else.`;
  return 'No worktree could be removed: none is safe to remove.';
}

export class DiskWatch {
  private level: DiskLevel = 'ok';
  private rises = 0;
  private free: number | null = null;
  private tick: unknown = null;
  private readonly timers: Timers;
  private readonly listeners = new Set<() => void>();
  private checking: Promise<void> | null = null;
  private closed = false;

  constructor(private readonly deps: DiskWatchDeps, private readonly sizeOf: (bytes: number) => string) {
    this.timers = deps.timers ?? realTimers;
  }

  /** The level as last looked at. */
  current(): { level: DiskLevel; freeBytes: number | null } {
    return { level: this.level, freeBytes: this.free };
  }

  /** Told when the level changes (the offers record is written again). */
  onLevelChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A turn started or ended, or a worktree was made: one look, and the five-minute look armed while a turn runs. */
  check(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.arm();
    this.checking ??= this.look().finally(() => (this.checking = null));
    return this.checking;
  }

  private arm(): void {
    if (this.tick !== null || !this.deps.running()) return;
    this.tick = this.timers.set(() => {
      this.tick = null;
      if (this.deps.running()) void this.check();
    }, DISK_CHECK_MS);
  }

  private async look(): Promise<void> {
    let free: number | null;
    try {
      free = this.deps.freeBytes();
    } catch {
      free = null;
    }
    this.free = free;
    const level = diskLevelOf(free);
    const before = this.level;
    if (level === before) return;
    this.level = level;
    if (diskRose(before, level)) this.rises += 1;
    for (const listener of this.listeners) listener();
    if (level === 'ok') return this.deps.publish(null);
    const outcome = level === 'urgent' ? await this.deps.urgent().catch(() => null) : null;
    // What the pass freed counts: look again so the notice says what is free now.
    if (outcome?.removed.length || outcome?.artifacts?.versions) this.free = this.safeFree() ?? this.free;
    this.deps.publish({ key: `${this.rises}`, machine: this.deps.machine(), level, freeBytes: this.free ?? 0, cleanup: cleanupWords(outcome, this.sizeOf) });
  }

  private safeFree(): number | null {
    try {
      return this.deps.freeBytes();
    } catch {
      return null;
    }
  }

  close(): void {
    this.closed = true;
    if (this.tick !== null) this.timers.clear(this.tick);
    this.tick = null;
  }
}
