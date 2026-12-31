// The followups as another device of the account reads and changes them (kestrel-connect.md, "Followups, queued messages
// and imports on a phone"; Matt, 2026-12-23). What stays on this computer is what stays off the account's book
// (shared/account-followups.ts `travelling`): a checklist of a session or project kept off Kestrel Connect, and one whose
// text has a key shape.
import { Refused } from '@kestrel/agent-contract/core';
import { ASIDE_REFUSAL } from '@kestrel/agent-contract/connect';
import type { FollowupRow, FollowupsView } from '@kestrel/factories';
import { holdsAKey } from '../shared/account-followups.ts';
import { parentsIn, shownOverConnect } from '../shared/connect-visibility.ts';
import type { Workspace } from '../workspace.ts';
import type { FollowupsService } from './service.ts';

/** A followup as a phone reads it: the row the window has, less its session's title and the plan of its run, which no phone draws yet. */
export type PhoneFollowup = Omit<FollowupRow, 'sessionTitle' | 'plan'>;

/** At most this many of one session's followups go with its page, and this much of them as JSON: the newest. */
export const PHONE_FOLLOWUPS_MAX = 50;
export const PHONE_FOLLOWUPS_MAX_BYTES = 1024 * 1024;

export const FOLLOWUP_STAYS = 'This followup looks like it holds a key, so it is not shown to a phone or changed from one.';
export const FOLLOWUP_EDIT_HOLDS_KEY = 'That text looks like it holds a key, so it was not saved. Take the key out and save again.';
export const FOLLOWUP_KEPT_OFF = 'That followup is kept off Kestrel Connect.';

/** One session's followups as they are now, newest first. */
export function phoneFollowupsOf(view: FollowupsView, sessionId: string): PhoneFollowup[] {
  const newest = view.rows.filter((row) => row.sessionId === sessionId && !holdsAKey(row)).slice(0, PHONE_FOLLOWUPS_MAX).map(({ sessionTitle: _title, plan: _plan, ...row }) => row);
  let bytes = 0;
  const over = newest.findIndex((row) => (bytes += Buffer.byteLength(JSON.stringify(row))) > PHONE_FOLLOWUPS_MAX_BYTES);
  return over < 0 ? newest : newest.slice(0, over);
}

export interface FollowupsOverConnectDeps {
  workspace: Pick<Workspace, 'state' | 'view'>;
  followups: Pick<FollowupsService, 'view'> & Partial<Pick<FollowupsService, 'letGoOf'>>;
  keptOff: ((project: string | null) => boolean) | null;
}

/** What decides whether another device is shown a followup: where it came from, and whether its text has a key shape. */
type Source = Pick<FollowupRow, 'sessionId' | 'projectId'> & { key: boolean };
const sourceOf = (row: FollowupRow): Source => ({ sessionId: row.sessionId, projectId: row.projectId, key: holdsAKey(row) });

/** Why another device is not shown a followup, or null when it is. */
async function whyNotShown(deps: FollowupsOverConnectDeps, row: Source, phone: boolean): Promise<string | null> {
  if (row.sessionId === null) {
    if (deps.keptOff?.(row.projectId)) return FOLLOWUP_KEPT_OFF;
  } else {
    const [state, view] = await Promise.all([deps.workspace.state(), deps.workspace.view()]);
    const own = [...state.sessions, ...state.archived.sessions].find((s) => s.id === row.sessionId);
    if (phone && (own ?? view.sessions.find((s) => s.id === row.sessionId))?.aside) return ASIDE_REFUSAL;
    if (own && !shownOverConnect(own, deps.keptOff ?? undefined, parentsIn(state))) return FOLLOWUP_KEPT_OFF;
  }
  return row.key ? FOLLOWUP_STAYS : null;
}

/** Whether a followup is on this computer only (shared/account-followups.ts `travelling`): a sidebar's never travels either. */
export const followupStays = async (deps: FollowupsOverConnectDeps, row: FollowupRow): Promise<boolean> => (await whyNotShown(deps, sourceOf(row), true)) !== null;

/** Refuses a followup another device is not shown. One that is not listed is left to the operation's own words. */
export async function checkFollowupShown(deps: FollowupsOverConnectDeps, id: string, phone: boolean): Promise<void> {
  const row = (await deps.followups.view()).rows.find((r) => r.id === id);
  // One let go of here can still be asked for its run.
  const gone = row ? null : await deps.followups.letGoOf?.(id);
  const source = row ? sourceOf(row) : gone ? { sessionId: gone.session, projectId: gone.project, key: gone.key } : null;
  if (!source) return;
  const why = await whyNotShown(deps, source, phone);
  if (why) throw new Refused(why);
}

/** Refuses an edited checklist whose words have a key shape: saved, it would leave the account and the phone at once. */
export function checkEditTravels(edit: Record<string, unknown>): void {
  const words = (value: unknown): string => (typeof value === 'string' ? value : '');
  const items = (Array.isArray(edit.items) ? edit.items : []).map((item: unknown) => {
    const { text, context, notes } = (item ?? {}) as Record<string, unknown>;
    return { text: words(text), context: words(context), notes: words(notes), checked: false };
  });
  if (holdsAKey({ title: words(edit.title), description: words(edit.description), items })) throw new Refused(FOLLOWUP_EDIT_HOLDS_KEY);
}
