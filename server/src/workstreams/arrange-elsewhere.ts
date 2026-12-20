// A workstream another computer of the account holds, viewed and arranged from here (Matt, 2026-12-20: "one account, one
// view"; CLAUDE.md, "no operation is only for the computer that holds the item"). Its name, its objective and whether it
// is archived are the account's arrangement (`w|<id>|…`, shared/account-arrangement.ts): set here as this computer's own
// are, through the same route, with nothing asked of the computer that holds it, which takes them from the account when
// it next reads it. Archiving it is checked here first by the same rule as there (`archiveRefusal`, against the sessions
// as this window draws them). Its status, Stop all, delete and its membership are live operations carried out by the
// computer that holds it.
//
//   PATCH /api/workstreams/:id   { name?, objective?, archived?, sessions?, receipt? }   204, or 200 { changed } with receipt
import type { WorkspaceState, Workstream } from '@kestrel/agent-contract/model';
import { archiveRefusal, workstreamName, WORKSTREAM_NAME_MAX, WORKSTREAM_OBJECTIVE_MAX, workstreamObjective } from '@kestrel/agent-contract/shared/workstreams';
import { Refused } from '@kestrel/agent-contract/refused';
import type { FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import { workstreamField } from '../shared/account-arrangement.ts';
import { archiveElsewhere, archivesOnAccount } from '../arrange-elsewhere.ts';
import type { Workspace } from '../workspace.ts';

/** The fields of a workstream's PATCH that are the account's view of it. */
const VIEW_KEYS = ['name', 'objective', 'archived', 'sessions', 'receipt'] as const;

/** Whether a PATCH changes only the account's view of a workstream (and so is carried out here for one held elsewhere). */
export function isViewPatch(patch: Record<string, unknown>): boolean {
  const keys = Object.keys(patch);
  return keys.length > 0 && keys.every((k) => (VIEW_KEYS as readonly string[]).includes(k)) && keys.some((k) => k === 'name' || k === 'objective' || k === 'archived');
}

/** The account's fields a view PATCH sets, checked as the route checks a workstream of this computer's. */
export function viewFields(workstream: Pick<Workstream, 'id' | 'name' | 'sessionIds' | 'archivedAt'>, patch: Record<string, unknown>, sessions: WorkspaceState['sessions']): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string' || patch.name.length > WORKSTREAM_NAME_MAX * 4) throw new Refused(`name must be text of at most ${WORKSTREAM_NAME_MAX} characters.`);
    const name = workstreamName(patch.name);
    if (!name) throw new Refused('A workstream needs a name.');
    out[workstreamField(workstream.id, 'name')] = name;
  }
  if (patch.objective !== undefined) {
    if (typeof patch.objective !== 'string' || patch.objective.length > WORKSTREAM_OBJECTIVE_MAX) throw new Refused(`objective must be text of at most ${WORKSTREAM_OBJECTIVE_MAX} characters.`);
    out[workstreamField(workstream.id, 'objective')] = workstreamObjective(patch.objective);
  }
  if (patch.archived !== undefined) {
    if (typeof patch.archived !== 'boolean') throw new Refused('archived must be true or false.');
    if (patch.archived) {
      const refusal = archiveRefusal(workstream, sessions);
      if (refusal) throw new Refused(refusal);
    }
    out[workstreamField(workstream.id, 'archived')] = patch.archived ? true : null;
  }
  return out;
}

/**
 * Carries out a view PATCH of a workstream another computer holds, here: its fields set on the account at once. A restore
 * with `sessions: true` brings back its sessions archived on the account with it, as a restore there does. Answers what
 * the route answers: `changed` (whether an archive changed anything) for a receipt.
 */
export async function arrangeWorkstreamElsewhere(workspace: Pick<Workspace, 'arrangement' | 'view' | 'state' | 'account'>, workstream: Workstream, patch: Record<string, unknown>): Promise<{ changed: boolean }> {
  const view = await workspace.view();
  const fields = viewFields(workstream, patch, view.sessions);
  const wasArchived = workstream.archivedAt != null;
  await workspace.arrangement.setElsewhere(fields);
  if (patch.archived === false && patch.sessions === true) {
    const archived = new Set(view.archived.sessions.map((s) => s.id));
    for (const id of workstream.sessionIds) if (archived.has(id) && (await archivesOnAccount(workspace, id))) await archiveElsewhere(workspace, id, false);
  }
  return { changed: patch.archived === undefined ? false : patch.archived !== wasArchived };
}
