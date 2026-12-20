// `archive_session`: an agent archives a Kestrel session (Matt, 2026-11-24: "please expose a tool within
// Kestrel to archive a Kestrel session so that an agent can do it if it needs to"). Pure and
// browser-safe: whose sessions an agent may archive without asking, and the words.
//
// Archiving is the user's one archive (runtime.ts `archiveSession`: the project's archive script, then
// the workspace's, with its refusals), it never deletes, and it is always undone in a click, which is
// why a session's own work needs no card. Anything else is the user's to say.
import type { Link, WorkspaceState, Workstream } from '@kestrel/agent-contract/model';
import { leadOf } from '@kestrel/agent-contract/shared/workstreams';
import { isChildLink, subtreeIds } from '@kestrel/agent-contract/tree';

/** The suggestion kind of the line left when an agent archived a session (suggestions/archive-session-kind.ts). */
export const ARCHIVE_SESSION_KIND = 'archive-session';

/**
 * Why `callerId` may archive `targetId` without asking, or `ask` when the user is asked first.
 * - `self`: the session itself; archived when its turn ends.
 * - `started`: a session it started, by the link (`delegate` or `handoff`). `spawn` makes no link,
 *   so a spawned session is asked for.
 * - `workstream`: the caller leads a workstream the target is in.
 * The one rule (Matt to confirm, 2026-11-24): change it here only.
 */
export type ArchiveScope = 'self' | 'started' | 'workstream' | 'ask';

export function archiveScope(
  callerId: string,
  targetId: string,
  links: readonly Pick<Link, 'parentId' | 'childId' | 'kind'>[],
  workstreams: readonly Pick<Workstream, 'sessionIds'>[],
  /** The sessions under the target that its archive takes along (workspace.ts `archivePlan`). */
  along: readonly string[] = [],
): ArchiveScope {
  const own = (): ArchiveScope => {
    if (callerId === targetId) return 'self';
    if (links.some((l) => l.parentId === callerId && l.childId === targetId && (l.kind === 'delegate' || l.kind === 'handoff'))) return 'started';
    if (workstreams.some((w) => leadOf(w) === callerId && w.sessionIds.includes(targetId))) return 'workstream';
    return 'ask';
  };
  // An archive is the caller's to make only when every session it puts away is: one going along that is not asks the user.
  return along.every((id) => isCallersOwn(callerId, id, links, workstreams)) ? own() : 'ask';
}

/** A session the caller may archive without asking as part of a larger archive: under it, under a session it handed off to, or in a workstream it leads. */
function isCallersOwn(callerId: string, id: string, links: readonly Pick<Link, 'parentId' | 'childId' | 'kind'>[], workstreams: readonly Pick<Workstream, 'sessionIds'>[]): boolean {
  const tops = [callerId, ...links.filter((l) => l.parentId === callerId && l.kind === 'handoff').map((l) => l.childId)];
  if (tops.some((top) => subtreeIds(top, links as readonly Link[]).includes(id))) return true;
  return workstreams.some((w) => leadOf(w) === callerId && w.sessionIds.includes(id));
}

/**
 * The sessions `session_status` reports to `callerId`, over the account's links and workstreams (never this computer's
 * alone; Matt, 2026-12-20, one account, one view): everything under it by a link, on any computer, and every session of
 * a workstream it leads (`archiveScope`'s `workstream`). The caller itself is left out.
 */
export function statusScope(
  callerId: string,
  links: readonly Link[],
  workstreams: readonly Pick<Workstream, 'sessionIds'>[],
): string[] {
  const under = subtreeIds(callerId, links);
  const led = workstreams.filter((w) => leadOf(w) === callerId).flatMap((w) => w.sessionIds);
  return [...new Set([...under, ...led])].filter((id) => id !== callerId);
}

/** Said when an archive would take more sessions than were agreed to: some joined under it since. */
export const MORE_UNDER_IT = 'More sessions are under it now than when the archive was asked for. Nothing was archived; ask again.';

export const ARCHIVE_REASON_MAX = 200;

/** The card the user answers when an agent asks to archive a session that is not its own. */
export const archiveSessionAsk = (title: string, reason: string, under: readonly string[] = []): { title: string; detail: string } => ({
  title: `Archive ${withUnder(title, under.length)}?`,
  detail: [
    reason.trim(),
    under.length > 0 ? `Going with it: ${under.map((each) => `“${each}”`).join(', ')}.` : '',
    `Another session asks to archive ${under.length > 0 ? 'them' : 'it'}. Archiving puts ${under.length > 0 ? 'them' : 'it'} out of sight, with Undo; nothing is deleted, and nothing is stopped.`,
  ]
    .filter(Boolean)
    .join('\n'),
});

export interface ArchiveTarget {
  id: string;
  title: string;
  createdAt?: number;
  machine: string | null;
  scope: ArchiveScope;
  along: string[];
  under: string[];
}

/** Include descendants and distinguish repeated titles such as scheduled runs. */
export function archiveBatchAsk(plans: readonly ArchiveTarget[], reason: string): { title: string; detail: string } {
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const rows = plans.flatMap(plan => [
    [`“${plan.title}”`, plan.createdAt && time.format(plan.createdAt), plan.machine, plan.id.slice(0, 8)].filter(Boolean).join(' · '),
    ...plan.along.map((id, i) => `  ↳ “${plan.under[i]}” · ${id.slice(0, 8)}`),
  ]);
  return {
    title: `Archive ${rows.length} sessions?`,
    detail: [reason, ...rows, 'You can undo each archive. Nothing is stopped or deleted.'].filter(Boolean).join('\n'),
  };
}

/** The line left in the conversation, with Undo. */
export const archivedLine = (title: string, self: boolean, reason: string, under = 0): string =>
  `${self ? `Archived this session${under > 0 ? ` and the ${under === 1 ? 'session' : `${under} sessions`} under it` : ''}` : `Archived ${withUnder(title, under)}`}${reason.trim() ? `: ${reason.trim()}` : ''}`;
export const restoredLine = (title: string, self: boolean): string => (self ? 'Restored this session: it is back in the sidebar' : `Restored “${title}”: it is back in the sidebar`);
/** Said in the conversation when a session could not archive itself at the end of its turn. */
export const notArchivedSelf = (reason: string): string => `This session was not archived: ${reason}`;

// ---- what the agent is told -----------------------------------------------------------------

export const ARCHIVE_DECLINED = 'The user chose not to archive that session. Leave it as it is.';
export const selfArchiveLater = 'This session is archived as soon as this turn ends. Say what you did in a sentence, then end your turn without doing anything else.';
export const archivedTold = (title: string, id: string): string => `Archived “${title}” (${id}). The user can undo it from the line in this conversation or from Settings → Archived. Nothing was stopped or deleted.`;
export const ALREADY_ARCHIVED = 'That session is already archived. archive_session never brings one back: restoring is the user\'s, from Settings → Archived.';
/** Added to a refusal from the archive itself (still working, waiting on the user, a failed archive script). */
export const NOT_STOPPED =
  'archive_session never stops, deletes or restores a session: wait until that session has finished its turn and call it again, or tell the user (stopping is theirs, and so is deleting).';

// ---- the window ------------------------------------------------------------------------------

type Archivable = Pick<WorkspaceState, 'sessions' | 'archived' | 'links'>;

/**
 * Sessions archived since the last push that this window did not archive itself (`archivingHere`):
 * by an agent, by Kestrel's own rule (Always archive after an approval), or after a handoff. The
 * window says so in a toast with Undo, as for its own archive, so ⌘Z brings one back. Not when a
 * project or group was archived in the same push: its sessions went with it, and that was a click.
 */
export function archivedElsewhere(prev: Archivable | null, next: Archivable, archivingHere: ReadonlySet<string>): Archivable['sessions'] {
  if (!prev) return [];
  if (next.archived.projects.length > prev.archived.projects.length || next.archived.groups.length > prev.archived.groups.length) return [];
  const wasInSight = new Set(prev.sessions.map((s) => s.id));
  const gone = next.archived.sessions.filter((s) => wasInSight.has(s.id) && !archivingHere.has(s.id));
  // A session archived with the one above it is said once, by that one (`withUnder`).
  // The links as they were: one between two archived sessions is no longer in sight.
  const ids = new Set(gone.map((s) => s.id));
  return gone.filter((s) => !prev.links.some((l) => l.childId === s.id && isChildLink(l) && ids.has(l.parentId)));
}

/** "“Title”", or "“Title” and the 2 sessions under it": what an archive of a session took with it, for its toast. */
export const withUnder = (title: string, under: number): string => `“${title}”${under > 0 ? ` and the ${under === 1 ? 'session' : `${under} sessions`} under it` : ''}`;

/** How many sessions in sight are under this one (tree.ts `subtreeIds`): what archiving it takes along. */
export const underCount = (id: string, state: Pick<WorkspaceState, 'sessions' | 'links'>): number => {
  const inSight = new Set(state.sessions.map((s) => s.id));
  return subtreeIds(id, state.links).filter((each) => each !== id && inSight.has(each)).length;
};
