// Where this computer keeps what Kestrel cleans up by itself: one book of stamped fields (shared/account-cleanup.ts,
// field-book.ts), the one copy the merge clean-up, the automatic removal and Settings read and write, with or without an
// account. With one, connect/link/cleanup-sync.ts merges every computer's book into it and sends it on (worker-nodes.md
// 17.1).
//
// What this computer kept before the policy was the account's (the `cleanup-policy` setting) is taken in once
// (`ready`), stamped with the time it is taken in, and only when it turns something on: a computer with the defaults
// writes nothing, so it cannot overwrite switches set on another. The old setting is kept, for a downgrade.
import { stampSet } from '@kestrel/agent-contract/shared/arrangement';
import { migrationOf } from '../shared/account-cleanup.ts';
import { sanitizePolicies, type PolicyByScope } from '../shared/cleanup-policy.ts';
import { FieldBook, type FieldBookDb } from '../field-book.ts';

/** Where the book is kept; where the policy was kept before it was the account's. */
export const CLEANUP_BOOK_KEY = 'cleanup.book';
export const CLEANUP_KEY = 'cleanup-policy';

/** The local setting from before, as stored; nothing when it cannot be read. */
export function oldPolicies(raw: string | null): PolicyByScope {
  if (!raw) return {};
  try {
    return sanitizePolicies(JSON.parse(raw));
  } catch {
    return {};
  }
}

export class CleanupBook extends FieldBook {
  private taken: Promise<void> | null = null;

  constructor(private readonly store: FieldBookDb, clock: () => number = Date.now) {
    super(store, CLEANUP_BOOK_KEY, clock);
  }

  /** Resolves once the old setting is in the book. `scopeOf`: a local project id's book scope, or null for one that is gone. */
  ready(scopeOf: (projectId: string) => Promise<string | null>): Promise<void> {
    this.taken ??= this.takeOld(scopeOf).catch((error: unknown) => {
      this.taken = null;
      throw error;
    });
    return this.taken;
  }

  private async takeOld(scopeOf: (projectId: string) => Promise<string | null>): Promise<void> {
    if ((await this.store.getSetting(CLEANUP_BOOK_KEY)) !== null) return;
    const old = oldPolicies(await this.store.getSetting(CLEANUP_KEY));
    const scopes = new Map(await Promise.all(Object.keys(old).map(async (id) => [id, await scopeOf(id)] as const)));
    const values = migrationOf(old, (id) => scopes.get(id) ?? null);
    // Kept even when empty, so this is done once.
    await this.change((book, now) => ({ book: Object.keys(values).length ? stampSet(book, values, now) : { ...book }, answer: undefined }));
  }
}
