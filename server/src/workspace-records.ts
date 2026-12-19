// The session record and the checks `Workspace` writes go through: new rows, inherited tags, tree limits.
import type { ReviewMark } from '@kestrel/agent-contract/shared/review-requests';
import { randomUUID } from 'node:crypto';
import { limitMessage, type DelegationLimits } from './limits.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { depthOf, rootOf, subtreeIds } from '@kestrel/agent-contract/tree';
import type { Agent, ImportedFrom, Link, Project, Session, SessionState } from '@kestrel/agent-contract/model';
import type { Persistence, StoredDetail } from './persistence/types.ts';
import type { AsideOf } from '@kestrel/agent-contract/shared/asides';

export interface NewSession {
  jobRun?: Session['jobRun'];
  /** The agent of the book that runs it (Session.ranBy). */
  ranBy?: Session['ranBy'];
  /** Set only at creation, by `delegate` (Session.ownWorktree). */
  ownWorktree?: Session['ownWorktree'];
  id?: string;
  title: string;
  agent: Agent;
  startedIn: string | null;
  startedFolderId?: string | null; // which of `startedIn`'s directories; null where it has none
  groupId?: string | null;
  state?: SessionState;
  note?: string;
  branch?: string | null;
  worktreePath?: string | null;
  landedIn?: string | null;
  /** A review of somebody else's request (shared/review-requests.ts). */
  review?: ReviewMark;
  /** A sidebar about a finding (shared/asides.ts). */
  aside?: AsideOf;
  /** A guest: the session whose worktree it works in (Session.hostId). */
  hostId?: string;
  /** Started from Set up this computer's Ask the agent (Session.purpose). */
  purpose?: Session['purpose'];
  /** The agent it teaches (Session.teaches). */
  teaches?: string;
  /** The factory whose foreman it is (Session.foremanOf). */
  foremanOf?: string;
}

export interface DelegateTask {
  id?: string;
  projectId: string | null;
  folderId?: string | null; // which of the project's directories; null where it has none
  brief: string;
  agent?: Agent;
  /** Short title for the child; defaults to the brief. */
  title?: string;
  /** The child is a guest in this session's worktree (Session.hostId). */
  hostId?: string;
  /** The child works in a worktree of its own, branched from here (Session.ownWorktree; shared/own-worktree.ts). */
  ownWorktree?: Session['ownWorktree'];
  /** The agent of the book that runs it (Session.ranBy). */
  ranBy?: Session['ranBy'];
}

export const EMPTY_DETAIL: StoredDetail = { messages: [], files: [], agentOutput: '', kestrelTools: 'connected' };
export const LIVE: readonly SessionState[] = ['running', 'attention'];

/** Write a new session row, stamped with `now`. */
export async function insertSession(tx: Persistence, s: NewSession, now: number): Promise<Session> {
  const session: Session = {
    id: s.id ?? randomUUID(),
    title: s.title,
    agent: s.agent,
    state: s.state ?? 'running',
    note: s.note ?? '',
    startedIn: s.startedIn,
    startedFolderId: s.startedFolderId ?? null,
    landedIn: s.landedIn ?? null,
    worktreePath: s.worktreePath ?? null,
    branch: s.branch ?? null,
    worktreeDiscarded: false,
    groupId: s.groupId ?? null,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    ...(s.review ? { review: s.review } : {}),
    ...(s.aside ? { aside: s.aside } : {}),
    ...(s.hostId ? { hostId: s.hostId } : {}),
    ...(s.ownWorktree ? { ownWorktree: s.ownWorktree } : {}),
    ...(s.jobRun ? { jobRun: s.jobRun } : {}),
    ...(s.ranBy ? { ranBy: s.ranBy } : {}),
    ...(s.purpose ? { purpose: s.purpose } : {}),
    ...(s.purpose === 'teach' && s.teaches ? { teaches: s.teaches } : {}),
    ...(s.purpose === 'foreman' && s.foremanOf ? { foremanOf: s.foremanOf } : {}),
  };
  await tx.insertSession(session);
  return session;
}

/**
 * A session brought in from an agent's own store (docs/designs/import.md, section 5): the source's
 * title and dates, the matched project or none, no worktree or branch, `landedIn` unset (filing comes
 * from git evidence, which an import has none of), idle, and its conversation built once.
 */
export interface ImportedSession {
  id?: string;
  agent: Agent;
  title: string;
  startedIn: string | null;
  startedFolderId: string | null;
  createdAt: number;
  lastActivityAt: number;
  importedFrom: ImportedFrom;
  /** Archived when the source says so. */
  archived: boolean;
  /** The stored conversation, with no `agentSessionId` until it is continued. */
  detail: StoredDetail;
}

/** The row of an imported session. Its record changed last when its source did: nothing about the import counts as activity. */
export function importedRecord(s: ImportedSession): Session {
  return {
    id: s.id ?? randomUUID(),
    title: s.title,
    agent: s.agent,
    state: 'done',
    note: '',
    startedIn: s.startedIn,
    startedFolderId: s.startedIn ? s.startedFolderId : null,
    landedIn: null,
    worktreePath: null,
    branch: null,
    worktreeDiscarded: false,
    groupId: null,
    createdAt: s.createdAt,
    updatedAt: s.lastActivityAt,
    lastActivityAt: s.lastActivityAt,
    importedFrom: s.importedFrom,
  };
}

/** A child starts with its parent's tags, copied: tagging the parent later does not reach it. */
export async function copyTags(tx: Persistence, fromId: string, toIds: readonly string[]): Promise<void> {
  const tags = await tx.tagsOf(fromId);
  if (tags.length > 0) for (const id of toIds) await tx.setTags(id, tags);
}

/** A project's name by id, for refusals; empty when there is none. */
export const projectNamer = (projects: readonly Project[]) => (id: string): string => projects.find((p) => p.id === id)?.name ?? '';

/** Refused when adding `adding` live sessions to the caller's tree would pass the live-session limit. */
export function checkLive(limits: DelegationLimits, callerId: string, adding: number, sessions: readonly Pick<Session, 'id' | 'state'>[], links: readonly Link[]): void {
  const tree = new Set(subtreeIds(rootOf(callerId, links), links));
  const live = sessions.filter((s) => tree.has(s.id) && LIVE.includes(s.state)).length;
  if (live + adding > limits.maxLiveSessionsPerTree) throw new Refused(limitMessage.tooManyLive(limits, live));
}

/** The depth and live-session limits in force for children of `parentId`. */
export function checkLimits(limits: DelegationLimits, parentId: string, adding: number, sessions: readonly Pick<Session, 'id' | 'state'>[], links: readonly Link[]): void {
  if (depthOf(parentId, links) + 1 > limits.maxDepth) throw new Refused(limitMessage.tooDeep(limits));
  checkLive(limits, parentId, adding, sessions, links);
}

/**
 * What archiving a session archives: it, and the sessions under it that are in sight. The stored links are walked
 * through one that is already out of sight (archived itself, or with its group or project), so what is under it is
 * found; that one is left as it is: it gets no flag of its own and no archive script, and comes back with its group.
 */
export function archivePlanOf(id: string, links: readonly Link[], inSight: ReadonlySet<string>): string[] {
  return subtreeIds(id, links).filter((each) => each === id || inSight.has(each));
}

/** Refused while a session inside what is being archived (the session, the group's, the project's) is still working. */
export function refuseWhileWorking(kind: 'session' | 'project' | 'group', id: string, sessions: readonly Pick<Session, 'id' | 'title' | 'state' | 'groupId' | 'startedIn' | 'landedIn'>[], along: readonly string[] = []): void {
  // A session goes with the sessions under it (Matt, 2026-11-28; `along`), so one of those still at work holds it too.
  const tree = kind === 'session' ? new Set([id, ...along]) : null;
  const within = sessions.filter((s) => (tree ? tree.has(s.id) : kind === 'group' ? s.groupId === id : s.startedIn === id || s.landedIn === id));
  const busy = within.filter((s) => LIVE.includes(s.state));
  if (busy.length > 0) throw new Refused(busy.length === 1 ? `"${busy[0]!.title}" is still working. Stop it before archiving.` : `${busy.length} sessions here are still working. Stop them before archiving.`);
}
