// Arranging a session another computer of the account runs, from here (docs/designs/account-sessions.md, 6.2 "as
// built"; Matt, 2026-11-29: "one account, one view"). Its group, its tags and the title set for it are the account's
// arrangement, so they are changed here as this computer's own are, through the same routes, with nothing asked of the
// computer it runs on: a sleeping laptop does not delay a rename. That computer takes them from the account when it
// next reads it (arrangement-sync.ts). Moving it to another project is not the arrangement and stays with its computer.
//
//   PATCH  /api/sessions/:id             { title }      renames it; 204
//   POST   /api/sessions/:id/tags        { tag }        adds a tag; 200 { tags }
//   DELETE /api/sessions/:id/tags/:tag                  takes one off; 200 { tags }
//   POST   /api/sessions/:id/move        { groupId }    into a group, or none; 200 { moved }
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/model';
import { sessionField } from './shared/account-arrangement.ts';
import { ARCHIVE_AGREED_MAX, archivedField, archivedValue, tooManyAgreed } from './shared/account-archive.ts';
import { addTag, parseTag, removeTag } from '@kestrel/session-tags';
import { fitsGroup, joinRefusal } from '@kestrel/agent-contract/shared/project-groups';
import { decodedSegment } from './request-fields.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { Workspace } from './workspace.ts';

export type ArrangeAnswer = { status: number; body?: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

const refused = (error: string, status = 409): ArrangeAnswer => ({ status, body: { error } });

/** The sessions under `id` in the view that are in the same group, moved with it, as a move of this computer's own does. */
function movingWith(id: string, state: WorkspaceState): string[] {
  const byId = new Map(state.sessions.map((s) => [s.id, s]));
  const group = byId.get(id)?.groupId ?? null;
  const out = [id];
  for (let i = 0; i < out.length; i++) {
    for (const l of state.links) if (l.parentId === out[i] && l.kind === 'delegate' && byId.get(l.childId)?.runsOn && (byId.get(l.childId)?.groupId ?? null) === group && !out.includes(l.childId)) out.push(l.childId);
  }
  return out;
}

/**
 * Archives or restores a session another computer runs, here (issue 123): its archive field set, stamped now. Every device
 * draws it so at once, and that computer carries it out when it next reads the account, or sets it back with the reason.
 * Refuses nothing itself: whoever calls it says what may be archived. Only with an account (a book).
 */
export function archiveElsewhere(workspace: Pick<Workspace, 'arrangement'>, sessionId: string, on: boolean, agreed?: readonly string[]): Promise<void> {
  // `agreed`: an agent's archive is for exactly the sessions its rule and its card named; that computer refuses more.
  // A list past the limit is refused here with the reason, never sent shortened.
  const asked = new Set(agreed ?? []).size;
  if (on && asked > ARCHIVE_AGREED_MAX) return Promise.reject(new Refused(tooManyAgreed(asked)));
  return workspace.arrangement.setElsewhere({ [archivedField(sessionId)]: on ? archivedValue(agreed) : null });
}

/**
 * Whether a session's archive is the account's from here (issue 123), so it is set with `archiveElsewhere` and nothing is
 * asked of its computer: it runs on another computer and its head is held here. A session of a project kept off Kestrel
 * Connect there publishes no head (only a link this computer made names it), and with no account no head is held, so
 * either is asked of its computer directly, as before. A session just started there and not yet answered has the head
 * this computer made for it, so its archive is the account's too; its computer takes it once it has made the session.
 */
export async function archivesOnAccount(workspace: Pick<Workspace, 'state' | 'account'>, sessionId: string): Promise<boolean> {
  const [state, heads] = await Promise.all([workspace.state(), workspace.account.heads()]);
  if (state.sessions.some((s) => s.id === sessionId) || state.archived.sessions.some((s) => s.id === sessionId)) return false;
  return heads.some((h) => h.id === sessionId);
}

/** The answer to an arranging route for a session another computer runs, or null when the route is not one. */
export async function arrangeElsewhereRoute(parts: readonly string[], method: string, read: ReadBody, session: SessionView, workspace: Workspace): Promise<ArrangeAnswer | null> {
  const id = session.id;
  if (parts.length === 3 && method === 'PATCH') {
    const title = (await read()).title;
    const trimmed = typeof title === 'string' ? title.trim().slice(0, 200) : '';
    if (!trimmed) return refused('A session needs a name.', 400);
    await workspace.arrangement.setElsewhere({ [sessionField(id, 'title')]: trimmed });
    return { status: 204 };
  }
  if (parts[3] === 'tags' && ((parts.length === 4 && method === 'POST') || (parts.length === 5 && method === 'DELETE'))) {
    const parsed = parseTag(parts.length === 4 ? (await read()).tag : decodedSegment(parts[4]!));
    if ('reason' in parsed) return refused(parsed.reason, 400);
    const tags = parts.length === 4 ? addTag(session.tags, parsed.tag) : removeTag(session.tags, parsed.tag);
    if (tags !== session.tags) await workspace.arrangement.setElsewhere({ [sessionField(id, 'tags')]: tags.length > 0 ? [...tags] : null });
    return { status: 200, body: { tags } };
  }
  if (parts.length === 4 && parts[3] === 'move' && method === 'POST') {
    const groupId = (await read()).groupId ?? null;
    if (groupId !== null && typeof groupId !== 'string') return refused('groupId must be a group’s id, or null.', 400);
    const state = await workspace.view();
    const target = groupId === null ? null : state.groups.find((g) => g.id === groupId);
    if (target === undefined) return refused('No such group.', 400);
    const moving = movingWith(id, state);
    if (target) {
      const projectName = (pid: string) => state.projects.find((p) => p.id === pid)?.name ?? '';
      for (const sid of moving) {
        const reason = joinRefusal(target, state.sessions.find((s) => s.id === sid)!, projectName);
        if (reason) return refused(reason);
      }
    }
    await workspace.arrangement.setElsewhere(Object.fromEntries(moving.map((sid) => [sessionField(sid, 'group'), groupId])));
    return { status: 200, body: { moved: moving } };
  }
  return null;
}

/** Where a session another computer makes at this window's word is put in the view (`placeElsewhere`). */
export interface ElsewherePlacement {
  /**
   * Why `groupId` cannot hold a session of `projectId` (the project as the window lists it; null when the request names
   * none, so only that the group is still there is checked), or null when it can.
   */
  refusal: (projectId: string | null, groupId: string | null) => Promise<string | null>;
  /** Puts the session there: its group is the account's arrangement, as a move of a session elsewhere is. */
  put: (sessionId: string, groupId: string | null) => Promise<void>;
}

/**
 * A session another computer makes at this window's word (a New session started there, Move to project for a session
 * there): the group chosen in the window is one of the view's, which that computer may not have, so it is not sent
 * there. It is checked here before anything is asked, by the rule of a move of this computer's own (`Workspace.handoff`),
 * and set as the account's arrangement once the new session is answered.
 */
export function placeElsewhere(workspace: Pick<Workspace, 'view' | 'arrangement'>): ElsewherePlacement {
  return {
    async refusal(projectId, groupId) {
      if (groupId === null) return null;
      const group = (await workspace.view()).groups.find((g) => g.id === groupId);
      if (!group) return 'That group is no longer in the sidebar. Choose another group, or none.';
      return projectId === null || fitsGroup(group, { startedIn: projectId, landedIn: null }) ? null : `“${group.name}” is a group in another project than the one the session moves to.`;
    },
    put: (sessionId, groupId) => workspace.arrangement.setElsewhere({ [sessionField(sessionId, 'group')]: groupId }),
  };
}
