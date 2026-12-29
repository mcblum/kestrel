// Brings a run's finished work together (docs/designs/kestrel.md, "Finished work, combined"). `combine` settles what goes
// in, on the computer that runs the list: it reads each session's branch where it is, has it pushed when the combining
// session runs elsewhere, and writes the combination on the plan before anything is started. The background pass starts
// its session, under the id written down, so a stop of Kestrel never starts a second one.
//
// Nothing is left out in silence: a branch that cannot be reached, or work that is not committed, blocks the combination
// and is named. When the session hands its branch in (`handIn`, on whichever computer it runs), Kestrel looks for itself
// that every commit is in it, that nothing else is, and that it holds the base branch as it is now. Only then is the pull
// request offered, and by what the user granted the run alone (`offerCombined`).
import { randomUUID } from 'node:crypto';
import type { ToolResult } from '@kestrel/agent-contract';
import { Refused, type CombineAside, type CombinePart, type FollowupPlan, type PlanCombine, type Project, type Session } from '@kestrel/agent-contract/core';
import type { Machine } from '@kestrel/agent-contract/computers';
import { unknownThere } from '@kestrel/agent-contract/connect';
import { startMayHaveHappened } from '@kestrel/agent-contract/delegation';
import { defaultFolder, holdsKey } from '@kestrel/agent-contract/projects';
import { boxesOf, hasStepsToStart, isSameWork, combinedBody, combinedTitle, combinePrompt, combineStand, combiningNow, inScope, isComplete, layoutOf, policyInForce, standingCombines, unaskedWork, workToCombine, type CombineScope, type DoneWork, type FollowupRow, type ItemAccount, type UnaskedWork } from '@kestrel/factories';
import { Runner } from '../background/runner.ts';
import { git } from '../repository/git-run.ts';
import { isAncestor } from '../git.ts';
import { dirtyPaths } from '../own-worktree/merge.ts';
import { execRunner } from '../pull-requests/github.ts';
import { remoteHead } from '../pull-requests/push.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import { asBranchState, foreignCommits, freshBase, type BranchState, type PlainWork } from './branch-state.ts';
import type { FollowupRuns } from './runs.ts';
import type { FollowupsService } from './service.ts';

const SETTLE_MS = 200;
const ROOM_AGAIN_MS = 60_000;
/** A push of a large branch may take this long. */
const BRANCH_MS = 150_000;
const WORDS_MAX = 2000;
/** How long the turn that takes in the base branch may take to begin. */
const BASE_ASKED_MS = 60_000;
const HOST_READ_MS = 20_000;

export const NOTHING_TO_COMBINE = 'There is no finished work to bring together there that is not in a pull request already.';
const NO_GIT_FOLDER = (project: string): string => `${project} has no folder with git on this computer any more, so its work cannot be brought together here.`;
export const COMBINE_NOT_YOURS = 'followup_combine is only for the session that orchestrates a followup’s run, and for the one Kestrel started to bring its work together.';
export const baseNotTaken = (base: string): string => `Another pull request of this run was merged into ${base}, and this one’s session ended its turn without taking that in. Ask it to merge ${base} into its branch, then turn Autopilot on again.`;
export const baseNotPushed = (base: string): string => `Another pull request of this run was merged into ${base}. This one’s session took that in, but its branch was not pushed. Ask it to push, then turn Autopilot on again.`;
export const COMBINE_INCOMPLETE = 'Not all the confirmed work there is done yet. Kestrel tells you when it is. Only the user may ask for an earlier pull request.';

/** Who a refusal is for: an agent goes by a session's id, the user by its title. */
type Reader = 'agent' | 'user';

const uncommittedWords = ({ uncommitted: { count, files } }: BranchState): string => `it has ${count} ${count === 1 ? 'file' : 'files'} not committed (${files.join(', ')})`;

/** The work Kestrel chose to combine by itself is not the same any more, or its orchestrator is at it again: it is looked at afresh, and nothing is said of it. */
export class WorkChanged extends Error {}

interface Unasked {
  work: UnaskedWork;
  mayGo: () => Promise<boolean>;
}

/** A session's finished work, and where its branch is. */
interface ReadWork {
  d: DoneWork;
  state: BranchState | PlainWork | { why: string };
}

export class RunCombiner {
  private readonly runner: Runner<void>;
  private readonly offs: (() => void)[];
  /** Combinations being settled now, by followup and project: the branches are read before anything is written. */
  private readonly settling = new Set<string>();
  /** When a start nobody answered was last asked of. */
  private readonly unsure = new Map<string, number>();
  /** The folder on the other computer such a start named: asked again, it is the same start. */
  private readonly startedIn = new Map<string, string>();
  /** The sessions asked to take in a base branch, with where it and their own branch were, and when. */
  private readonly askedForBase = new Map<string, number>();

  constructor(private readonly workspace: Workspace, private readonly runtime: SessionRuntime, private readonly lists: FollowupsService, private readonly runs: FollowupRuns) {
    this.runner = new Runner<void>({ name: 'followup combinations', failure: 'could not start bringing a followup’s work together', pass: () => this.pass(), registry: workspace.background });
    const soon = () => this.runner.later(SETTLE_MS);
    this.offs = [lists.onChange(soon), workspace.onChange(soon)];
    soon();
  }

  async close(): Promise<void> {
    for (const off of this.offs) off();
    await this.runner.close();
  }

  /** Whether what goes into a combination of a project's work is being settled now. */
  isSettling(id: string, project: string): boolean {
    return this.settling.has(JSON.stringify([id, project]));
  }

  /** `followup_combine`, by whoever calls it: the orchestrator asks for a combination, the combining session hands it in. */
  async tool(sessionId: string, args: { project?: string; track?: string; items?: string[]; finished?: { title?: string; checks: string }; problem?: string }): Promise<ToolResult> {
    try {
      if (args.finished || args.problem !== undefined) return { text: args.finished ? await this.handIn(sessionId, args.finished) : await this.gaveUp(sessionId, args.problem!) };
      return { text: await this.asked(sessionId, args) };
    } catch (error) {
      if (error instanceof Refused) return { isError: true, text: error.message };
      throw error;
    }
  }

  private async asked(sessionId: string, args: { project?: string; track?: string; items?: string[] }): Promise<string> {
    const run = await this.runs.orchestrator.runOf(sessionId);
    if (!run) throw new Refused(COMBINE_NOT_YOURS);
    const { row, track: own } = run;
    const plan = row.plan!;
    const facts = await this.runs.plans.facts(row);
    const layout = layoutOf(plan, row, facts);
    const boxes = boxesOf(layout).filter((b) => b.by === 'session' && b.project && (own === null || b.track === own));
    const { projects } = await this.workspace.view();
    const inRun = [...new Set(boxes.map((b) => b.project!))];
    const named = (args.project ?? '').trim().toLowerCase();
    const project = named ? inRun.find((id) => id === args.project || projects.find((p) => p.id === id)?.name.toLowerCase() === named) : inRun.length === 1 ? inRun[0] : undefined;
    const names = inRun.map((id) => projects.find((p) => p.id === id)?.name ?? id).join(', ');
    if (!project) throw new Refused(inRun.length ? `Say which project: ${names}.` : 'No step of this run works in a project.');
    const track = args.track?.trim() ? layout.tracks.find((t) => t.id === args.track || t.name?.toLowerCase() === args.track!.trim().toLowerCase()) : null;
    if (track === undefined) throw new Refused(`There is no track “${args.track}” in this run.`);
    if (own !== null && track && track.id !== own) throw new Refused('You orchestrate another track. Leave this one to its own orchestrator.');
    // One with a track of its own brings that together; the whole repository is the run's session's, unless the policy goes by the track.
    const scope: CombineScope = { project, track: track?.id ?? own, ...(args.items?.length ? { items: args.items } : {}) };
    const byUser = this.runtime.recordOf(sessionId)?.turnByUser === true;
    if (!byUser) {
      const { combine } = policyInForce(plan);
      if (combine === 'track' && !scope.track) throw new Refused('In this run each track has a pull request of its own. Name the track.');
      if (combine === 'repository' && own !== null) throw new Refused('In this run a repository’s work goes into one pull request, which the run’s own session brings together.');
      if (combine === 'repository' && track) throw new Refused('In this run a repository’s work goes into one pull request. Leave out the track.');
      if (scope.items || !isComplete(layout.tracks.flatMap((t) => t.boxes).filter((b) => inScope(b, scope)), facts)) throw new Refused(COMBINE_INCOMPLETE);
    }
    const made = await this.combine(row.id, scope, byUser ? 'user' : 'orchestrator', 'agent');
    return `${this.said(made)} Its session reports on the plan. End your turn unless something above needs the user.`;
  }

  private said(made: PlanCombine): string {
    const left = made.left.map((l) => `${l.session}: ${l.why}`);
    return `Kestrel is bringing the work of ${made.parts.length} ${made.parts.length === 1 ? 'session' : 'sessions'} together in session ${made.id}.${left.length ? ` Left out: ${left.join('; ')}.` : ''}`;
  }

  /** Settles what goes into a combination and writes it down; the pass starts it. Refused, and written down as blocked, when a part cannot go in. */
  async combine(id: string, scope: CombineScope, by: 'orchestrator' | 'user', reader: Reader = 'user'): Promise<PlanCombine> {
    return this.settleOnce(id, scope, by, reader);
  }

  /**
   * The same for work nobody asked about (unasked.ts). Throws `WorkChanged` when it is no longer exactly that work, up to
   * the write itself, or `mayGo` says no once the branches were read, which can take minutes.
   */
  async combineUnasked(id: string, work: UnaskedWork, mayGo: () => Promise<boolean>): Promise<PlanCombine> {
    return this.settleOnce(id, work.scope, 'kestrel', 'user', { work, mayGo });
  }

  private async settleOnce(id: string, scope: CombineScope, by: PlanCombine['by'], reader: Reader, unasked?: Unasked): Promise<PlanCombine> {
    const key = JSON.stringify([id, scope.project]);
    if (this.settling.has(key)) throw new Refused('That work is being brought together already.');
    this.settling.add(key);
    try {
      return await this.settle(id, scope, by, reader, unasked);
    } finally {
      this.settling.delete(key);
    }
  }

  private async settle(id: string, scope: CombineScope, by: PlanCombine['by'], reader: Reader, unasked?: Unasked): Promise<PlanCombine> {
    const under = (session: string) => (reader === 'agent' ? `, in session ${session}` : '');
    const row = await this.runs.plans.row(id);
    const facts = await this.runs.plans.facts(row);
    const plan = row.plan!;
    const busy = combiningNow(plan, facts, scope.project);
    if (busy) throw new Refused(`Work of that project is being brought together already${under(busy.id)}. Try again when it is done.`);
    const project = (await this.workspace.view()).projects.find((p) => p.id === scope.project);
    if (!project) throw new Refused('Its project is no longer available.');
    const work = workToCombine(plan, row, facts, scope);
    if (unasked && !isSameWork(unasked.work, { ...unasked.work, sessions: work.done })) throw new WorkChanged();
    // What the user named is brought in or said to be in the way; asked for whatever is finished, the rest goes later.
    if (scope.items && work.unfinished.length) throw new Refused(`This is not finished yet: ${await this.listed(work.unfinished, reader)}.`);
    const me = this.runtime.elsewhere?.here()?.id ?? null;
    const machineOf = await this.machines(me);
    const read = await Promise.all(work.done.map(async (d): Promise<ReadWork> => ({ d, state: await this.branch(d.session, false) })));
    const before = standingCombines(plan, facts).flatMap((c) => c.parts);
    const seen = this.sorted(read, before);
    // Where it is brought together follows from the work with a branch, and what has to be pushed from that.
    const at = seen.parts.length && !seen.blocked.length ? await this.destination(row, project, seen.parts, machineOf) : null;
    const isTaken = (session: string): boolean => !seen.blocked.length && seen.parts.some((p) => p.session === session) && machineOf(session) !== at;
    // Reading them can take minutes, and a push cannot be taken back: nothing leaves its computer for work that is not to go any more.
    if (unasked && read.some((r) => isTaken(r.d.session)) && !(await this.isStill(id, unasked))) throw new WorkChanged();
    const pushed = await Promise.all(read.map(async (r): Promise<ReadWork> => (isTaken(r.d.session) ? { ...r, state: await this.branch(r.d.session, true) } : r)));
    const { parts, blocked, left: out } = this.sorted(pushed, before);
    const left = [...work.left, ...(scope.items ? [] : work.unfinished), ...out];
    const isNothing = !blocked.length && !parts.length;
    // Said once and kept, so work that changed nothing does not read as waiting for a pull request.
    if (isNothing && !left.some((l) => l.settled && !this.isSettled(plan, l))) throw new Refused(left.length ? `${NOTHING_TO_COMBINE} ${await this.listed(left, reader)}.` : NOTHING_TO_COMBINE);
    const made: PlanCombine = { id: randomUUID(), project: scope.project, track: scope.track, by, at: Date.now(), state: blocked.length ? 'blocked' : isNothing ? 'nothing' : 'starting', ...(at ? { machine: at } : {}), parts: blocked.length ? [] : parts, left, ...(blocked.length ? { blocked } : {}) };
    if (unasked && !(await unasked.mayGo())) throw new WorkChanged();
    const now = await this.runs.plans.facts(row);
    await this.lists.plan(id, (current, list) => {
      if (!current) throw new Refused('This followup has no plan any more.');
      const other = combiningNow(current, now, scope.project);
      if (other) throw new Refused(`Work of that project is being brought together already${under(other.id)}. Try again when it is done.`);
      if (unasked && !unaskedWork(current, list, now).some((w) => isSameWork(w, unasked.work))) throw new WorkChanged();
      // One that never began says nothing any more once the same work is looked at again.
      const kept = Object.entries(current.combines ?? {}).filter(([, c]) => !(c.state === 'blocked' && !c.parts.length && c.project === scope.project && c.track === scope.track));
      return { ...current, combines: { ...Object.fromEntries(kept), [made.id]: made } };
    });
    if (isNothing) throw new Refused(`${NOTHING_TO_COMBINE} ${await this.listed(left, reader)}.`);
    if (blocked.length) throw new Refused(`Nothing was brought together, for some of the work cannot go in: ${await this.listed(blocked, reader)}. Settle that first, or ${reader === 'agent' ? 'ask the user whether to go on with the other items only' : 'combine the rest without it'}.`);
    return made;
  }

  /** Whether work nobody asked about is, as things are now, exactly what was looked at, and its orchestrator is still done with it. */
  private async isStill(id: string, { work, mayGo }: Unasked): Promise<boolean> {
    const row = await this.runs.plans.row(id);
    return Boolean(row.plan) && unaskedWork(row.plan!, row, await this.runs.plans.facts(row)).some((w) => isSameWork(w, work)) && (await mayGo());
  }

  /** What of the work goes in, what stays out and what is in the way, by where each branch is. */
  private sorted(read: readonly ReadWork[], before: readonly CombinePart[]): { parts: CombinePart[]; left: CombineAside[]; blocked: CombineAside[] } {
    const [parts, left, blocked]: [CombinePart[], CombineAside[], CombineAside[]] = [[], [], []];
    for (const { d, state } of read) {
      if ('plain' in state) left.push({ ...d, why: 'its folder has no git, so its work is where it was done', settled: true });
      else if ('why' in state) blocked.push({ ...d, why: state.why });
      else if (state.uncommitted.count) blocked.push({ ...d, why: uncommittedWords(state) });
      else if (!state.changed) left.push({ ...d, why: 'it changed no files', settled: true });
      else if (state.merged) left.push({ ...d, why: 'merged already', settled: true });
      else if (before.some((p) => p.session === d.session && p.sha === state.sha)) left.push({ ...d, why: 'in an earlier combination' });
      else parts.push({ ...d, branch: state.branch, sha: state.sha, ...(state.subjects.length ? { did: state.subjects } : {}) });
    }
    return { parts, left, blocked };
  }

  private isSettled(plan: FollowupPlan, aside: CombineAside): boolean {
    return Object.values(plan.combines ?? {}).some((c) => c.left.some((l) => l.settled && l.session === aside.session && aside.items.every((k) => l.items.includes(k))));
  }

  private async listed(asides: readonly CombineAside[], reader: Reader): Promise<string> {
    const title = await this.titles();
    return asides.map((a) => `“${title(a.session) ?? a.session}”${reader === 'agent' ? ` (${a.session})` : ''}: ${a.why}`).join('; ');
  }

  private async titles(): Promise<(id: string) => string | null> {
    const view = await this.workspace.view();
    const known = new Map([...view.archived.sessions, ...view.sessions].map((s) => [s.id, s.title]));
    return (id) => known.get(id) ?? null;
  }

  /** The computer each session is on, by id; null for this one. */
  private async machines(me: string | null): Promise<(session: string) => string | null> {
    const [view, state, elsewhere] = await Promise.all([this.workspace.view(), this.workspace.state(), this.workspace.elsewhere()]);
    const here = new Set([...state.sessions, ...state.archived.sessions].filter((s) => !s.runsOn).map((s) => s.id));
    const on = new Map([...view.archived.sessions, ...view.sessions].flatMap((s) => (s.runsOn ? [[s.id, s.runsOn] as const] : [])));
    const linked = new Map(elsewhere.children.map((c) => [c.childId, c.machine.id]));
    return (session) => {
      const at = here.has(session) ? null : (on.get(session) ?? linked.get(session) ?? null);
      return at === me ? null : at;
    };
  }

  /**
   * The folder with git on this computer that the work is brought together in: the one some of it was done in, else the
   * run's own, else the project's default. Another repository of the project may be a different one, so it is never taken.
   */
  private async gitFolder(row: FollowupRow, project: Project, parts: readonly CombinePart[]): Promise<string | null> {
    const { sessions, archived } = await this.workspace.state();
    const did = [...sessions, ...archived.sessions].filter((s) => s.startedIn === project.id && parts.some((p) => p.session === s.id));
    const run = project.id === row.projectId ? await this.runs.folderOf(row.runSessionId!) : undefined;
    const folders = [...did.map((s) => project.folders.find((f) => f.id === s.folderId) ?? defaultFolder(project)), project.folders.find((f) => f.path === run), defaultFolder(project)];
    return folders.find((f) => f?.isGit)?.path ?? null;
  }

  /** The computer the work is brought together on; null for this one. Without a folder with git here, one of those that did some of it. */
  private async destination(row: FollowupRow, project: Project, parts: readonly CombinePart[], machineOf: (session: string) => string | null): Promise<string | null> {
    if (!project.away && (await this.gitFolder(row, project, parts))) return null;
    const on = parts.map((p) => machineOf(p.session)).find((m): m is string => m !== null);
    if (!on) throw new Refused(NO_GIT_FOLDER(project.name));
    return on;
  }

  /**
   * The folder with git on another computer the work is brought together in, by its id there: the one some of it was done
   * in, asked right before the start, for the project's default there may be another by now. Refused when none is left,
   * since a session started without git could never hand anything in.
   */
  private async folderThere(combine: PlanCombine, machine: Machine, project: Project): Promise<string> {
    const machineOf = await this.machines(this.runtime.elsewhere?.here()?.id ?? null);
    let why: string | null = null;
    for (const { session } of combine.parts.filter((p) => machineOf(p.session) === machine.id)) {
      const state = await this.branch(session, false);
      if ('folder' in state && state.folder) return state.folder;
      if ('why' in state) why ??= state.why;
    }
    throw new Refused(why ? `The work cannot be brought together on ${machine.name}: ${why}.` : `${project.name} has no folder with git on ${machine.name} any more that this work was done in, so it cannot be brought together there.`);
  }

  /** Where a session's branch is, asked of the computer that has it; `why` when it cannot go in. */
  private async branch(session: string, push: boolean): Promise<BranchState | PlainWork | { why: string }> {
    const answer = await this.runtime.held.attempt('session.branch', { sessionId: session, ...(push ? { push: true } : {}) }, { timeoutMs: BRANCH_MS });
    if (!answer.ok) {
      const name = this.runtime.elsewhere?.computers().find((m) => m.id === answer.machine)?.name ?? 'Its computer';
      if (unknownThere('session.branch', answer.reason)) return { why: `${name} has an older Kestrel, which cannot say where the branch is. Update Kestrel there` };
      return { why: answer.reached ? answer.reason.replace(/\.$/, '') : `its branch cannot be reached: ${name} does not answer` };
    }
    try {
      return asBranchState(answer.result);
    } catch (error) {
      return { why: (error as Error).message.replace(/\.$/, '') };
    }
  }

  // -------------------------------------------------------------------------------------------------
  // Starting its session

  private async pass(): Promise<void> {
    const rows = (await this.lists.view()).rows.filter((r) => r.plan?.combines && r.runSessionId && !r.followupArchived);
    for (const row of rows) {
      await this.withdraw(row);
      const waiting = Object.values(row.plan!.combines!).filter((c) => c.state === 'starting');
      if (!waiting.length || !(await this.runs.isHere(row.id, row.runSessionId!))) continue;
      for (const combine of waiting) await this.begin(row, combine);
    }
  }

  private async write(id: string, combine: string, change: (c: PlanCombine) => PlanCombine): Promise<void> {
    await this.lists.plan(id, (plan) => (plan?.combines?.[combine] ? { ...plan, combines: { ...plan.combines, [combine]: change(plan.combines[combine]!) } } : plan));
  }

  private async begin(row: FollowupRow, combine: PlanCombine): Promise<void> {
    if (Date.now() - (this.unsure.get(combine.id) ?? 0) < ROOM_AGAIN_MS) return this.runner.later(ROOM_AGAIN_MS, undefined, { retry: true });
    const machine = combine.machine ? this.runtime.elsewhere?.computers().find((m) => m.id === combine.machine) ?? null : null;
    try {
      if (combine.machine && !machine) throw new Refused('Its computer is not on the account any more.');
      const state = await this.workspace.state();
      const made = [...state.sessions, ...state.archived.sessions].some((s) => s.id === combine.id);
      if (!made && !(await this.start(row, combine, machine))) return this.runner.later(ROOM_AGAIN_MS, undefined, { retry: true });
      this.unsure.delete(combine.id);
      this.startedIn.delete(combine.id);
      await this.write(row.id, combine.id, (c) => (c.state === 'starting' ? { ...c, state: 'combining' } : c));
    } catch (error) {
      if (error instanceof Refused && machine && error.message === startMayHaveHappened(machine.name)) {
        this.unsure.set(combine.id, Date.now());
        return this.runner.later(ROOM_AGAIN_MS, undefined, { retry: true });
      }
      this.startedIn.delete(combine.id);
      // The run was put away meanwhile: it waits as it is.
      if (error instanceof Refused && (await this.parentOf(row)) === 'archived') return;
      if (!(error instanceof Refused)) console.error('[kestrel] could not start bringing a followup’s work together', error instanceof Error ? error.message : error);
      await this.write(row.id, combine.id, (c) => (c.state === 'starting' ? { ...c, state: 'blocked', why: error instanceof Refused ? error.message : 'Something went wrong while its session was being started.' } : c));
    }
  }

  private async parentOf(row: FollowupRow): Promise<'there' | 'archived' | 'deleted'> {
    const { sessions, archived } = await this.workspace.state();
    return sessions.some((s) => s.id === row.runSessionId) ? 'there' : archived.sessions.some((s) => s.id === row.runSessionId) ? 'archived' : 'deleted';
  }

  /** The run's session, which is this one's parent, brought back or made again. False, and left as it is, while the run has steps that would start with it: it says so itself. */
  private async broughtBack(id: string): Promise<boolean> {
    const row = await this.runs.plans.row(id);
    if ((await this.parentOf(row)) !== 'there' && hasStepsToStart(row.plan!, row, await this.runs.plans.facts(row))) return false;
    await this.runs.revive(row);
    return true;
  }

  /** False while there is no room for another session, or its run is put away. */
  private async start(row: FollowupRow, combine: PlanCombine, machine: Machine | null): Promise<boolean> {
    const project = (await this.workspace.view()).projects.find((p) => p.id === combine.project) ?? null;
    if (!project) throw new Refused('Its project is no longer available.');
    if (machine && this.runtime.elsewhere?.keptOff().includes(project.id)) throw new Refused('Its project is kept off Kestrel Connect.');
    const folder = machine ? null : await this.gitFolder(row, project, combine.parts);
    if (!machine && !folder) throw new Refused(NO_GIT_FOLDER(project.name));
    // Room is counted from its parent: a deleted one is made again first, an archived one brought back only once there is some.
    if ((await this.parentOf(row)) === 'deleted' && !(await this.broughtBack(row.id))) return false;
    if (await this.runtime.delegation.planRoom(row.runSessionId!, machine ? null : project, folder ?? undefined)) return false;
    const folderThere = machine ? (this.startedIn.get(combine.id) ?? (await this.folderThere(combine, machine, project))) : null;
    if (!(await this.broughtBack(row.id))) return false;
    if (folderThere) this.startedIn.set(combine.id, folderThere);
    if ((await this.workspace.elsewhere()).children.some((c) => c.childId === combine.id)) await this.workspace.dropChildElsewhere(combine.id);
    const { agent, picked } = await this.runs.engine.builder(project, machine?.id ?? null);
    const text = (key: string): string => row.items.find((i) => i.key === key)?.text ?? key;
    await this.runtime.delegation.startPlanned(row.runSessionId!, {
      id: combine.id, title: `Combine the work in ${project.name}`.slice(0, 60), brief: combinePrompt(row, combine, text), project, machine, agent, picked, ...(folder ? { folder } : {}), ...(folderThere ? { folderThere } : {}), fromBase: true,
      linked: async () => undefined,
      validate: async () => {
        const now = (await this.runs.plans.row(row.id)).plan?.combines?.[combine.id];
        if (now?.state !== 'starting') throw new Refused('The plan changed while this was being started.');
      },
    });
    return true;
  }

  // -------------------------------------------------------------------------------------------------
  // Handing it in, on the computer that has the branch

  private async mine(sessionId: string): Promise<{ row: FollowupRow; combine: PlanCombine; session: Session & { worktreePath: string; branch: string } }> {
    const row = (await this.lists.view()).rows.find((r) => !r.followupArchived && r.plan?.combines?.[sessionId]);
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!row || !session) throw new Refused(COMBINE_NOT_YOURS);
    if (!session.worktreePath || !session.branch) throw new Refused('This session has no worktree of its own, so its work cannot be offered as a pull request.');
    return { row, combine: row.plan!.combines![sessionId]!, session: session as Session & { worktreePath: string; branch: string } };
  }

  private async gaveUp(sessionId: string, problem: string): Promise<string> {
    const { row, combine } = await this.mine(sessionId);
    if (combine.state === 'offered') throw new Refused('Its pull request is there already.');
    const why = problem.replace(/\s+/g, ' ').trim().slice(0, WORDS_MAX);
    if (!why) throw new Refused('Say what is in the way.');
    if (holdsKey(why)) throw new Refused('What is in the way looks like it holds a key. Say it without the key.');
    await this.write(row.id, sessionId, (c) => ({ ...c, state: 'blocked', why }));
    return 'Noted on the plan. The orchestrator is told. End your turn. If it is settled later, hand the branch in with finished.';
  }

  /** What is still missing from the branch, in words its session can act on; empty when it may be offered. */
  private async missing(worktree: string, branch: string, project: string, combine: PlanCombine): Promise<string[]> {
    const { base, tip, problem } = await freshBase(worktree, await this.runtime.gitDefaults.of(project));
    if (problem) throw new Refused(`Kestrel could not see whether ${base.name} moved on: ${problem}. Try again in a moment.`);
    const [head, own] = await Promise.all(['HEAD', `refs/heads/${branch}`].map((ref) => git(worktree, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true })));
    if (head!.trim() !== own!.trim()) return [`Check out ${branch}, the branch of this session, with all of the work on it.`];
    const dirty = await dirtyPaths(worktree);
    const lacks = (await Promise.all(combine.parts.map(async (p) => ((await isAncestor(worktree, p.sha, 'HEAD')) ? [] : [`${p.sha.slice(0, 12)} (${p.branch})`])))).flat();
    const foreign = lacks.length ? [] : await foreignCommits(worktree, branch, [tip, ...combine.parts.map((p) => p.sha)]);
    return [
      ...(dirty.length ? [`Commit or take back what is not committed: ${dirty.slice(0, 10).join(', ')}.`] : []),
      ...(lacks.length ? [`Merge these commits, which are not in the branch: ${lacks.join(', ')}.`] : []),
      ...((await isAncestor(worktree, tip, 'HEAD')) ? [] : [`${base.name} moved on, or was never in this branch. Merge ${base.ref.replace(/^refs\/(remotes|heads)\//, '')} (${tip.slice(0, 12)}) and run the checks again.`]),
      ...(foreign.length ? [`These commits are neither on ${base.name} nor of this work, and were not made here. Start the branch again from ${base.name} without them: ${foreign.slice(0, 5).join('; ')}.`] : []),
    ];
  }

  /**
   * Work its sessions committed after it was settled what goes in: the newer commits belong in it too. Refused, by name,
   * while any of it cannot be looked at or is being changed: what was brought together may then not be all of it.
   */
  private async movedOn(row: FollowupRow, combine: PlanCombine): Promise<CombinePart[]> {
    const machineOf = await this.machines(this.runtime.elsewhere?.here()?.id ?? null);
    const facts = await this.runs.plans.facts(row);
    const read = await Promise.all(combine.parts.map(async (part) => ({ part, now: await this.branch(part.session, machineOf(part.session) !== null) })));
    const inTheWay = read.flatMap(({ part, now }): CombineAside[] => {
      const why = 'plain' in now ? 'its folder has no git' : 'why' in now ? now.why : now.uncommitted.count ? uncommittedWords(now) : facts.sessionOf(part.session)?.status === 'working' ? 'its session is at work again' : null;
      return why ? [{ session: part.session, items: part.items, why }] : [];
    });
    if (inTheWay.length) throw new Refused(`The branch cannot be offered yet, for some of the work may have changed since: ${await this.listed(inTheWay, 'agent')}. Call followup_combine with finished again once that is settled, or with problem when it cannot be.`);
    return read.flatMap(({ part, now }) => ('why' in now || 'plain' in now || now.sha === part.sha ? [] : [{ ...part, sha: now.sha, ...(now.subjects.length ? { did: now.subjects } : {}) }]));
  }

  private async handIn(sessionId: string, { title, checks }: { title?: string; checks: string }): Promise<string> {
    const { row, combine, session } = await this.mine(sessionId);
    if (combine.state === 'offered') return 'Its pull request workflow is there already. End your turn.';
    if (!checks.trim()) throw new Refused('Say in checks what you ran and how it ended.');
    if ([title ?? '', checks].some(holdsKey)) throw new Refused('The title or the checks look like they hold a key. Write them without it.');
    const moved = await this.movedOn(row, combine);
    if (moved.length) await this.write(row.id, sessionId, (c) => ({ ...c, parts: c.parts.map((p) => moved.find((m) => m.session === p.session) ?? p) }));
    const current = { ...combine, parts: combine.parts.map((p) => moved.find((m) => m.session === p.session) ?? p) };
    const missing = await this.missing(session.worktreePath, session.branch, combine.project, current);
    if (missing.length) throw new Refused(`The branch cannot be offered yet:\n${missing.map((m) => `- ${m}`).join('\n')}\nThen call followup_combine with finished again.`);
    const titleOf = await this.titles();
    const accounts = current.parts.flatMap((p) => p.items.map((key): ItemAccount => this.account(row, p, key, titleOf(p.session))));
    const { base } = await freshBase(session.worktreePath, await this.runtime.gitDefaults.of(combine.project));
    const form = { title: combinedTitle(row, accounts, title), body: combinedBody(row, accounts, checks.slice(0, WORDS_MAX), current.left.map((l) => ({ by: titleOf(l.session) ?? 'A session', why: l.why }))), base: base.name };
    // Read again in this very step: what counts is the grant as it stands now.
    const { plan } = await this.runs.plans.row(row.id);
    const { opened, text } = await this.runtime.offerCombined(sessionId, form, policyInForce(plan), { followup: row.id, combine: sessionId });
    await this.write(row.id, sessionId, ({ why: _why, ...c }) => ({ ...c, state: 'offered', ...(opened ? { opened: true as const } : {}) }));
    return text;
  }

  private account(row: FollowupRow, part: CombinePart, key: string, by: string | null): ItemAccount {
    const item = row.items.find((i) => i.key === key);
    const said = item?.agentCompletion && !item.agentCompletion.undone ? item.agentCompletion.result : undefined;
    // Its commits speak for an item only where they can be of no other.
    return { text: item?.text ?? key, result: said ?? (part.items.length === 1 && part.did?.length ? part.did.join('; ') : null), by };
  }

  /**
   * Another pull request of the run was merged into the same project since: this one takes the base branch in again, and
   * its checks run on that, before it is merged. Null: nothing is in its way. Otherwise what its session is asked (`ask`),
   * why it goes no further without the user (`stuck`: it was asked, and its turn ended without it or without pushing it),
   * or neither while it is at it, or the base or the host's branch cannot be read now.
   */
  async staleBase(row: FollowupRow, sessionId: string, head: string): Promise<{ ask?: string; stuck?: string } | null> {
    const facts = await this.runs.plans.facts(row);
    const own = row.plan?.combines?.[sessionId];
    if (!own) return {};
    const isMergedBeside = Object.values(row.plan!.combines!).some((c) => c.id !== own.id && c.project === own.project && combineStand(c, facts).stand === 'merged');
    if (!isMergedBeside) return null;
    const { session } = await this.mine(sessionId);
    const { base, tip, problem } = await freshBase(session.worktreePath, await this.runtime.gitDefaults.of(own.project));
    if (problem) return {};
    if (head && (await isAncestor(session.worktreePath, tip, head))) return null;
    const key = JSON.stringify([sessionId, tip, head]);
    const asked = this.askedForBase.get(key);
    if (asked !== undefined) {
      if (Date.now() - asked <= BASE_ASKED_MS || this.runtime.isRunning(sessionId)) return {};
      const isTaken = await isAncestor(session.worktreePath, tip, 'HEAD');
      // What is merged is the host's branch, read there: `head` may be from before a push that has arrived since.
      const there = await this.hostHead(session.worktreePath, session.branch);
      if (there ? there !== head : isTaken) return {};
      // Asked once more if the user turns Autopilot on again.
      this.askedForBase.delete(key);
      return { stuck: (isTaken ? baseNotPushed : baseNotTaken)(base.name) };
    }
    this.askedForBase.set(key, Date.now());
    return { ask: `Another pull request of this run was merged into ${base.name}. Before yours is merged, fetch ${base.name}, merge it into this branch (${tip.slice(0, 12)}), settle any conflicts, run the checks for what changed again and push. Do not merge the pull request yourself.` };
  }

  /** The commit the host has on the branch now; null when it cannot be read. */
  private hostHead(worktree: string, branch: string): Promise<string | null> {
    return remoteHead(async (bin, args) => (await execRunner(bin, args, { cwd: worktree, timeoutMs: HOST_READ_MS })).stdout.trim(), branch).catch(() => null);
  }

  // -------------------------------------------------------------------------------------------------
  // A grant taken back

  /** What the run started by itself goes no further than the user allows now. What the user started stays. */
  private async withdraw(row: FollowupRow): Promise<void> {
    const mine = new Set((await this.workspace.state()).sessions.map((s) => s.id));
    const policy = policyInForce(row.plan);
    for (const combine of Object.values(row.plan!.combines!)) {
      if (!combine.opened || !mine.has(combine.id)) continue;
      await this.runtime.withdrawCombined(combine.id, policy);
    }
  }
}
