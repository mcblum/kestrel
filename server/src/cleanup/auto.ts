// Worktrees removed by themselves when their work is safe elsewhere (worker-nodes.md 17.2). One background pass through
// the runner: what goes is decided by one pure step (`autoRemovalOf` in shared/stale-worktrees.ts) over facts the
// runtime gathers, and each removal is the runtime's own discard with the local branch kept, so nothing here deletes a
// folder. Whether this computer removes at all is the account's switch for its kind (shared/account-cleanup.ts).
//
// Asked for when a session is archived, marked complete or ends a turn (`soon`), at start, every six hours (idle needs a
// clock), at once when the disk is low (`now` with `ignoreIdle` and `untilFree`), and by `kestrel node cleanup`.
import { autoRemovalOn, type AutoRemoval } from '@kestrel/settings';
import { DISK_WARN_BYTES } from '@kestrel/agent-contract/computers';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { autoRemovalOf, type AutoFacts, type AutoRemovalPlan } from '@kestrel/agent-contract/delegation';
import type { Background } from '../background/registry.ts';
import { realTimers, Runner, type Timers } from '../background/runner.ts';

/** How long after a change the pass runs, so a burst of changes is one pass. */
export const AUTO_SETTLE_MS = 30_000;
/** How often the pass runs with nothing else asking (idle needs a clock). */
export const AUTO_EVERY_MS = 6 * 60 * 60 * 1000;

export interface AutoCleanupDeps {
  kind: KestrelKind;
  auto(): Promise<AutoRemoval>;
  /** This computer's worktrees that might go (not working, on disk, its own), with what git says of each. */
  facts(opts: { idleDays: number; ignoreIdle: boolean }): Promise<AutoFacts[]>;
  /** Removes one session's worktree, keeping its branch, and tells the session; throws with the reason when it cannot. */
  remove(sessionId: string): Promise<void>;
  /** Free bytes where the worktrees are; null when it cannot be measured. */
  freeBytes(): number | null;
  now(): number;
  log?(line: string): void;
  registry: Background | null;
  timers?: Timers;
}

/** How one pass is asked for. */
export interface CleanupAsk {
  /** Every safe worktree goes, whatever its idle age (low disk, `--all-safe`). */
  ignoreIdle: boolean;
  /** Runs even where the switch for this computer's kind is off (the person at the node asked). */
  force: boolean;
  /** Stops once the disk is above the warn line (low disk). */
  untilFree: boolean;
  /** Decides and removes nothing (`kestrel node cleanup` without `--yes`). */
  dryRun?: boolean;
}

/** What a pass did, or (a dry run) would do. */
export interface CleanupOutcome {
  /** The switch for this computer's kind is off and nobody forced it: only what the user asked for was looked at (`askedOnly`). */
  off: boolean;
  removed: string[];
  kept: AutoRemovalPlan['kept'];
  failed: { sessionId: string; reason: string }[];
  /** What the disk gained, when it could be measured before and after. */
  freedBytes: number | null;
  /** Artifact versions whose local pieces were dropped first because Kestrel Connect holds them (low disk only). */
  artifacts?: { versions: number; bytes: number };
}

const NOTHING: CleanupOutcome = { off: false, removed: [], kept: [], failed: [], freedBytes: null };
const ASKED: CleanupAsk = { ignoreIdle: false, force: false, untilFree: false };
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class AutoCleanup {
  private readonly runner: Runner<CleanupAsk>;
  private readonly timers: Timers;
  private last: CleanupOutcome = NOTHING;
  private tick: unknown = null;
  private closed = false;

  constructor(private readonly deps: AutoCleanupDeps) {
    this.timers = deps.timers ?? realTimers;
    this.runner = new Runner<CleanupAsk>({
      name: 'auto-cleanup',
      failure: 'could not remove worktrees by itself',
      pass: async (ask) => void (this.last = await this.pass(ask)),
      merge: (a, b) => ({ ignoreIdle: a.ignoreIdle || b.ignoreIdle, force: a.force || b.force, untilFree: a.untilFree || b.untilFree }),
      registry: deps.registry,
      timers: this.timers,
    });
  }

  /** At start: a pass soon, then one every six hours. */
  start(): void {
    this.soon();
    this.every();
  }

  private every(): void {
    if (this.closed) return;
    this.tick = this.timers.set(() => {
      // Not work owed: a test waiting for quiet does not wait six hours for it.
      this.runner.later(0, ASKED, { retry: true });
      this.every();
    }, AUTO_EVERY_MS);
  }

  /** Something changed (an archive, a completion, a turn's end): a pass after the settle time. */
  soon(): void {
    this.runner.later(AUTO_SETTLE_MS, ASKED);
  }

  /** A pass now, and what it did. A dry run decides without the runner and removes nothing. */
  async now(ask: CleanupAsk): Promise<CleanupOutcome> {
    if (ask.dryRun) return this.pass(ask);
    await this.runner.run(ask);
    return this.last;
  }

  private async pass(ask: CleanupAsk): Promise<CleanupOutcome> {
    const auto = await this.deps.auto();
    // With this computer's switch off, what the user asked for still goes (a Complete, an Archive, a merge clean-up's
    // removal), and a low disk takes nothing (Matt, 2026-12-20). Idle days have their own switch, on every computer (Matt, 2026-12-28).
    const off = !ask.force && !autoRemovalOn(auto, this.deps.kind);
    const ignoreIdle = ask.ignoreIdle && !off;
    const facts = await this.deps.facts({ idleDays: auto.idleDays, ignoreIdle });
    const plan = autoRemovalOf(facts, auto.idleDays, this.deps.now(), { ignoreIdle, askedOnly: off, idle: ask.force || auto.idle });
    if (ask.dryRun) return { ...NOTHING, off, removed: plan.remove, kept: plan.kept };
    const before = this.deps.freeBytes();
    const removed: string[] = [];
    const failed: CleanupOutcome['failed'] = [];
    for (const sessionId of plan.remove) {
      if (ask.untilFree && (this.deps.freeBytes() ?? 0) >= DISK_WARN_BYTES) break;
      try {
        await this.deps.remove(sessionId);
        removed.push(sessionId);
      } catch (error) {
        failed.push({ sessionId, reason: message(error) });
      }
    }
    const after = this.deps.freeBytes();
    const outcome: CleanupOutcome = { off, removed, kept: plan.kept, failed, freedBytes: before !== null && after !== null ? Math.max(0, after - before) : null };
    this.logOutcome(outcome);
    return outcome;
  }

  private logOutcome(o: CleanupOutcome): void {
    const log = this.deps.log ?? ((line: string) => console.error(line));
    if (o.removed.length > 0) log(`[kestrel] removed ${o.removed.length} worktree(s) whose work is safe elsewhere`);
    for (const k of o.kept) log(`[kestrel] kept the worktree of ${k.sessionId}: ${k.why}`);
    for (const f of o.failed) log(`[kestrel] could not remove the worktree of ${f.sessionId}: ${f.reason}`);
  }

  /** Resolves when nothing is running or waiting. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.tick !== null) this.timers.clear(this.tick);
    await this.runner.close();
  }
}
