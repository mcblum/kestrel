// Who does what as this computer holds it (shared/account-who.ts): one FieldBook, the one copy every view reads and
// every change writes, with or without an account; connect/link/agents-sync.ts merges every computer's into it.
//
// The first reading (`takeOld`): what an older copy kept as the one setting `who-does-what`, per computer, is taken into
// the book once, stamped from before the account, in the transaction that writes the book; the setting is deleted in
// that same transaction, so it is there, untouched, until the book holding it is written, and a second run finds
// nothing to take. Where the account's book is here already, its fields win and the same preset is folded into the
// account's (`settleWho`, on the sync's next pass).
import { bookWithOldWho } from '../shared/account-who.ts';
import { sanitizeWhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FieldBook } from '../field-book.ts';
import type { Persistence } from '../persistence/types.ts';

/** Where the book is kept. */
export const WHO_BOOK_KEY = 'who.book';
/** Where an older copy kept the table, one record per computer. Read once into the book, then deleted. */
export const OLD_WHO_DOES_WHAT_KEY = 'who-does-what';

export type WhoBookDb = Pick<Persistence, 'getSetting' | 'putSetting' | 'deleteSetting' | 'transaction'>;

export class WhoBook extends FieldBook {
  /**
   * `account`: the table as the account's settings book holds it (settings/book.ts), which 0.1.0 kept it in; read once,
   * before this book is first written, in preference to the older per-computer setting, which 0.1.0 stopped writing.
   */
  constructor(private readonly whoDb: WhoBookDb, clock: () => number = Date.now, private readonly account?: () => Promise<string | null>) {
    super(whoDb, WHO_BOOK_KEY, clock);
  }

  /** Takes in the table an older copy kept as a setting, if there is one. Safe to run any number of times. */
  async takeOld(): Promise<void> {
    const first = (await this.whoDb.getSetting(WHO_BOOK_KEY)) === null;
    const fromAccount = first && this.account ? await this.account().catch(() => null) : null;
    return this.change(async (book, _now, tx) => {
      const kept = await tx.getSetting(OLD_WHO_DOES_WHAT_KEY);
      const raw = fromAccount ?? kept;
      // Written even when there was nothing to take, so the account's settings book is read only this once.
      if (raw === null) return { book: first && this.account ? { ...book } : book, answer: undefined };
      let old: unknown = null;
      try {
        old = JSON.parse(raw);
      } catch {
        old = null; // unreadable: there was nothing to take
      }
      if (kept !== null) await tx.deleteSetting(OLD_WHO_DOES_WHAT_KEY);
      return { book: old === null ? { ...book } : bookWithOldWho(book, sanitizeWhoDoesWhat(old)), answer: undefined };
    });
  }
}
