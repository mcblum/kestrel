// The factories' book as this computer holds it (shared/account-factories.ts): one FieldBook, the one copy every view
// reads and every change writes, with or without an account; connect/link/agents-sync.ts merges every computer's into
// it. `factories.book` is the workflows' book's setting, from before the rename, so this one is `factory-book.book`.
import { FieldBook, type FieldBookDb } from '../field-book.ts';

export class FactoriesBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, 'factory-book.book', clock);
  }
}

/**
 * The factory drafts (shared/factory-draft.ts): one record per drafting session, written only by the computer the session
 * runs on, read on every computer of the account (connect/link/agents-sync.ts `draftsPart`).
 */
export class FactoryDraftsBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, 'factory-drafts.book', clock);
  }
}
