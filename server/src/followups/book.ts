// Where this computer keeps the followups: one book of stamped fields (shared/account-followups.ts, field-book.ts), the
// one copy every view reads and every change writes, with or without an account. With one, followups-sync.ts merges
// every computer's book into it and sends it on.
//
// What a computer had before followups were the account's is taken in (`takeTranscripts`): the checklists on its
// transcripts that the book does not hold yet, the followups written by hand and the pin, all stamped as from before the
// account. The settings those were kept in are deleted in the same transaction.
import { bookWithEntries, bookWithNew, PIN_FIELD, placeKey, withKeys } from '../shared/account-followups.ts';
import { BEFORE_THE_ACCOUNT, stampSet, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import type { FollowupRow } from '@kestrel/agent-host/shared/followups';
import type { Persistence } from '../persistence/types.ts';
import { FieldBook } from '../field-book.ts';

/** Where the book is kept. */
export const FOLLOWUPS_BOOK_KEY = 'followups.book';
/** Where an older copy kept the followups written by hand, and the pin. Read once, then deleted. */
export const OLD_MANUAL_KEY = 'followups.manual';
export const OLD_PINNED_KEY = 'followups.pinned';

export type BookDb = Pick<Persistence, 'getSetting' | 'putSetting' | 'deleteSetting' | 'listFollowups' | 'transaction'>;

/** The followups an older copy kept in settings, taken into `book`. Pure. */
export function bookWithOld(book: Fields, manual: readonly FollowupRow[], pinned: string | null): Fields {
  let out = book;
  for (const row of manual) {
    if (out[`fh|${row.id}`] !== undefined) continue;
    const { id, turn, at, projectId, sessionTitle: _t, sessionId: _s, archived: _a, replyId: _r, anchors: _n, ...followup } = row;
    out = bookWithNew(out, id, { session: null, turn, project: projectId, replyId: null, at }, withKeys(followup, placeKey), BEFORE_THE_ACCOUNT);
  }
  if (pinned !== null && out[PIN_FIELD] === undefined) out = stampSet(out, { [PIN_FIELD]: pinned }, BEFORE_THE_ACCOUNT);
  return out;
}

export class FollowupBook extends FieldBook {
  constructor(db: BookDb, clock: () => number = Date.now) {
    super(db, FOLLOWUPS_BOOK_KEY, clock);
  }

  /**
   * Takes in what this computer kept before followups were the account's, and the checklists saved on its transcripts
   * since that the book does not hold yet (a checklist is first saved on its turn, runtime `updateFollowup`).
   */
  takeTranscripts(): Promise<void> {
    return this.change(async (book, _now, tx) => {
      const [entries, manual, pinned] = await Promise.all([tx.listFollowups(), tx.getSetting(OLD_MANUAL_KEY), tx.getSetting(OLD_PINNED_KEY)]);
      let rows: unknown = [];
      try {
        rows = manual === null ? [] : JSON.parse(manual);
      } catch {
        rows = [];
      }
      if (manual !== null) await tx.deleteSetting(OLD_MANUAL_KEY);
      if (pinned !== null) await tx.deleteSetting(OLD_PINNED_KEY);
      return { book: bookWithEntries(bookWithOld(book, Array.isArray(rows) ? rows : [], pinned), entries), answer: undefined };
    });
  }
}
