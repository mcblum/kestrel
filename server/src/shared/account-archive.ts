// A session's archive, as the account's (issue 123; docs/designs/account-sessions.md, 6.2). Pure and browser-safe.
//
// The field `s|<id>|archived` of the arrangement says what the account wants of a session: true, archived; null (a
// clear, still stamped), not archived; a set-back (`{ refused, by }`, arrangement-setback.ts), not archived because the
// computer the session runs on could not archive it. No entry at all says nothing. The field is on the session archived
// in its own right only: an archive of a session takes the sessions under it along (shared/archive.ts, `along`) and gives
// them no field.
//
// Every device draws a session by one rule (`accountArchive`), and the computer a session runs on carries out what the
// rule says when it differs from what it has (`archiveActions`), so every device ends up drawing what that computer has:
//
// - Its own field archived: archived.
// - Else it is taken along by an archive above it: the top session its computer's archive took it with (`archivedWith`),
//   or, while it is not archived there, a session above it by `delegate` links on the same computer. It is archived when
//   that one is archived in its own right and was archived after its own field was last set: a Restore of it alone,
//   later, wins over its top's archive, and the top's archive wins over the "not archived" it had before.
// - Else, with its own field set, not archived; with none, what its computer says (the head's `archived`).
//
// So a Restore of the top from another device, before its computer acted on it, draws the sessions its archive took along
// restored with it, while one archived on its own earlier (its own field archived) stays archived.
import type { Link } from '@kestrel/agent-contract/model';
import type { FieldValue, Fields, Stamped } from '@kestrel/agent-contract/shared/arrangement';
import { asSetBack } from './arrangement-setback.ts';

/** The field a session's archive is. */
export const archivedField = (sessionId: string): string => `s|${sessionId}|archived`;

/** As many sessions as an archive's `agreed` list may name; one that names more is refused where it is asked (`tooManyAgreed`), never shortened. */
export const ARCHIVE_AGREED_MAX = 200;
/** Why an archive agreed for more sessions than a field names is refused: the limit, and how many were asked. */
export const tooManyAgreed = (asked: number): string =>
  `That archive is of ${asked} sessions, and an archive of a session on another computer can name at most ${ARCHIVE_AGREED_MAX}. Nothing was archived. Archive some of the sessions under it first, then ask again.`;
const AGREED_ID_MAX = 200;

/**
 * The sessions an archive was agreed for, when whoever set the field was told of exactly these (an agent's
 * `archive_session`: the session and those under it, as its `archiveScope` and its card named them). The computer the
 * session runs on refuses the archive when its own plan would take more, as an archive here does. Null for an archive
 * with no such list (the user's own click takes whatever is under it).
 */
export function agreedOf(value: FieldValue | undefined): string[] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const agreed = (value as Readonly<Record<string, FieldValue>>).agreed;
  if (!Array.isArray(agreed)) return null;
  // Never shortened: a list is read whole (a field's own size bounds it), so the owner checks its plan against all of it.
  return agreed.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < AGREED_ID_MAX);
}

/** The value that archives a session: true, or `{ agreed }` when the archive is for exactly these sessions. */
export const archivedValue = (agreed?: readonly string[]): FieldValue => (agreed ? { agreed: [...new Set(agreed)] } : true);

/** What a value of the field means: true archived, false not archived, undefined nothing said (no entry, or a value no rule knows). */
export function archiveMeaning(value: FieldValue | undefined): boolean | undefined {
  if (value === true || agreedOf(value)) return true;
  if (value === null || asSetBack(value)) return false;
  return undefined;
}

/**
 * Local to each computer's book, never sent: set once this computer has compared its archives with the book. Until
 * then (its first pass after it learned to take archives) a session it has archived all along is stamped as from before
 * the account (`archiveSetAt`), so a Restore another device set meanwhile is not beaten by an archive older than it.
 */
export const ARCHIVES_COMPARED = 'm|archives';

/** `setAt` for `stampChanges` with the archives of a first comparison stamped as from before the account. */
export const archiveSetAt = (book: Fields | null, baseline: number, inner: (key: string) => number | undefined) => (key: string): number | undefined =>
  key.startsWith('s|') && key.endsWith('|archived') && !book?.[ARCHIVES_COMPARED] ? baseline : inner(key);

/**
 * What this computer has now (`current`, compared with the book) with the book's own value kept where it already says
 * archived: an archive agreed for a list (`{ agreed }`) that this computer carried out is not stamped again as `true`.
 */
export function keepArchivedValues(current: Readonly<Record<string, FieldValue>>, book: Fields | null): Readonly<Record<string, FieldValue>> {
  if (!book) return current;
  let out: Record<string, FieldValue> | null = null;
  for (const [key, value] of Object.entries(current)) {
    const held = book[key]?.[1];
    if (value !== true || held === true || !agreedOf(held)) continue;
    out ??= { ...current };
    out[key] = held!;
  }
  return out ?? current;
}

/**
 * What the computer a session runs on says of it: archived there, and when an archive of another session took it along,
 * that session (its `along`). `on`: the computer, so a session is only taken along by one on the same computer.
 */
export interface ArchiveFact {
  archived?: boolean;
  archivedWith?: string;
  /**
   * Out of sight there with its project or group, which is archived (whether or not it is archived itself too): a
   * container's archive is not the session's, so no field of the session (a Restore of it) brings it back into sight.
   */
  withContainer?: boolean;
  on?: string;
}

type ArchiveLink = Pick<Link, 'parentId' | 'childId' | 'kind'>;

/** The stamped entry when it says something. */
const said = (fields: Fields | null, id: string): { at: number; archived: boolean } | null => {
  const entry: Stamped | undefined = fields?.[archivedField(id)];
  const meaning = entry ? archiveMeaning(entry[1]) : undefined;
  return entry && meaning !== undefined ? { at: entry[0], archived: meaning } : null;
};

/**
 * The one rule, for every session at once: `(id) => archived`. `fields`: the account's arrangement as held here (null
 * when none); `facts`: what each session's computer says (a head, or this computer's own record); `links`: how the
 * sessions were started, as the drawing has them (only `delegate` links count, as an archive's plan).
 */
export function accountArchive(fields: Fields | null, facts: ReadonlyMap<string, ArchiveFact>, links: readonly ArchiveLink[]): (id: string) => boolean {
  const parentOf = new Map<string, string>();
  for (const l of links) if (l.kind === 'delegate' && !parentOf.has(l.childId)) parentOf.set(l.childId, l.parentId);
  /** Archived in its own right, and from when (a fact with no field is as old as anything: it wins over an older field below it). */
  const ownRight = (id: string): { at: number; agreed?: string[] } | null => {
    const entry = said(fields, id);
    // An archive agreed for a list takes only those along: one under it that is not on the list stays in sight, as
    // its computer will refuse the archive rather than take it.
    const agreed = entry?.archived ? agreedOf(fields?.[archivedField(id)]?.[1]) : null;
    if (entry) return entry.archived ? { at: entry.at, ...(agreed ? { agreed } : {}) } : null;
    const fact = facts.get(id);
    return fact?.archived && !fact.archivedWith && !fact.withContainer ? { at: Number.POSITIVE_INFINITY } : null;
  };
  /** The sessions whose archive would take it along: the one that did, or those above it on its computer. */
  const takers = (id: string): string[] => {
    const fact = facts.get(id);
    if (fact?.archived && fact.archivedWith) return [fact.archivedWith];
    const out: string[] = [];
    const seen = new Set([id]);
    for (let up = parentOf.get(id); up !== undefined && !seen.has(up); up = parentOf.get(up)) {
      const above = facts.get(up);
      if (!above || above.on !== fact?.on) break;
      seen.add(up);
      out.push(up);
    }
    return out;
  };
  const memo = new Map<string, boolean>();
  return (id) => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const own = said(fields, id);
    const fact = facts.get(id);
    if (fact?.withContainer) {
      memo.set(id, true);
      return true;
    }
    const since = own?.at ?? Number.NEGATIVE_INFINITY;
    // A top this computer knows nothing of (its head not here): the session's own computer is taken at its word.
    const unknownTop = Boolean(fact?.archived && fact.archivedWith && !facts.has(fact.archivedWith) && !said(fields, fact.archivedWith));
    const takenAlong = unknownTop || takers(id).some((t) => {
      const top = ownRight(t);
      return top !== null && top.at >= since && (!top.agreed || top.agreed.includes(id));
    });
    const archived = own?.archived === true || takenAlong || (!own && Boolean(fact?.archived && !fact.archivedWith));
    memo.set(id, archived);
    return archived;
  };
}

/** A session of this computer's as the owner's take reads it: archived here, and by which archive. */
export interface OwnSessionArchive {
  id: string;
  archived?: boolean;
  archivedWith?: string;
}

/** An archive the computer a session runs on could not carry out, set back on the account: for whoever makes it news. */
export interface ArchiveRefusal {
  sessionId: string;
  title: string;
  reason: string;
  /** The computer that refused, as the set-back names it. */
  by: string;
  /** The set-back's stamp. */
  at: number;
}

/** One archive or restore this computer carries out to hold the account's: `on` true archives the session (and those under it, by its plan). */
export interface ArchiveAction {
  id: string;
  on: boolean;
  /** For an archive: the sessions it was agreed for (`agreedOf`); refused when its plan here would take more. */
  agreed?: string[];
}

/**
 * What this computer carries out to have its sessions as the account draws them (`accountArchive`): an archive of each
 * session whose own field says archived and that is not archived here in its own right (those under it go along by its
 * plan, so a session drawn archived only because one above it is gets none of its own; one an archive above took along,
 * whose own field says archived too, is made archived in its own right, so a Restore of the one above leaves it), then a restore of each session archived here that the
 * account draws not archived. `stays`: a session that is not on the account (kept off, a sidebar) is never changed by it.
 */
export function archiveActions(fields: Fields, sessions: readonly OwnSessionArchive[], stays: (id: string) => boolean): ArchiveAction[] {
  const shared = sessions.filter((s) => !stays(s.id));
  const facts = new Map<string, ArchiveFact>(shared.map((s) => [s.id, { archived: Boolean(s.archived), ...(s.archivedWith ? { archivedWith: s.archivedWith } : {}) }]));
  // No links: a session archived here has none (its link is dropped with it), and only those are restored by the rule.
  const drawn = accountArchive(fields, facts, []);
  const archives = shared
    .filter((s) => (!s.archived || s.archivedWith) && said(fields, s.id)?.archived === true)
    .map((s): ArchiveAction => {
      const agreed = agreedOf(fields[archivedField(s.id)]?.[1]);
      return { id: s.id, on: true, ...(agreed ? { agreed } : {}) };
    });
  const restores = shared.filter((s) => s.archived && !drawn(s.id)).map((s) => ({ id: s.id, on: false }));
  return [...archives, ...restores];
}

/**
 * The field of a session of this computer as it compares with the book (`fieldsOfLocal`): true archived in its own
 * right, null not archived, and nothing for one an archive of another took along (its top's field says it).
 */
export function ownArchiveValue(session: Pick<OwnSessionArchive, 'archived' | 'archivedWith'>): FieldValue | undefined {
  if (!session.archived) return null;
  return session.archivedWith ? undefined : true;
}

/** Who took each session along: session id -> the top session whose archive took it (shared/archive.ts, `along`). */
export function archivedWithOf(along: Readonly<Record<string, readonly string[]>> | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const [top, ids] of Object.entries(along ?? {})) for (const id of ids) if (!out.has(id)) out.set(id, top);
  return out;
}
