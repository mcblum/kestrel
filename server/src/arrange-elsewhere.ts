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
import type { SessionView, WorkspaceState } from './model.ts';
import { sessionField } from './shared/account-arrangement.ts';
import { addTag, parseTag, removeTag } from './shared/tags.ts';
import { joinRefusal } from './shared/project-groups.ts';
import { decodedSegment } from './request-fields.ts';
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
