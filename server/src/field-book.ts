// A book of stamped fields this computer keeps for a part of the account (shared/arrangement.ts's `Fields`, merged per
// field, the later stamp winning): the followups (followups/book.ts) and Bearings' settings and corrections
// (bearings/book.ts). The one copy every view reads and every change writes, with or without an account;
// connect/link/book-sync.ts merges every computer's into it and sends it on ("There is always one set of things",
// CLAUDE.md).
//
// - Writes go one at a time, each in a transaction, so a change made here never interleaves with a pass keeping what it
//   read from the account; and `saveBook` lays what was set here meanwhile over what the pass worked out.
import { asStoredFields, keepFields, mergeFields, NO_FIELDS, sameFields, sameStamped, stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/sidebar';
import { deepFrozen } from '@kestrel/agent-contract/core';
import type { Persistence } from './persistence/types.ts';

export type FieldBookDb = Pick<Persistence, 'getSetting' | 'putSetting' | 'transaction'>;

export const parseBook = (raw: string | null): Fields => {
  if (raw === null) return NO_FIELDS;
  try {
    return asStoredFields(JSON.parse(raw));
  } catch {
    return NO_FIELDS;
  }
};

export class FieldBook {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly ownListeners = new Set<() => void>();

  /** `key`: the setting the book is kept under. */
  constructor(protected readonly db: FieldBookDb, private readonly key: string, protected readonly clock: () => number = Date.now) {}

  /** The book as last read, with the text it was read from: every view and every pass asks for it, and few change it. */
  private last: { raw: string | null; fields: Fields } | null = null;

  async book(source: Pick<Persistence, 'getSetting'> = this.db): Promise<Fields> {
    const raw = await source.getSetting(this.key);
    if (this.last?.raw !== raw || !this.last) this.last = { raw, fields: deepFrozen(parseBook(raw)) };
    return this.last.fields;
  }

  /** One write at a time. */
  protected serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.catch(() => undefined);
    return next;
  }

  /**
   * A change made here: `work` is given the book (and the transaction) and returns it changed (the same object for no
   * change), or throws to change nothing. Its answer is handed back. Told to the views and to the sync.
   */
  change<T>(work: (book: Fields, now: number, tx: Persistence) => { book: Fields; answer: T } | Promise<{ book: Fields; answer: T }>): Promise<T> {
    return this.serial(async () => {
      let changed = false;
      const answer = await this.db.transaction(async (tx) => {
        const before = await this.book(tx);
        const result = await work(before, this.clock(), tx);
        if (result.book !== before) {
          await tx.putSetting(this.key, JSON.stringify(result.book));
          changed = true;
        }
        return result.answer;
      });
      if (changed) this.told(true);
      return answer;
    });
  }

  /**
   * A change to this book made inside another book's change (`tx`, the transaction that one was given), so both are
   * one transaction: what deleting a factory does to its agents and workflows. `work` returns the book changed (the same
   * object for no change). Hands back what tells the views and the sync, to be called once the transaction committed.
   */
  async within(tx: Pick<Persistence, 'getSetting' | 'putSetting'>, work: (book: Fields) => Fields): Promise<() => void> {
    const before = await this.book(tx);
    const next = work(before);
    if (next === before) return () => undefined;
    await tx.putSetting(this.key, JSON.stringify(next));
    return () => this.told(true);
  }

  /** Sets these fields, stamped now. */
  set(values: Readonly<Record<string, FieldValue>>): Promise<void> {
    return this.change((book, now) => ({ book: stampSet(book, values, now), answer: undefined }));
  }

  /**
   * Keeps what a pass of the sync worked out. `read`: the book as that pass read it; what was set here since is laid
   * over `fields`, the later stamp winning, so a pass under way never erases a change made meanwhile.
   */
  saveBook(fields: Fields, read: Fields): Promise<void> {
    return this.serial(async () => {
      const latest = await this.book();
      const since = keepFields(latest, (key, stamped) => !sameStamped(read[key], stamped));
      const next = Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields;
      if (sameFields(next, latest)) return;
      await this.db.putSetting(this.key, JSON.stringify(next));
      this.told(false);
    });
  }

  /** Told after every change of the book, here or from the account. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Told after a change made here, which the account has not seen yet. */
  onOwnChange(listener: () => void): () => void {
    this.ownListeners.add(listener);
    return () => this.ownListeners.delete(listener);
  }

  /** The views are told of every change; the sync of one made here. */
  protected told(own: boolean): void {
    for (const listener of this.listeners) listener();
    if (own) for (const listener of this.ownListeners) listener();
  }
}
