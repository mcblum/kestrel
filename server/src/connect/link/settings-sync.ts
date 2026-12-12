// How Kestrel behaves, across the account's computers (worker-nodes.md 18.6, decision 1): the settings book's part of
// book-sync.ts. shared/account-settings.ts has the fields and what travels; settings/book.ts is where this computer
// keeps them. A plain folder, a project kept off Kestrel Connect, and text with the shape of a key never leave it.
import { arrivingSettings, SETTINGS_LIST, settingsLabel, travellingSettings } from '../../shared/account-settings.ts';
import { ACCOUNT_SETTINGS, type Names, type SettingsBook } from '../../settings/book.ts';
import type { Workspace } from '../../workspace.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';
import { cleanupSource } from './cleanup-sync.ts';

/** What of the workspace this reads, so a test can stand in for it. */
export interface SettingsSource {
  book: Pick<SettingsBook, 'book' | 'saveBook' | 'onOwnChange'>;
  /** The account names (`account|<key>`) of the projects kept off Kestrel Connect, from their ids. */
  keptOffNames(keptOff: readonly string[]): Promise<ReadonlySet<string>>;
}

export function settingsSource(workspace: Workspace): SettingsSource {
  const names: Names = () => workspace.projectNames();
  const book = workspace.settingsBook;
  return {
    book: {
      // What this computer kept before is in the book before the first pass reads it.
      book: async () => {
        await book.ready(names);
        return book.book();
      },
      saveBook: (fields, read) => book.saveBook(fields, read),
      onOwnChange: (listener) => book.onOwnChange(listener),
    },
    keptOffNames: (off) => cleanupSource(workspace, { ready: async () => undefined, book: workspace.cleanup }).keptOffNames(off),
  };
}

export function settingsPart(source: SettingsSource): BookPart<ReadonlySet<string>> {
  return {
    name: 'settings-sync',
    what: 'the settings',
    list: SETTINGS_LIST,
    label: settingsLabel,
    kind: 'settings',
    book: source.book,
    context: (_desk, keptOff) => source.keptOffNames(keptOff),
    outgoing: (book, keptOff) => travellingSettings(ACCOUNT_SETTINGS, book, keptOff),
    incoming: (fields) => arrivingSettings(ACCOUNT_SETTINGS, fields),
    kept: (book) => book,
    sessions: async () => new Set(),
  };
}

export class SettingsSync extends BookSync<ReadonlySet<string>> {
  constructor(deps: BookSyncDeps & { source: SettingsSource }) {
    super(settingsPart(deps.source), deps);
  }
}
