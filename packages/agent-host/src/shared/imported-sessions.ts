// An imported session (docs/designs/import.md, sections 4 and 5): the rules that tell one apart and
// say where it is drawn and when it is sent. Each is said once here; nothing else decides them. Pure.
import type { ImportedFrom, Session } from '@kestrel/agent-contract/model';
import { recencyOf, newestFirst as newestFirstKey } from '@kestrel/agent-contract/shared/session-order';
import type { Timed } from '@kestrel/agent-contract/shared/session-order';

type Marked = { importedFrom?: Pick<ImportedFrom, 'continuedAt' | 'filedAt'> };

/** Whether the session was brought in from an agent's own store, continued since or not. */
export const isImported = (session: Marked): boolean => session.importedFrom !== undefined;

/** What says where an imported session is drawn: its mark and the project it is in. */
type Placed = Marked & Pick<Session, 'startedIn'>;

/**
 * Whether the session is drawn under IMPORTED: imported, in no project, and neither continued nor filed.
 * An imported session that has a project is drawn under that project from the moment it is imported, like
 * any session of it (Matt, 2026-11-29, after trying the first rule, which held every import under IMPORTED
 * until it was continued or filed). The first message the user sends in it makes it an ordinary session
 * for good (`ImportedFrom.continuedAt`, set in the same write as its `agentSessionId`, step 6); filing it
 * (`ImportedFrom.filedAt`, issue 96) draws it in the project it was filed in, or with the sessions of no
 * project. The one rule: everything that says where a session is drawn asks it.
 */
export const inImported = (session: Placed): boolean => session.importedFrom !== undefined && !session.startedIn && session.importedFrom.continuedAt === undefined && session.importedFrom.filedAt === undefined;

/** Why an imported session cannot be filed, or null when it can: one that was never imported, or was continued, is an ordinary session. */
export function fileRefusal(session: Pick<Session, 'title'> & Marked): string | null {
  if (!session.importedFrom) return `"${session.title}" was not imported, so it is filed by where its work is, not by hand.`;
  if (session.importedFrom.continuedAt !== undefined) return `"${session.title}" was carried on in Kestrel, so it is an ordinary session now and is filed by where its work is.`;
  return null;
}

/**
 * What a session's row says of where it came from while it was imported and not carried on yet: "Imported
 * from Claude Desktop", in its hover card and on the project page, wherever it is drawn. Null otherwise.
 */
export const importedMark = (session: { importedFrom?: Pick<ImportedFrom, 'origin' | 'continuedAt'> }): string | null =>
  session.importedFrom && awaitsContinuing(session) ? `Imported from ${session.importedFrom.origin}` : null;

/**
 * What stands behind a stored session:
 * - `agent`: a session Kestrel started an agent for (`agentSessionId` is stored: its id, or null before the agent gave one), resumed when the user writes;
 * - `imported`: brought in from an agent's store and not continued yet: its conversation is stored, no agent has it;
 * - `sample`: sample data, or a session that never got as far as an agent.
 * The one rule: `loadRecord` and the refusal of a reply both ask it.
 */
export type SessionSource = 'agent' | 'imported' | 'sample';

export function sessionSource(session: Pick<Session, 'importedFrom'>, agentSessionId: string | null | undefined): SessionSource {
  // Not continued yet is imported whatever its stored conversation says: `continuedAt` and the copy's id are written together (`Workspace.markImportContinued`).
  if (awaitsContinuing(session)) return 'imported';
  if (agentSessionId !== undefined) return 'agent';
  return 'sample';
}

/**
 * Imported and not carried on in Kestrel yet: no agent has it, its first message continues it (step 6), and
 * nothing of it can be forked. Filing it does not change that; only the first message does.
 */
export const awaitsContinuing = (session: Marked): boolean => session.importedFrom !== undefined && session.importedFrom.continuedAt === undefined;

/** Where the first message of an imported session made it work, against where its conversation was had (design section 6). */
export interface ContinuedAt {
  /** The folder the source worked in, as the import kept it; null when it did not say. */
  oldFolder: string | null;
  /** Where it works now. */
  directory: string;
  /** A worktree was made for it. */
  newWorktree: boolean;
  /** The old folder still has changes that were not committed. */
  uncommittedLeft: boolean;
}

const differs = (where: ContinuedAt): where is ContinuedAt & { oldFolder: string } => where.oldFolder !== null && where.oldFolder !== where.directory;

/**
 * The lines under the import card when the first message is sent, only those that are true. `shown` words a
 * folder for a person (`tildePath`). The one wording, for the conversation; `continuedForAgent` tells the agent.
 */
export function continuedLines(where: ContinuedAt, shown: (path: string) => string): string[] {
  if (!differs(where)) return [];
  return [
    ...(where.newWorktree ? [`It now works in a new worktree. The conversation still names ${shown(where.oldFolder)}.`] : []),
    ...(where.uncommittedLeft ? ['Changes that were not committed in the old folder are still there, not here.'] : []),
  ];
}

/** What the agent is told with that first turn when it works in a new worktree, so it does not go looking in the old folder. Null otherwise. */
export function continuedForAgent(where: ContinuedAt): string | null {
  if (!differs(where) || !where.newWorktree) return null;
  return `This conversation was started outside Kestrel, in ${where.oldFolder}. It now works in a new worktree, ${where.directory}: read and change files there, not in ${where.oldFolder}, which the conversation still names.`;
}

/** Why an imported session cannot take a message now and is not carried on: its source is gone. One wording. */
export const sourceGoneRefusal = (title: string, origin: string): string =>
  `"${title}" cannot be carried on: ${origin} no longer has its conversation on this computer (it was deleted or cleaned up since the import). What was imported stays here to read.`;

/** How many imported sessions the sidebar's IMPORTED section lists before "Show more". */
export const IMPORTED_SHOWN = 5;

type Ordered = Timed & Marked;
type Listed = Ordered & Placed;

/** Newest first by the one recency rule (shared/session-order.ts). */
const byRecency = (a: Ordered, b: Ordered): number => newestFirstKey({ ...recencyOf(a), createdAt: a.createdAt, id: a.id }, { ...recencyOf(b), createdAt: b.createdAt, id: b.id });

/**
 * The IMPORTED section, from the sessions in sight (archived ones are not): the newest
 * `IMPORTED_SHOWN` by the recency rule, and how many more "Show more" opens. Empty: the section is
 * not drawn. A session listed here is drawn nowhere else in the sidebar (`importedIds`).
 */
export function importedSection<T extends Listed>(sessions: readonly T[], shown = IMPORTED_SHOWN): { rows: T[]; more: number } {
  const all = sessions.filter(inImported).sort(byRecency);
  return { rows: all.slice(0, shown), more: Math.max(0, all.length - shown) };
}

/**
 * What the IMPORTED section draws: folded, only the open session; open, the first few and the open session wherever it
 * comes. Collapsing never hides where you are, as in every other section.
 */
export function importedSidebarRows<T extends Listed & { id: string }>(sessions: readonly T[], activeId: string | null, open: boolean, shown = IMPORTED_SHOWN): { rows: T[]; more: number } {
  const all = importedSection(sessions, Infinity).rows;
  const rows = all.filter((s, i) => s.id === activeId || (open && i < shown));
  return { rows, more: open ? all.length - rows.length : 0 };
}

/** The sessions the sidebar draws under IMPORTED, which the sessions of no project leave out. */
export const importedIds = (sessions: readonly ({ id: string } & Placed)[]): Set<string> => new Set(sessions.filter(inImported).map((s) => s.id));

/**
 * The order owed conversations are sent to Kestrel Connect in (design section 9a): every other
 * session first, by the recency rule, so an import never delays a conversation in use; then the
 * imported ones not yet continued (`awaitsContinuing`, in a project or not), newest first.
 */
export function sendOrder(a: Ordered, b: Ordered): number {
  const waiting = Number(awaitsContinuing(a)) - Number(awaitsContinuing(b));
  return waiting !== 0 ? waiting : byRecency(a, b);
}

/**
 * The Import page's Imported tab, newest first: every imported session not yet continued, in a project or
 * not, archived ones too (`importedListRows`). Wider than IMPORTED, which holds only those with no project.
 */
export const notContinued = <T extends Ordered>(sessions: readonly T[]): T[] => sessions.filter(awaitsContinuing).sort(byRecency);

// ---- claude.ai chats (design section 8) -----------------------------------------------------

/** Whether the session is a claude.ai chat, imported from the account's export: carried on as a handoff to a new session, never forked. */
export const isClaudeChat = (session: { importedFrom?: Pick<ImportedFrom, 'origin'> }): boolean => session.importedFrom?.origin === 'Claude';

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * The import card's lines about what a claude.ai chat lost on the way, only those that are true, worded
 * once for the card in the chat and in the session that carries it on: "2 pictures and 1 file were not in
 * the export", "1 earlier version of a message was left out".
 */
export function notCarriedLines(n: { pictures: number; files: number; versions: number } | undefined): string[] {
  if (!n) return [];
  const missing = [...(n.pictures > 0 ? [counted(n.pictures, 'picture', 'pictures')] : []), ...(n.files > 0 ? [counted(n.files, 'file', 'files')] : [])];
  const total = n.pictures + n.files;
  return [
    ...(missing.length ? [`${missing.join(' and ')} ${total === 1 ? 'was' : 'were'} not in the export.`] : []),
    ...(n.versions > 0 ? [`${counted(n.versions, 'earlier version of a message was', 'earlier versions of messages were')} left out.`] : []),
  ];
}

/** The card's line in the session that carries a chat on: which chat, and how much of it the attached file left out. */
export function carriesOnLines(chat: string, cutMessages: number | undefined): string[] {
  return [
    `Carries on “${chat}”: the earlier conversation is attached to the first message.`,
    ...(cutMessages ? [`The chat was too long for one file, so its first ${counted(cutMessages, 'message was', 'messages were')} left out of it.`] : []),
  ];
}

/** The message box of an imported claude.ai chat before it is carried on: what sending does. */
export const CHAT_CARRY_PLACEHOLDER = 'Carry this chat on: your message starts a new session with the earlier conversation attached…';

/** Why an imported chat that went on in a new session takes no more messages, naming where it went on. One wording. */
export const chatWentOnRefusal = (title: string, wentOnIn: string | null): string =>
  wentOnIn ? `“${title}” went on in “${wentOnIn}”. Write there: this chat is kept as it was.` : `“${title}” was carried on in Kestrel already. It is kept as it was.`;

// ---- a compacted conversation (design section 3, "A compacted conversation"; Matt, 2026-11-29) ------------

/** The marker's line where an agent compacted an imported conversation: what the agent's interface gave starts here. */
export const compactedLine = (agentLabel: string): string => `${agentLabel} compacted this conversation here. The earlier messages were not brought in.`;
/** The marker's one action: the summary file, opened in a tab. */
export const OPEN_SUMMARY = 'Open summary';
/** Said after the line when the summary was longer than Kestrel keeps. */
export const SUMMARY_CUT = 'Its summary was cut short.';
