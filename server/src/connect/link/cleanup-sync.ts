// What Kestrel cleans up by itself, across the account's computers (worker-nodes.md 17.1): the clean-up book's part of
// book-sync.ts. shared/account-cleanup.ts has the fields and what travels; cleanup/book.ts is where this computer keeps
// them. A plain folder's own policy, and the policy of a project kept off Kestrel Connect, never leave this computer.
import { awayIdOfRepo } from '@kestrel/agent-contract/shared/account-projects';
import { arriving, CLEANUP_LIST, cleanupLabel, travelling } from '../../shared/account-cleanup.ts';
import type { CleanupBook } from '../../cleanup/book.ts';
import type { CleanupPrefs } from '../../cleanup/prefs.ts';
import type { Workspace } from '../../workspace.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';

/** What of the workspace this reads, so a test can stand in for it. */
export interface CleanupSource {
  book: Pick<CleanupBook, 'book' | 'saveBook' | 'onOwnChange'>;
  /** The account names (`account|<key>`) of the projects kept off Kestrel Connect, from their ids. */
  keptOffNames(keptOff: readonly string[]): Promise<ReadonlySet<string>>;
}

/** `prefs`: the runtime's reader, so what this computer kept before is in the book before the first pass reads it. */
export function cleanupSource(workspace: Workspace, prefs: Pick<CleanupPrefs, 'ready' | 'book'>): CleanupSource {
  return {
    book: {
      book: async () => {
        await prefs.ready();
        return prefs.book.book();
      },
      saveBook: (fields, read) => prefs.book.saveBook(fields, read),
      onOwnChange: (listener) => prefs.book.onOwnChange(listener),
    },
    keptOffNames: async (off) => {
      const state = await workspace.state();
      const projects = [...state.projects, ...state.archived.projects].filter((p) => off.includes(p.id));
      const repos = (await Promise.all(projects.map((p) => workspace.repos.ofProject(p)))).flat();
      return new Set(repos.map(awayIdOfRepo));
    },
  };
}

export function cleanupPart(source: CleanupSource): BookPart<ReadonlySet<string>> {
  return {
    name: 'cleanup-sync',
    what: 'the clean-up settings',
    list: CLEANUP_LIST,
    label: cleanupLabel,
    kind: 'cleanup',
    book: source.book,
    context: (_desk, keptOff) => source.keptOffNames(keptOff),
    outgoing: travelling,
    incoming: (fields) => arriving(fields),
    kept: (book) => book,
    sessions: async () => new Set(),
  };
}

export class CleanupSync extends BookSync<ReadonlySet<string>> {
  constructor(deps: BookSyncDeps & { source: CleanupSource }) {
    super(cleanupPart(deps.source), deps);
  }
}
