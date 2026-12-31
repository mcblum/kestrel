// Why a followup may not leave this computer, by the one rule its book travels by (shared/account-followups.ts
// `staysPrivate`), for what is made of a followup outside the book: the sidebars of its questions (discuss.ts).
import type { FollowupRow } from '@kestrel/factories';
import { factoriesOf } from '@kestrel/agent-contract/factories';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import { followupNames, followupsSource } from '../connect/link/followups-sync.ts';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import { NO_PROJECT } from '../connect/link/held.ts';
import { factoryOfFollowup, staysPrivate } from '../shared/account-followups.ts';
import type { Workspace } from '../workspace.ts';
import { viewOfBook } from './service.ts';

/** `list`: for what it says or names, or where it is filed. `session`: only because its session stays here, as that one's own sidebars do. */
export type Stays = 'list' | 'session' | null;

type KeptOff = ((project: string | null) => boolean) | null;

async function whyStays(workspace: Workspace, keptOff: KeptOff, row: FollowupRow, book: Fields): Promise<Stays> {
  const source = followupsSource(workspace);
  const [state, places, agents] = await Promise.all([workspace.state(), source.places(), workspace.agents.book()]);
  const sessions = [...state.sessions, ...state.archived.sessions];
  const projects = new Set([...[...state.projects, ...state.archived.projects].map((p) => p.id), ...sessions.flatMap((s) => projectOfSession(s) ?? [])]);
  const off = [...[...projects].filter((id) => keptOff?.(id)), ...(keptOff?.(null) ? [NO_PROJECT] : [])];
  const names = followupNames(places, '', off, await source.factoriesStaying!('', off));
  if (staysPrivate(book, row.id, { ...names, sessionStays: () => false }) || sessions.some((s) => s.id === row.sessionId && s.jobRun?.private)) return 'list';
  // A list with no project of its own cannot follow its factory's projects being kept off later: it stays from the start.
  const factory = factoryOfFollowup(row.id);
  if (row.projectId === null && factoriesOf(agents).some((f) => f.id === factory && f.projects.length > 0)) return 'list';
  return row.sessionId !== null && names.sessionStays(row.sessionId) ? 'session' : null;
}

/**
 * A followup and why it stays, both of one reading of the book: what is sent of it is then exactly what was judged, also
 * when the private part is taken out, or put in, meanwhile. Null when it is not listed.
 */
export async function judgedFollowup(workspace: Workspace, keptOff: KeptOff, id: string): Promise<{ row: FollowupRow; stays: Stays } | null> {
  const [book, view] = await Promise.all([workspace.followups.book(), workspace.view()]);
  const row = viewOfBook(book, view).rows.find((r) => r.id === id);
  return row ? { row, stays: await whyStays(workspace, keptOff, row, book) } : null;
}
