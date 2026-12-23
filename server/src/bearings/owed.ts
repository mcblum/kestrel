// What Bearings owes: derived every time, never queued or stored (docs/designs/bearings.md, section 6, "When it
// runs"). A session is owed when it is in scope (its latest activity at or after `since`), is one Bearings reads, is
// not working, has been quiet for the quiet minutes, and may have messages past its mark (its activity is later than
// what its reading covered). After a restart, a sleep or nothing stored at all, the same comparison finds the same
// work. Pure.
import type { Link, Session } from '@kestrel/agent-contract/core';
import { isChildLink } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import type { MomentMark } from '@kestrel/bearings';

/** Stands for "no project" in the kept-off list (as connect/link/held.ts names it). */
const NO_PROJECT = 'none';

export type Candidate = Pick<Session, 'id' | 'state' | 'startedIn' | 'landedIn' | 'updatedAt' | 'lastActivityAt' | 'review' | 'aside' | 'importedFrom' | 'purpose'>;

export interface OwedInput {
  /** This computer's sessions, archived ones included. */
  sessions: readonly Candidate[];
  links: readonly Pick<Link, 'parentId' | 'childId' | 'kind'>[];
  marks: ReadonlyMap<string, Pick<MomentMark, 'through' | 'reviewPostedAt'>>;
  since: number;
  includeImported: boolean;
  /** Project ids kept off Kestrel Connect (`none` for sessions with no project); empty with no account. */
  keptOff: readonly string[];
  now: number;
  quietMs: number;
}

export interface Owed {
  /** Owed now: in scope, readable, not working, quiet. Newest first. */
  due: string[];
  /** In scope with something past its mark, owed now or once it is quiet and not working, with its latest activity. Newest first. */
  pending: { id: string; activity: number }[];
}

/** An imported session that was never carried on: left out unless the user included imported sessions. */
const importedOnly = (s: Candidate): boolean => s.importedFrom !== undefined && s.importedFrom.continuedAt === undefined;

/** Why a session is never read, by its kind alone; null when it is one Bearings reads. */
function neverRead(s: Candidate, off: ReadonlySet<string>, includeImported: boolean): string | null {
  if (s.purpose === 'onboarding') return 'a scripted onboarding conversation';
  if (s.aside) return 'a sidebar';
  if (off.has(projectOfSession(s) ?? NO_PROJECT)) return 'kept off Kestrel Connect';
  if (!includeImported && importedOnly(s)) return 'imported';
  return null;
}

/** Review posts affect Bearings' coverage without changing a session's sidebar activity. */
export const bearingsActivityAt = (s: Candidate, marks: OwedInput['marks']): number =>
  Math.max(activityAt(s), s.review ? marks.get(s.id)?.reviewPostedAt ?? 0 : 0);

/** May have messages past its mark: never read, or active since its reading. */
export const hasNew = (s: Candidate, marks: OwedInput['marks']): boolean => {
  const mark = marks.get(s.id);
  return !mark || mark.through < bearingsActivityAt(s, marks);
};

export const isWorking = (s: Pick<Session, 'state'>): boolean => s.state === 'running' || s.state === 'attention';

/** Which sessions Bearings reads at all, under these choices: never a sidebar, a kept-off project's, an imported one unless included, or a `delegate` child whose parent is read. */
export function readableSessions(input: Pick<OwedInput, 'sessions' | 'links' | 'keptOff' | 'includeImported'>): Candidate[] {
  const off = new Set(input.keptOff);
  const byId = new Map(input.sessions.map((s) => [s.id, s]));
  const parentOf = new Map(input.links.filter(isChildLink).map((l) => [l.childId, l.parentId]));
  return input.sessions.filter((s) => {
    if (neverRead(s, off, input.includeImported)) return false;
    const parent = byId.get(parentOf.get(s.id) ?? '');
    // Its outcome is in its parent's conversation, when that is read.
    return !(parent && !parent.review && neverRead(parent, off, input.includeImported) === null);
  });
}

export function owedSessions(input: OwedInput): Owed {
  const pending = readableSessions(input)
    .filter((s) => bearingsActivityAt(s, input.marks) >= input.since && hasNew(s, input.marks))
    .sort((a, b) => bearingsActivityAt(b, input.marks) - bearingsActivityAt(a, input.marks) || (a.id < b.id ? -1 : 1));
  const due = pending.filter((s) => !isWorking(s) && input.now - activityAt(s) >= input.quietMs).map((s) => s.id);
  return { due, pending: pending.map((s) => ({ id: s.id, activity: bearingsActivityAt(s, input.marks) })) };
}
