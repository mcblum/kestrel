// The account's followups across its computers (Matt, 2026-12-06: "Followups are account-wide"; design doc, "Followups
// are the account's"): the followups' part of book-sync.ts. shared/account-followups.ts has the fields and what
// travels; followups/book.ts is where this computer keeps them.
//
// What is kept off Kestrel Connect, and a followup whose text has a key shape, never travel (`travelling`); a project
// travels under the account's name and comes back as this computer's own (`arriving`); the followups of a session that
// is nowhere are dropped once the other computers' sessions have been read in this run (`bookKept`).
import type { SessionView } from '@kestrel/agent-contract/model';
import { accountNames, type ArrangementPlaces } from '../../shared/account-arrangement.ts';
import { arriving, bookKept, FOLLOWUPS_LIST, followupsLabel, travelling, type FollowupNames } from '../../shared/account-followups.ts';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';
import type { FollowupBook } from '../../followups/book.ts';
import type { Workspace } from '../../workspace.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';
import { NO_PROJECT } from './held.ts';

/** What of the workspace this reads, so a test can stand in for it. */
export interface FollowupsSource {
  book: Pick<FollowupBook, 'book' | 'saveBook' | 'onOwnChange'>;
  places(): Promise<ArrangementPlaces>;
  /** Every session that exists: this computer's, archived ones included, and the other computers' heads. */
  sessions(): Promise<ReadonlySet<string>>;
}

/** Where this computer's sessions and projects are, as the arrangement names them on the account. */
export async function placesOf(workspace: Workspace): Promise<ArrangementPlaces> {
  const state = await workspace.state();
  const all: SessionView[] = [...state.sessions, ...state.archived.sessions];
  const own = [...state.projects, ...state.archived.projects].filter((p) => !p.away);
  return {
    sessions: all.map((s) => ({ id: s.id, project: projectOfSession(s), aside: Boolean(s.aside) })),
    projects: await Promise.all(own.map(async (p) => ({ id: p.id, repos: await workspace.repos.ofProject(p) }))),
    groups: [],
  };
}

/** Every session that exists: this computer's, archived ones included, and the other computers' heads. */
export async function sessionsOf(workspace: Workspace): Promise<ReadonlySet<string>> {
  const [state, heads] = await Promise.all([workspace.state(), workspace.account.heads()]);
  return new Set([...state.sessions, ...state.archived.sessions].map((s) => s.id).concat(heads.map((h) => h.id)));
}

export function followupsSource(workspace: Workspace): FollowupsSource {
  return { book: workspace.followups, places: () => placesOf(workspace), sessions: () => sessionsOf(workspace) };
}

/** How this computer's followups are named on the account, from what the arrangement names them by. Pure. */
export function followupNames(places: ArrangementPlaces, me: string, keptOff: readonly string[]): FollowupNames {
  const names = accountNames(places, me, keptOff);
  return { sessionStays: names.sessionStays, project: names.project, projectIn: names.projectIn, noProjectStays: keptOff.includes(NO_PROJECT), me };
}

export function followupsPart(source: FollowupsSource): BookPart<FollowupNames> {
  return {
    name: 'followups-sync',
    what: 'the followups',
    list: FOLLOWUPS_LIST,
    label: followupsLabel,
    kind: 'followups',
    book: source.book,
    context: async (desk, keptOff) => followupNames(await source.places(), desk.id, keptOff),
    outgoing: travelling,
    incoming: arriving,
    kept: bookKept,
    sessions: () => source.sessions(),
  };
}

export class FollowupsSync extends BookSync<FollowupNames> {
  constructor(deps: BookSyncDeps & { source: FollowupsSource }) {
    super(followupsPart(deps.source), deps);
  }
}
