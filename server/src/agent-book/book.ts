// The agents' book as this computer holds it (shared/account-agents.ts): one FieldBook, the one copy every view reads
// and every change writes, with or without an account; connect/link/agents-sync.ts merges every computer's into it.
import { FieldBook, type FieldBookDb } from '../field-book.ts';

export class AgentsBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, 'agents.book', clock);
  }
}
