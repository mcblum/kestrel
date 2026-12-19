// Where this computer keeps the Scopes of Work: one book of stamped fields (shared/scope-of-work.ts, field-book.ts),
// the one copy every view reads and every change writes, with or without an account. With one, scopes-sync.ts merges
// every computer's book into it and sends it on. Every change is a pure function of the book; a refusal says why.
import { FieldBook, type FieldBookDb } from '../field-book.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { stampSet, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import {
  bookScopeChanges, checkOutOfScope, OUT_OF_SCOPE_CHANGED, OUT_OF_SCOPE_STALE, sameLines, outField, partStarting, phoneOutOfScopeEdit, ScopeRefusal, scopeOf, scopesOf, withDesignWait, withMoved, withProblem, withQueued, withRemoved, withRestored, withStarted, withChanged,
  roleField, type QueuedPart, type ScopeData, type ScopeHints, type ScopeProblem, type ScopesView,
} from '@kestrel/agent-contract/shared/scope-of-work';

import { outOfScopeRev } from './phone-rev.ts';
import { recordScopeChanges } from './recorded.ts';

export const SCOPES_BOOK_KEY = 'scopes.book';

/** Where a pass through one scope's queue stands: the parts it took a turn at, and whether the shared ones are held. */
export interface ClaimFrom {
  readonly looked: readonly string[];
  readonly sharedBlocked: boolean;
}

/** The part claimed (null: nothing left to start this pass) and where the pass stands after the pick. */
export interface ClaimNext extends ClaimFrom {
  readonly part: QueuedPart | null;
}

/** The pure pick: the first part in the book's order this pass has not looked at, has no problem and is not held. */
export function nextToStart(queued: readonly QueuedPart[], problems: Readonly<Record<string, unknown>>, from: ClaimFrom, starting: ReadonlySet<string>): ClaimNext {
  const looked = [...from.looked];
  let sharedBlocked = from.sharedBlocked;
  for (const part of queued) {
    if (looked.includes(part.id)) continue;
    looked.push(part.id);
    if (problems[part.id] || starting.has(part.id)) {
      if (part.worktree !== 'own') sharedBlocked = true;
      continue;
    }
    if (part.worktree !== 'own' && sharedBlocked) continue;
    return { part, looked, sharedBlocked };
  }
  return { part: null, looked, sharedBlocked };
}

/** A pure change of the book, its refusals as `Refused`. */
function refusing<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof ScopeRefusal) throw new Refused(error.message);
    throw error;
  }
}

export class ScopeBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, SCOPES_BOOK_KEY, clock);
  }

  async view(): Promise<ScopesView> {
    return scopesOf(await this.book());
  }

  async scope(sessionId: string): Promise<ScopeData> {
    return scopeOf(await this.book(), sessionId);
  }

  private edit<T = void>(work: (book: Fields, now: number) => { book: Fields; answer: T }): Promise<T> {
    return this.change((book, now) => refusing(() => work(book, now)));
  }

  /**
   * A change of a scope's plan: what it changed is measured here, on the book as it was and as the change left it, inside
   * the one serialized change, and recorded for the operation running it (scope-of-work/recorded.ts), never re-read later.
   */
  private async planEdit<T>(sessionId: string, work: (book: Fields, now: number) => { book: Fields; answer: T }, hints?: (answer: T) => ScopeHints): Promise<T> {
    const { answer, changes } = await this.edit((book, now) => {
      const r = work(book, now);
      return { book: r.book, answer: { answer: r.answer, changes: bookScopeChanges(sessionId, book, r.book, hints?.(r.answer)) } };
    });
    recordScopeChanges(sessionId, changes);
    return answer;
  }

  queue(sessionId: string, part: QueuedPart): Promise<void> {
    return this.planEdit(sessionId, (book, now) => ({ book: withQueued(book, sessionId, part, now), answer: undefined }));
  }

  /** A queued part started as `childId`: called only once the child exists. */
  started(sessionId: string, part: Pick<QueuedPart, 'id' | 'role'>, childId: string): Promise<void> {
    return this.edit((book, now) => ({ book: withStarted(book, sessionId, part, childId, now), answer: undefined }));
  }

  /** The role a part delegated directly (not queued) was started for. */
  role(sessionId: string, childId: string, role: string): Promise<void> {
    return this.edit((book, now) => ({ book: book[roleField(sessionId, childId)]?.[1] === role ? book : stampSet(book, { [roleField(sessionId, childId)]: role }, now), answer: undefined }));
  }

  /**
   * The parts being started this moment, on this computer (the only one that starts a scope's parts): claimed inside
   * the book's own serialized change, so a removal or a move and a start never both win. Not stored: a claim lasts one
   * launch, and a process that dies mid-launch leaves the part queued.
   */
  private readonly starting = new Set<string>();

  /**
   * Picks the next part to start and claims it in the same serialized change, so the order it is picked by is the order
   * the book has at that moment: a move or a removal lands either before the pick (and is honoured) or after the claim
   * (and is refused while the part starts). `looked` are the parts this pass already took a turn at; a part with a problem
   * is passed over, and a shared one with a problem, like one started, holds the shared parts behind it (`sharedBlocked`).
   */
  claimNext(sessionId: string, from: ClaimFrom): Promise<ClaimNext> {
    return this.edit((book) => {
      const data = scopeOf(book, sessionId);
      const pick = nextToStart(data.queued, data.problems, from, this.starting);
      if (pick.part) this.starting.add(pick.part.id);
      return { book, answer: pick };
    });
  }

  release(partId: string): void {
    this.starting.delete(partId);
  }

  /** The plan changed at `at` and a Scope of Work card said so (scope-of-work/receipts.ts). */
  changed(sessionId: string, at: number): Promise<void> {
    return this.edit((book, now) => ({ book: withChanged(book, sessionId, at, now), answer: undefined }));
  }

  move(sessionId: string, partId: string, by: number): Promise<void> {
    return this.planEdit(sessionId, (book, now) => {
      const queued = scopeOf(book, sessionId).queued;
      const at = queued.findIndex((p) => p.id === partId);
      // Moving past a part that is starting would let it start out of the order the user just set.
      const to = Math.max(0, Math.min(queued.length - 1, at + by));
      const passed = at >= 0 ? queued.slice(Math.min(at, to), Math.max(at, to) + 1) : [];
      const busy = passed.find((p) => this.starting.has(p.id));
      if (busy) throw new ScopeRefusal(partStarting(busy.title));
      return { book: withMoved(book, sessionId, partId, by, now), answer: undefined };
    }, () => ({ moved: partId }));
  }

  remove(sessionId: string, ids: readonly string[]): Promise<string[]> {
    return this.planEdit(sessionId, (book, now) => {
      const queued = scopeOf(book, sessionId).queued;
      const busy = ids.filter((id) => this.starting.has(id));
      const free = ids.filter((id) => !this.starting.has(id));
      // Nothing else to remove: say why, never answer a removal that did not happen as done.
      if (busy.length > 0 && free.length === 0) throw new ScopeRefusal(partStarting(queued.find((p) => p.id === busy[0])?.title ?? 'That part'));
      const r = withRemoved(book, sessionId, free, now);
      return { book: r.book, answer: r.removed };
    });
  }

  restore(sessionId: string, ids: readonly string[]): Promise<string[]> {
    return this.planEdit(sessionId, (book, now) => {
      const r = withRestored(book, sessionId, ids, now);
      return { book: r.book, answer: r.restored };
    }, (restored) => ({ restored }));
  }

  problem(sessionId: string, partId: string, problem: ScopeProblem | null): Promise<void> {
    return this.edit((book, now) => ({ book: withProblem(book, sessionId, partId, problem, now), answer: undefined }));
  }

  designWait(sessionId: string, partId: string, design: string | null): Promise<void> {
    return this.edit((book, now) => ({ book: withDesignWait(book, sessionId, partId, design, now), answer: undefined }));
  }

  /**
   * A phone's edit of the out-of-scope lines: only the lines it was shown change, every withheld one is kept in its place
   * (`phoneOutOfScopeEdit`), read and written in one change, and only when `rev` says it was made from the lines as
   * they are now (`outOfScopeRev`): a stale edit is refused with the reason, and the phone reads the scope again.
   */
  phoneOutOfScope(sessionId: string, lines: unknown, rev: unknown): Promise<string[]> {
    return this.planEdit(sessionId, (book, now) => {
      if (!Array.isArray(lines) || lines.some((l) => typeof l !== 'string')) throw new ScopeRefusal('lines must be a list of short lines of text.');
      const current = scopeOf(book, sessionId).outOfScope;
      // The edit replaces the lines the phone was shown: made from lines that changed since (one added at the desk while
      // its editor was open), it would delete what it never saw. Checked inside the change, against the book as it is now.
      if (rev !== outOfScopeRev(current)) throw new ScopeRefusal(OUT_OF_SCOPE_STALE);
      const checked = checkOutOfScope(phoneOutOfScopeEdit(current, lines as string[]));
      if ('refusal' in checked) throw new ScopeRefusal(checked.refusal);
      return { book: stampSet(book, { [outField(sessionId)]: checked.lines }, now), answer: checked.lines };
    });
  }

  /**
   * The out-of-scope lines replaced. With `from` (the window's edit: the lines it began from) only when the lines are still
   * exactly those (`sameLines`), checked inside the change; the agent's tool replaces them as it is.
   */
  outOfScope(sessionId: string, lines: unknown, from?: readonly string[]): Promise<string[]> {
    return this.planEdit(sessionId, (book, now) => {
      if (from !== undefined && !sameLines(from, scopeOf(book, sessionId).outOfScope)) throw new ScopeRefusal(OUT_OF_SCOPE_CHANGED);
      const checked = checkOutOfScope(lines);
      if ('refusal' in checked) throw new ScopeRefusal(checked.refusal);
      return { book: stampSet(book, { [outField(sessionId)]: checked.lines }, now), answer: checked.lines };
    });
  }
}
