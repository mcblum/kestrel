// Where Bearings' settings are kept, behind one small interface: the account's book (bearings/book.ts,
// shared/account-bearings.ts), so they are the same on every computer (docs/designs/bearings.md, section 5).
import { bookWithSettings } from '../shared/account-bearings.ts';
import type { BearingsSettings } from '@kestrel/agent-host/shared/bearings-settings';
import type { BearingsBook } from './book.ts';

export interface BearingsSettingsStore {
  read(): Promise<BearingsSettings>;
  write(next: BearingsSettings): Promise<void>;
}

export function storedBearingsSettings(book: BearingsBook): BearingsSettingsStore {
  return {
    read: () => book.settings(),
    async write(next) {
      await book.ready();
      await book.change((fields, now) => ({ book: bookWithSettings(fields, next, now), answer: undefined }));
    },
  };
}
