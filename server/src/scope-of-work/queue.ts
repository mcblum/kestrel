// Kestrel starts queued parts itself (the Scope of Work; shared/scope-of-work.ts). One background pass (the one runner,
// background/runner.ts) looks at every scope whose orchestrator runs on this computer and has parts queued, in order,
// and asks each to start through `delegate`'s own start (Delegation.startQueued), every check run again then. It runs
// soon after any change of the workspace (a guest's turn ended: it handed back), of the scopes, or of a design card
// (its "Looks right"), so whatever cleared, the next part starts. Never on a timer.
//
// - In the shared worktree one part writes at a time: the first queued shared part that still waits stops the shared
//   queue there, so order is kept. A part in a worktree of its own waits only on the design gate and does not wait
//   for the shared ones.
// - Started: the part leaves the queue only once its child exists (Delegation records that with the child's role).
// - Refused: the part stays queued, its row says why, and the orchestrator is told once (a message it hears as a
//   report); news is `notificationsOf`'s, from the problem on the book. It is tried again only when the user or the
//   orchestrator moves or restores it, or the problem is cleared.
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import { cannotStartTold, type QueuedPart, type ScopeData } from '@kestrel/agent-contract/shared/scope-of-work';
import type { ClaimFrom, ScopeBook } from './book.ts';

export interface ScopeQueueDeps {
  book: Pick<ScopeBook, 'view' | 'claimNext' | 'release' | 'problem' | 'designWait' | 'onChange'>;
  /** Whether an orchestrator session runs on this computer, is not archived and can start parts now. */
  isHere(sessionId: string): Promise<boolean>;
  start(sessionId: string, part: QueuedPart): Promise<{ started: string } | { waiting: string } | { refused: string }>;
  /** The design a part waiting on the gate waits for now, or null when the gate no longer holds. */
  designHold(sessionId: string): Promise<string | null>;
  /** Tell the orchestrator something once, as a report it hears. */
  tell(sessionId: string, text: string): Promise<void>;
  now?(): number;
  registry: Background | null;
  settleMs?: number;
}

export class ScopeQueue {
  private readonly runner: Runner<void>;
  private readonly off: () => void;
  /** Whether any scope holds a queued part: with none, a change elsewhere asks for no pass at all. */
  private queued = true;

  constructor(private readonly deps: ScopeQueueDeps) {
    this.runner = new Runner<void>({ name: 'scope-queue', failure: 'could not start a queued part', pass: () => this.pass(), registry: deps.registry });
    this.off = deps.book.onChange(() => {
      this.queued = true;
      this.runner.later(this.deps.settleMs ?? 200);
    });
  }

  /** Something may have cleared (a turn ended, a design was signed off): look again shortly, a burst being one pass. */
  soon(): void {
    if (this.queued) this.runner.later(this.deps.settleMs ?? 200);
  }

  run(): Promise<void> {
    return this.runner.run();
  }

  settled(): Promise<void> {
    return this.runner.settled();
  }

  close(): void {
    this.off();
  }

  private async pass(): Promise<void> {
    const { scopes } = await this.deps.book.view();
    this.queued = scopes.some((s) => s.queued.length > 0);
    for (const scope of scopes) {
      if (scope.queued.length === 0 || !(await this.deps.isHere(scope.sessionId))) continue;
      await this.scope(scope);
    }
  }

  /**
   * One scope's queue. The pass's snapshot only says which scopes have something queued: each part is picked from the
   * book as it is at that moment and claimed in the same change (`ScopeBook.claimNext`), because a start awaits (a
   * commit, a worktree, a session) and the user may remove or reorder what is behind it meanwhile. A part removed is
   * never started; a part moved is started in the order it has now; and a removal or a move of the part being started
   * is refused until the start is over.
   */
  private async scope(scope: ScopeData): Promise<void> {
    const id = scope.sessionId;
    let from: ClaimFrom = { looked: [], sharedBlocked: false };
    let design: string | null | undefined;
    for (;;) {
      // Picked and claimed in one change of the book, so a move or removal meanwhile is either honoured or refused.
      const pick = await this.deps.book.claimNext(id, from);
      from = pick;
      const part = pick.part;
      if (!part) return;
      let result: Awaited<ReturnType<ScopeQueueDeps['start']>>;
      try {
        result = await this.deps.start(id, part);
      } finally {
        this.deps.book.release(part.id);
      }
      // One writer at a time: the next shared part waits for this one, whatever its row says yet.
      if (part.worktree !== 'own') from = { ...from, sharedBlocked: true };
      if ('started' in result) continue;
      if ('waiting' in result) {
        // What it waits for, as its row says it: the design whose "Looks right" holds it, or nothing.
        design ??= await this.deps.designHold(id);
        if ((part.design ?? null) !== design) await this.deps.book.designWait(id, part.id, design);
        continue;
      }
      await this.deps.book.problem(id, part.id, { reason: result.refused, at: this.deps.now?.() ?? Date.now() });
      await this.deps.tell(id, cannotStartTold(part.title, part.id, result.refused));
    }
  }
}
