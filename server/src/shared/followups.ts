// Followups across sessions (design/bearings-followups/): a checklist made from one finished reply is kept on the
// message that started its turn (runtime `updateFollowup`), and listed here for the Bearings Followups tab, the Daily
// brief's Still open links and the pinned followup beside every page. One rule builds that list (`followupsView`) and
// one finds the followup a Still open moment came from (`followupForMoment`). Pure; types and functions only.
import type { Followup } from '../model.ts';
import { projectOfSession } from './project-groups.ts';

/** What the server keeps for one followup, beside the copy on the turn's first message. */
export interface FollowupEntry extends Followup {
  sessionId: string;
  /** The id of the message that started the turn: the key of the followup within its session. */
  turn: string;
  /** Other user messages in this turn that Bearings can use as exchange anchors. */
  anchors?: string[];
  /** The id of the reply's last message, to open the session at the reply it came from; null when it had none. */
  replyId: string | null;
  /** When it was first made, ms since 1970. */
  at: number;
}

/** One followup as every view draws it. */
export interface FollowupRow extends FollowupEntry {
  /** `followupId(sessionId, turn)`. */
  id: string;
  /** The source session's title now. */
  sessionTitle: string;
  /** The project the source session is filed under; null for none. */
  projectId: string | null;
  /** The source session is archived (it still opens). */
  archived: boolean;
}

/** Pushed whole on its own channel (`{ type: 'followups', view }`) and answered by `GET /api/followups`. */
export interface FollowupsView {
  rows: FollowupRow[];
  /** The pinned followup's id, drawn beside every page until it is closed; null for none. */
  pinned: string | null;
}

export const EMPTY_FOLLOWUPS: FollowupsView = { rows: [], pinned: null };

export const followupId = (sessionId: string, turn: string): string => JSON.stringify([sessionId, turn]);

export interface FollowupSession {
  id: string;
  title: string;
  landedIn: string | null;
  startedIn: string | null;
}

/** Every followup whose session still exists, newest first; the pin only while its followup is listed. */
export function followupsView(entries: readonly FollowupEntry[], live: readonly FollowupSession[], archived: readonly FollowupSession[], pinned: string | null): FollowupsView {
  const sessions = new Map<string, { session: FollowupSession; archived: boolean }>();
  for (const session of archived) sessions.set(session.id, { session, archived: true });
  for (const session of live) sessions.set(session.id, { session, archived: false });
  const rows = entries.flatMap((entry): FollowupRow[] => {
    const found = sessions.get(entry.sessionId);
    if (!found || !entry.items.length) return [];
    return [{ ...entry, id: followupId(entry.sessionId, entry.turn), sessionTitle: found.session.title, projectId: projectOfSession(found.session), archived: found.archived }];
  }).sort((a, b) => b.at - a.at);
  return { rows, pinned: pinned && rows.some((row) => row.id === pinned) ? pinned : null };
}

/** How many of a followup's items are checked. */
export const doneCount = (followup: Followup): number => followup.items.filter((item) => item.checked).length;

/** The checklist created from this exact exchange in the Daily brief. */
export function followupForMoment(rows: readonly FollowupRow[], moment: { sessionId: string; ref: { from: string } }): FollowupRow | null {
  return rows.find(row => row.sessionId === moment.sessionId && (row.turn === moment.ref.from || row.anchors?.includes(moment.ref.from))) ?? null;
}

/** The text of a new session started from one item (Start session), and of a question about it (Ask a question). */
export function itemPrompt(kind: 'start' | 'ask', row: Pick<FollowupRow, 'title' | 'sessionTitle'>, item: string, typed: string): string {
  const context = `This is from the followup "${row.title}", made from a reply in the session "${row.sessionTitle}".`;
  return kind === 'start'
    ? `${typed.trim()}\n\n${context}`
    : `${context} I have a question about its item "${item}":\n\n${typed.trim()}`;
}
