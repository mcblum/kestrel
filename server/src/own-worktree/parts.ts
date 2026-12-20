// Delegated parts in worktrees of their own (shared/own-worktree.ts): what Kestrel does at their start (the caller's
// work committed by `callerPlan`'s rule, the commit they branch from), when a turn of theirs ends (their head kept, the
// line their report adds) and when the orchestrator calls `merge_part`. The rules and words are in shared/; this reads
// git and the workspace and carries them out. delegation.ts calls it.
import { existsSync } from 'node:fs';
import { headCommit, oneAtATime } from '../git.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { archiveScope } from '@kestrel/agent-host/shared/session-archive';
import { branchFrom, ownPlan, worktreeFacts } from '../delegate-elsewhere/carry.ts';
import { unknownSession, type ChildElsewhere, type ElsewhereFrom, type ElsewhereRecord } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import {
  conflictTold, partOfAnother, intoDirtyOverlap, intoGuestWriting, intoNoBranch, intoNoWorktree, intoUnderWay, mergedTold, notAPart, notYourPart,
  notYourWorktree, ownCommitMessage, ownReportLine, partDirty, partNoBranch, partNotReported, partWorking, unchangedSinceConflict, writerBusy,
  type OwnWorktree, type PartElsewhere, type PartMerge,
} from '@kestrel/agent-contract/shared/own-worktree';
import { alreadyIn, dirtyPaths, fetchPart, filesTheMergeChanges, ignoredPaths, mergeInto, pathsInTheWay, trialMergeHere, type TrialMerge } from './merge.ts';
import type { Link, Session, SessionState, Workstream } from '@kestrel/agent-contract/model';

/** The tool's name as agents read it in the report line. */
export const MERGE_TOOL = 'merge_part';

export interface PartsDeps {
  /** Every session of this computer, archived ones included. */
  sessions(): Promise<readonly Session[]>;
  relations(): Promise<{ links: readonly Link[]; workstreams: readonly Workstream[] }>;
  /** Starting or in a turn (the live record), whatever the row says yet. */
  working(id: string): boolean;
  /** The guest writing in a host's worktree now, if any (delegation.ts `writerIn`). */
  writerIn(hostId: string, sessions: readonly Session[]): { title: string; id: string } | null;
  /** The session whose worktree `callerId` works in: its host when it is a guest, else itself. */
  worktreeOwnerOf(callerId: string): string;
  setOwnWorktree(id: string, own: OwnWorktree): Promise<void>;
  /** This computer's children on other computers (shared/delegate-elsewhere.ts): parts there among them. */
  elsewhere(): Promise<ElsewhereRecord>;
  /** A part on another computer's record changed (how a merge went). */
  setPartElsewhere(childId: string, part: PartElsewhere): Promise<void>;
  /**
   * A session the account's view knows that is neither this computer's nor a child this computer started elsewhere: its
   * title, the computer it runs on and the session that started it (by the account's links). Null when none knows it.
   */
  accountSession(id: string): Promise<{ title: string; machine: string; starter: { id: string; title: string } | null } | null>;
  /** A session on another computer's state as its head here says it; null when no head was read. */
  headState(id: string): Promise<SessionState | null>;
  /** Kestrel's scratch folder: where an older git tries a merge in a throwaway worktree. */
  scratch(): string;
  /** How the merge is tried; this computer's git decides (`trialMergeHere`). Replaced in tests. */
  trial?: (worktree: string, into: string, part: string, scratch: string) => Promise<TrialMerge>;
  now(): number;
}

/** What `mergeNow` needs of a part, wherever it ran: its name, branch and head, and where its record is written. */
interface Mergeable {
  title: string;
  branch: string;
  head: string;
  own: OwnWorktree;
  save(own: OwnWorktree): Promise<void>;
}

const onDisk = (s: Session | undefined): s is Session & { worktreePath: string } => !!s && !!s.worktreePath && !s.worktreeDiscarded && existsSync(s.worktreePath);

export class OwnWorktreeParts {
  constructor(private readonly deps: PartsDeps) {}

  /**
   * Whether the parts can branch from the host's worktree now, by `callerPlan`'s rule; refused with the reason. Read
   * only: asked before the approval card, and again by `branch`.
   */
  async check(host: Session, project: string, callerId: string, sessions: readonly Session[]): Promise<void> {
    if (!onDisk(host)) throw new Refused('This session has no worktree on disk now, so there is no commit to branch from. A reply in it checks it out again; then delegate again.');
    const plan = await ownPlan(host.worktreePath, project);
    if (plan.kind === 'refused') throw new Refused(plan.reason);
    const writer = this.deps.writerIn(host.id, sessions);
    if (plan.kind === 'branch' && plan.commit && writer && writer.id !== callerId) throw new Refused(writerBusy(writer.title));
  }

  /** The caller's changed files committed on its branch (one commit for all the call's parts), and where they start. */
  async branch(host: Session, project: string, callerId: string, title: string): Promise<ElsewhereFrom> {
    await this.check(host, project, callerId, await this.deps.sessions());
    const path = host.worktreePath!;
    return oneAtATime(path, async () => {
      const plan = await ownPlan(path, project);
      if (plan.kind !== 'branch') throw new Refused(plan.kind === 'refused' ? plan.reason : 'There is no branch to start the part from.');
      return branchFrom(path, plan, ownCommitMessage(title));
    });
  }

  /** A part's turn ended: its head is kept, and the line its report to the caller adds (branch, commit, how to merge). */
  async turnEnded(part: Session): Promise<string | null> {
    const own = part.ownWorktree;
    if (!own) return null;
    const head = onDisk(part) ? await headCommit(part.worktreePath).catch(() => null) : null;
    if (head && head !== own.head) await this.deps.setOwnWorktree(part.id, { ...own, head });
    return ownReportLine(onDisk(part) ? part.branch : null, head, own.from, MERGE_TOOL);
  }

  /**
   * `merge_part`: a finished part's branch merged into the branch of the worktree it came from, by that worktree's
   * session. Tried first in git's object store: a conflict changes nothing and is recorded; a clean one is committed.
   */
  async merge(callerId: string, partId: string): Promise<string> {
    const sessions = await this.deps.sessions();
    const part = sessions.find((s) => s.id === partId);
    if (!part) {
      const away = (await this.deps.elsewhere()).children.find((c) => c.childId === partId);
      if (away) return this.mergeElsewhere(callerId, away, sessions);
      throw new Refused(await this.unknownPart(callerId, partId));
    }
    const own = part.ownWorktree;
    if (!own) throw new Refused(notAPart(part.title, part.id));
    const { links, workstreams } = await this.deps.relations();
    const scope = archiveScope(callerId, partId, links, workstreams);
    if (scope !== 'started' && scope !== 'workstream') throw new Refused(notYourPart(part.title));
    const into = sessions.find((s) => s.id === own.intoId);
    if (this.deps.worktreeOwnerOf(callerId) !== own.intoId) throw new Refused(notYourWorktree(part.title, into?.title ?? own.intoId));
    if (part.state === 'running' || part.state === 'attention' || this.deps.working(partId)) throw new Refused(partWorking(part.title));
    if (!onDisk(part) || !part.branch) throw new Refused(partNoBranch(part.title));
    const left = await dirtyPaths(part.worktreePath);
    if (left.length > 0) throw new Refused(partDirty(part.title, left));
    if (!onDisk(into)) throw new Refused(intoNoWorktree(into?.title ?? 'The session it came from'));
    const writer = this.deps.writerIn(into.id, sessions);
    if (writer && writer.id !== callerId) throw new Refused(intoGuestWriting(writer.title));
    const worktree = part.worktreePath;
    const branch = part.branch;
    return oneAtATime(into.worktreePath, async () => this.mergeNow({ title: part.title, branch, head: await headCommit(worktree), own, save: (next) => this.deps.setOwnWorktree(part.id, next) }, into));
  }

  /**
   * Why a part neither this computer runs nor started elsewhere cannot be merged by the caller. A part's record is kept
   * by the computer of the session that started it, and its branch merges into that session's worktree there, by that
   * session (one writer per worktree), wherever the part ran: a part of the caller's workstream started by another
   * session is merged by that session, asked with ask_session. Only a session no computer of the account has published
   * is said to be unknown.
   */
  private async unknownPart(callerId: string, partId: string): Promise<string> {
    const known = await this.deps.accountSession(partId);
    if (!known) return unknownSession(partId);
    if (!known.starter || known.starter.id === callerId) return notAPart(known.title, partId);
    return partOfAnother(known.title, known.machine, known.starter.title, known.starter.id);
  }

  /**
   * `merge_part` for a part on another computer (its record here, `ChildElsewhere.part`): the same checks as for one
   * here, as far as this computer can know them; its branch fetched from `origin` at the commit its report named; then
   * the same trial and merge.
   */
  private async mergeElsewhere(callerId: string, child: ChildElsewhere, sessions: readonly Session[]): Promise<string> {
    const title = child.title;
    const part = child.part;
    if (!part) throw new Refused(notAPart(title, child.childId));
    const { links, workstreams } = await this.deps.relations();
    const scope = archiveScope(callerId, child.childId, links, workstreams);
    if (scope !== 'started' && scope !== 'workstream') throw new Refused(notYourPart(title));
    const into = sessions.find((s) => s.id === part.intoId);
    if (this.deps.worktreeOwnerOf(callerId) !== part.intoId) throw new Refused(notYourWorktree(title, into?.title ?? part.intoId));
    const state = await this.deps.headState(child.childId);
    if (state === 'running' || state === 'attention') throw new Refused(partWorking(title));
    if (!part.branch || !part.head) throw new Refused(partNotReported(title, child.machine.name));
    if (!onDisk(into)) throw new Refused(intoNoWorktree(into?.title ?? 'The session it came from'));
    const writer = this.deps.writerIn(into.id, sessions);
    if (writer && writer.id !== callerId) throw new Refused(intoGuestWriting(writer.title));
    const { branch, head } = part as PartElsewhere & { branch: string; head: string };
    return oneAtATime(into.worktreePath, async () => {
      await fetchPart(into.worktreePath, title, branch, head, child.machine.name);
      return this.mergeNow({ title, branch, head, own: part, save: (next) => this.deps.setPartElsewhere(child.childId, { ...part, ...next }) }, into);
    });
  }

  private async mergeNow(part: Mergeable, into: Session & { worktreePath: string }): Promise<string> {
    const { own, head } = part;
    const path = into.worktreePath;
    const facts = await worktreeFacts(path);
    if (facts.underWay) throw new Refused(intoUnderWay(facts.underWay));
    if (!facts.branch) throw new Refused(intoNoBranch);
    const intoHead = await headCommit(path);
    const record = (merge: Omit<PartMerge, 'at'>) => part.save({ ...own, head, merge: { ...merge, at: this.deps.now() } });
    if (await alreadyIn(path, head, intoHead)) {
      await record({ status: 'merged', head, into: intoHead });
      return mergedTold(part.title, part.branch, head, facts.branch, intoHead, true);
    }
    const last = own.merge;
    if (last?.status === 'conflict' && last.head === head && last.into === intoHead) throw new Refused(unchangedSinceConflict(part.title, last.files ?? []));
    const trial = await (this.deps.trial ?? trialMergeHere)(path, intoHead, head, this.deps.scratch());
    if (!trial.clean) {
      await record({ status: 'conflict', head, into: intoHead, files: trial.files });
      return conflictTold(part.title, part.branch, facts.branch, trial.files);
    }
    // Changed and untracked files, and ignored ones too: the trial merge is made in git's object store and never sees the
    // worktree, and git replaces an ignored file at a path the part started tracking without a word.
    const overlap = pathsInTheWay([...(await dirtyPaths(path)), ...(await ignoredPaths(path))], await filesTheMergeChanges(path, intoHead, head));
    if (overlap.length > 0) throw new Refused(intoDirtyOverlap(overlap));
    const commit = await mergeInto(path, head, part.branch);
    await record({ status: 'merged', head, into: commit });
    return mergedTold(part.title, part.branch, head, facts.branch, commit, false);
  }
}
