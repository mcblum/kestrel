// The account's Scopes of Work across its computers ("There is always one set of things", CLAUDE.md; design doc,
// "The Scope of Work"): their part of book-sync.ts, as the followups'. shared/scope-of-work.ts has the fields and what
// travels; scope-of-work/book.ts is where this computer keeps them.
//
// Nothing of a session that stays here (a project kept off Kestrel Connect, a sidebar) travels, nor a field whose text
// has a key shape (`scopesTravelling`); the scopes of a session that is nowhere are dropped once the other computers'
// sessions have been read in this run (`scopesKept`). Only the computer an orchestrator runs on starts its queued parts
// (scope-of-work/queue.ts); every computer may reorder, remove or restore them, and the merge carries that there.
import { accountNames, type ArrangementPlaces } from '../../shared/account-arrangement.ts';
import { scopesKept, scopesTravelling, type ScopeNames } from '@kestrel/agent-contract/shared/scope-of-work';
import type { ScopeBook } from '../../scope-of-work/book.ts';
import type { Workspace } from '../../workspace.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';
import { placesOf, sessionsOf } from './followups-sync.ts';

export const SCOPES_LIST = 'scopes';
export const scopesLabel = (machineId: string): string => `scopes|${machineId}`;

export interface ScopesSource {
  book: Pick<ScopeBook, 'book' | 'saveBook' | 'onOwnChange'>;
  places(): Promise<ArrangementPlaces>;
  sessions(): Promise<ReadonlySet<string>>;
}

export function scopesSource(workspace: Workspace): ScopesSource {
  return { book: workspace.scopes, places: () => placesOf(workspace), sessions: () => sessionsOf(workspace) };
}

export function scopesPart(source: ScopesSource): BookPart<ScopeNames> {
  return {
    name: 'scopes-sync',
    what: 'the Scopes of Work',
    list: SCOPES_LIST,
    label: scopesLabel,
    kind: 'scopes',
    book: source.book,
    context: async (desk, keptOff) => ({ sessionStays: accountNames(await source.places(), desk.id, keptOff).sessionStays }),
    outgoing: scopesTravelling,
    incoming: (fields) => fields,
    kept: (book, known, _names, now) => scopesKept(book, known, now),
    sessions: () => source.sessions(),
  };
}

export class ScopesSync extends BookSync<ScopeNames> {
  constructor(deps: BookSyncDeps & { source: ScopesSource }) {
    super(scopesPart(deps.source), deps);
  }
}
