// Where this computer keeps Bearings' settings, the user's corrections and what each computer spent: one book of stamped
// fields (shared/account-bearings.ts, field-book.ts), the one copy Bearings reads and writes, with or without an account.
// With one, connect/link/bearings-sync.ts merges every computer's book into it and sends it on.
//
// What a computer had before Bearings was the account's (its settings record, the hidden bearings and dismissed
// follow-ups in settings) is taken in once (`ready`), stamped as from before the account; the settings keys are deleted
// in the same transaction.
import { BEFORE_THE_ACCOUNT, stampSet, type FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import { dismissField, fieldsOfSettings, hiddenOf, hideField, settingsOfBook, dismissedOf } from '../shared/account-bearings.ts';
import { sanitizeBearingsSettings, type BearingsSettings } from '@kestrel/agent-host/shared/bearings-settings';
import type { Persistence } from '../persistence/types.ts';
import { FieldBook } from '../field-book.ts';
import { DISMISSED_FOLLOW_UPS, HIDDEN_BEARINGS, savedIds } from './objectives.ts';

/** Where the book is kept. */
export const BEARINGS_BOOK_KEY = 'bearings.book';
const SENT_MOMENTS_KEY = 'bearings.moments.sent';

export type BearingsBookDb = Pick<Persistence, 'getSetting' | 'putSetting' | 'deleteSetting' | 'getBearingsSettings' | 'transaction'>;

export class BearingsBook extends FieldBook {
  private taken: Promise<void> | null = null;

  constructor(private readonly store: BearingsBookDb, clock: () => number = Date.now) {
    super(store, BEARINGS_BOOK_KEY, clock);
  }

  /** Resolves once what this computer kept before is in the book; every reader waits for it. */
  ready(): Promise<void> {
    this.taken ??= this.takeOld().catch((error: unknown) => {
      this.taken = null;
      throw error;
    });
    return this.taken;
  }

  private async takeOld(): Promise<void> {
    if ((await this.store.getSetting(BEARINGS_BOOK_KEY)) !== null) return;
    await this.change(async (book, _now, tx) => {
      const raw = await tx.getBearingsSettings();
      let settings: BearingsSettings | null = null;
      try {
        settings = raw === null ? null : sanitizeBearingsSettings(JSON.parse(raw));
      } catch {
        settings = null;
      }
      const [hidden, dismissed] = await Promise.all([savedIds(tx, HIDDEN_BEARINGS), savedIds(tx, DISMISSED_FOLLOW_UPS)]);
      const values: Record<string, FieldValue> = {
        ...(settings ? fieldsOfSettings(settings) : {}),
        ...Object.fromEntries(hidden.map((id) => [hideField(id), true])),
        ...Object.fromEntries(dismissed.map((id) => [dismissField(id), true])),
      };
      await tx.deleteSetting(HIDDEN_BEARINGS);
      await tx.deleteSetting(DISMISSED_FOLLOW_UPS);
      // Kept even when empty, so this is done once.
      return { book: Object.keys(values).length ? stampSet(book, values, BEFORE_THE_ACCOUNT) : { ...book }, answer: undefined };
    });
  }

  /** What connect/link/bearings-sync.ts last sent of the moments, so a restart does not send every record again. */
  sentMoments(): Promise<string | null> {
    return this.store.getSetting(SENT_MOMENTS_KEY);
  }

  keepSentMoments(value: string): Promise<void> {
    return this.store.putSetting(SENT_MOMENTS_KEY, value);
  }

  async settings(): Promise<BearingsSettings> {
    await this.ready();
    return settingsOfBook(await this.book());
  }

  async hidden(): Promise<string[]> {
    await this.ready();
    return hiddenOf(await this.book());
  }

  async dismissed(): Promise<Set<string>> {
    await this.ready();
    return dismissedOf(await this.book());
  }
}
