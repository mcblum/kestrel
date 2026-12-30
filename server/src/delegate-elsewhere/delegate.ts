// The caller's side of delegating to another computer, and the child's side of reporting back (worker-nodes.md
// section 11, "As built"). `Delegation` (delegation.ts) calls into this for a task that names a `machine` and for a
// session whose parent or child is on another computer; the rules (which computer, what the worktree needs, the words)
// are in shared/delegate-elsewhere.ts and the git in carry.ts. Every agent gets this through the same tool handlers.
import type { RoutedLoad } from '../load-routing/route.ts';
import type { ReportBody } from '@kestrel/agent-contract/delegation';
import { DESIGN_SHOTS_MAX, sanitizeDesignResult, type DesignResult } from '@kestrel/agent-contract/reviews';
import { randomUUID } from 'node:crypto';
import type { ApprovedDesign } from '../design-reviews.ts';
import { isSelectableAgent, type Agent, type Project, type Session } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import type { Arrival, SessionRuntime } from '../runtime.ts';
import { matchProject } from '../shared/projects.ts';
import { defaultFolder } from '@kestrel/agent-contract/projects';
import { childPermission, type PermissionLevel } from '@kestrel/agent-contract/core';
import { askedRun, cannotStartOn, cloneOn, type AskedRun, doesNotHave, projectOn, remoteMode } from '@kestrel/agent-contract/delegation';
import { modeOfRole, type WhoDoesWhat } from '@kestrel/agent-contract';
import { partLabel, partOf, partPresets, roleNamed, unknownRoleRefusal, type RolePart } from '@kestrel/agent-contract/core';
import { projectComputers, ELSEWHERE_PROJECTS_MAX, type ComputerRow } from '@kestrel/agent-contract/delegation';
import { branchLine, childLinks, matchComputer, notAGuest, notReached, olderThere, reportVerdict, shortSha, withAsk, withExpect, withListener, withoutAsks, withoutExpect, withoutListener, type CallerPlan, type ElsewhereFrom, type ElsewhereLink, type ExpectElsewhere, type ListenerElsewhere, type ReportAs, type AcrossTool } from '@kestrel/agent-contract/delegation';
import { unknownThere } from '@kestrel/agent-contract/connect';
import { DEFAULT_REVIEW_ROUNDS } from '@kestrel/factories';
// Starting a review launches its reviewer there, as a start does: it gets a start's wait, not a call's.
import { START_TIMEOUT_MS } from '../remote-starts/start-elsewhere.ts';
import type { NoteOutcome } from '@kestrel/agent-contract/sessions';
import type { Link, SessionState } from '@kestrel/agent-contract/core';
import type { ReportTo } from './reports.ts';
import { nodePushStep, pushFailedText } from '../shared/node-push.ts';
import { realPushGit } from '../runtime/node-push.ts';
import { refusedThere, type Ability, type Machine } from '@kestrel/agent-contract/computers';
import { depthOf, rootOf } from '@kestrel/agent-contract/core';
import { titleFrom } from '../title.ts';
import type { Workspace } from '../workspace.ts';
import { sessionField } from '../shared/account-arrangement.ts';
import { carryOut, childBranch, PlanChanged, planFor, type ChildBranch } from './carry.ts';
import { isBranchName, ownWorktreeRefusal, writerBusyAway, type PartElsewhere } from '@kestrel/agent-contract/delegation';
import { kindWrites, partKind } from '@kestrel/agent-contract/core';
import { checkNeeds, routeTasks, type Routed, type RouteDeps } from './route.ts';
import { startThere, type StartThere } from './start.ts';
import { REPORT_MAX } from '@kestrel/agent-contract/delegation';
import type { UserSaid } from '@kestrel/agent-contract/sessions';

/** The operations the agent tools carry to a session on another computer through the funnel (delegate-elsewhere/held-ops.ts). */
/** How long `stop_session` waits for a turn elsewhere to have ended: an agent has 10 seconds to stop (runtime/turn-watch.ts), and the way there and back. */
const STOP_TIMEOUT_MS = 20_000;

type HeldSessionOp = 'session.ask' | 'session.note' | 'session.wait' | 'session.reviewBy' | 'session.stop' | 'design.approved';

/** A task as the agent gave it (delegation.ts's `Brief`), with the computer it names. */
export interface ElsewhereBrief {
  project: string;
  folder?: string;
  brief: string;
  agent?: string;
  /** The model and effort the user asked for, by id or name. */
  model?: string;
  effort?: string;
  role?: string;
  title?: string;
  machine?: string;
  /** What the computer it runs on must have (computers/abilities.ts). */
  needs?: readonly Ability[];
  /** `own` or `guest`: a part on another computer always works in a worktree of its own there (shared/own-worktree.ts). */
  worktree?: string;
  completion?: import('@kestrel/agent-contract').CompletionMode;
}

/** A task for another computer, resolved: where it goes, what runs it there, and what the caller's worktree needs. */
export interface RemoteTask {
  completion?: ElsewhereBrief['completion'];
  machine: Machine;
  /** Chosen by load-based routing (route.ts): its CPU then, in whole percent. */
  routedAt?: RoutedLoad;
  project: Project;
  projectThere: string;
  brief: string;
  agent: Agent;
  /** The user's choice of model for it (a followup's plan). */
  model?: string;
  presetId?: string;
  /** With `model` and no preset: its effort and fast mode, in place of what that computer remembers for the agent. */
  settings?: { effort: string; fast: boolean };
  /** The model and effort named for it in the call, which that computer checks. */
  asked?: AskedRun;
  /** The part's role: a built-in role, or one the user added (the account's, so the other computer holds it too); sent by id. */
  role: RolePart | null;
  plan: CallerPlan & { kind: 'base' | 'push' };
  /** The folder of the project there it starts in, by its id there, when Kestrel knows which (a followup's combination); else that computer's default. */
  folderThere?: string;
  /** A role task for the caller's own project: here it would have been a guest in the caller's worktree. */
  wasGuest: boolean;
  /** A Design or Build part from the caller's pushed commit: it comes back by `merge_part` (shared/own-worktree.ts). */
  part: boolean;
}

/** How long a design's answer (a send-back, an approval) waits for the computer that carries it out: a turn begins there. */
const RELAY_TIMEOUT_MS = 30_000;
/** How long `session_status` waits for the computer that runs a session to say what only it knows. */
const STATUS_THERE_MS = 4000;
/** The longest last message a row carries from there (a report's own cut, with room for its note). */
const STATUS_MESSAGE_MAX = REPORT_MAX + 400;

/** One session as `session_status` reports it; `runsOn` only for one another computer runs. */
export interface StatusRow {
  id: string;
  title: string;
  project: string | null;
  runsOn?: string;
  agent: Agent | null;
  state: SessionState | 'unknown';
  note: string;
  filesChanged: number | null;
  lastMessage: string;
}

/** What the tool answer says of one task sent to another computer. */
export interface RemoteResult {
  id: string;
  title: string;
  project: string;
  /** The agent that runs it, as its computer said; absent when that is not known (a role is resolved there). */
  agent?: Agent;
  on: string;
  started: boolean;
  error?: string;
  from?: string;
  note?: string;
}

/** The agent a result names: what its computer said, else the one named here, which a part with a role may not run on. */
const agentOn = (t: Pick<RemoteTask, 'agent' | 'role' | 'presetId'>, said: Agent | null): { agent?: Agent } => (said ? { agent: said } : t.role || t.presetId ? {} : { agent: t.agent });

/** On an approval card, why a computer nobody named is there; '' for one that was named. Not its CPU: a card is compared after a restart. */
export const routedWords = (t: Pick<RemoteTask, 'routedAt'>): string => (t.routedAt === undefined ? '' : ' (least busy)');

/** The caller's branches as `send` left them on `origin`: where the work starts, or why it cannot. */
export type SentBranches = ReadonlyMap<string, { from: ElsewhereFrom } | { refused: string }>;

export class ElsewhereDelegation {
  private readonly pushes = new Map<string, Promise<ChildBranch | null>>();
  /** Reports being made ready, their branch pushed first: background work of this server. */
  private readonly reporting = new Set<Promise<void>>();

  constructor(
    private readonly rt: SessionRuntime,
    private readonly ws: Workspace,
    /** The session other than this one that is writing in the worktree it works in, if any. */
    private readonly otherWriter: (callerId: string, sessions: readonly Session[]) => { title: string } | null,
  ) {
    ws.background.register({ name: 'reports to other computers', busy: () => this.reporting.size > 0, settled: async () => { await Promise.allSettled(this.reporting); } });
  }

  /**
   * The computer each task names: null for this computer (none named, or its own name). Every name that matches no
   * computer, or several, is refused at once with the list, so the agent can fix all of them in one retry.
   */
  place(tasks: readonly ElsewhereBrief[]): (Machine | null)[] {
    const port = this.rt.elsewhere;
    const problems: string[] = [];
    const placed = tasks.map((t) => {
      if (t.machine === undefined || t.machine.trim() === '') return null;
      const m = matchComputer(t.machine, port?.here()?.name ?? null, port?.computers() ?? []);
      if ('refusal' in m) problems.push(m.refusal);
      return 'machine' in m ? m.machine : null;
    });
    if (problems.length > 0) throw new Refused([...new Set(problems)].join(' '));
    return placed;
  }

  /** The computer load-based routing gives each task that is not `fixed` (route.ts); this one while it is off. `unrelated`: a `spawn`. */
  route(caller: Session, tasks: readonly ElsewhereBrief[], fixed: readonly boolean[], unrelated = false): Promise<Routed[]> {
    return routeTasks(this.routeDeps(unrelated), caller, tasks, fixed);
  }

  /** Refuses a task whose computer lacks what it needs. */
  checkNeeds(tasks: readonly ElsewhereBrief[], placed: readonly (Machine | null)[]): Promise<void> {
    return checkNeeds(this.routeDeps(), tasks, placed);
  }

  private routeDeps(unrelated = false): RouteDeps {
    return {
      port: this.rt.elsewhere,
      routing: this.rt.loadRouting,
      projects: async () => (await this.ws.view()).projects,
      offers: () => this.ws.accountOffers.view(),
      check: (caller, task, machine) => this.resolve(caller, [{ task, machine }], undefined, unrelated),
    };
  }

  /** Every task for another computer resolved, or all their problems refused at once. `unrelated`: a `spawn`, or work that starts from the project's base: it takes nothing of the caller's worktree. */
  async resolve(caller: Session, tasks: readonly { task: ElsewhereBrief; machine: Machine }[], projectId?: string, unrelated = false): Promise<RemoteTask[]> {
    const port = this.rt.elsewhere;
    if (!port) throw new Refused('Kestrel Connect is not connected on this computer, so no other computer can be asked. Run the work here.');
    const [view, offers, state, book] = await Promise.all([this.ws.view(), this.ws.accountOffers.view(), this.ws.state(), tasks.some(({ task }) => task.role !== undefined) ? this.rt.agentBook.inUse() : null]);
    const home = caller.landedIn ?? caller.startedIn;
    const homeProject = state.projects.find((p) => p.id === home) ?? null;
    const homeFolder = homeProject ? (homeProject.folders.find((f) => f.id === state.sessions.find((x) => x.id === caller.id)?.folderId) ?? defaultFolder(homeProject) ?? null) : null;
    const problems: string[] = [];
    const out: RemoteTask[] = [];
    for (const { task: t, machine: m } of tasks) {
      const brief = (t.brief ?? '').trim();
      if (!brief) {
        problems.push(`The brief for ${m.name} is empty.`);
        continue;
      }
      if (t.folder?.trim()) {
        problems.push(`On ${m.name} the work starts in the project's default folder there: leave folder out for that task.`);
        continue;
      }
      const found = matchProject(t.project ?? '', projectId ? view.projects.filter(project => project.id === projectId) : view.projects);
      if ('error' in found) {
        problems.push(found.error);
        continue;
      }
      const held = offers[m.id]?.offers ?? null;
      const there = projectOn(found.project, m.id) ?? cloneOn(found.project, held)?.id;
      if (there === undefined) {
        problems.push(doesNotHave(m.name, found.project.name));
        continue;
      }
      const cannot = held ? cannotStartOn(m.name, { state: 'ready', choices: held }) : null;
      if (cannot) {
        problems.push(cannot);
        continue;
      }
      // Every role, a role the user added too: the roles and agents are the account's, so the other computer holds the same.
      const named = t.role !== undefined && book ? roleNamed(t.role, book.roles) : null;
      if (t.role !== undefined && !named) {
        problems.push(unknownRoleRefusal(t.role, book?.roles ?? []) ?? `Unknown role "${t.role}".`);
        continue;
      }
      if (t.agent !== undefined && t.agent !== '' && !isSelectableAgent(t.agent)) {
        problems.push(`Unknown agent "${t.agent}".`);
        continue;
      }
      const role = named ? partOf(named) : null;
      const agent = (t.agent ? t.agent : caller.agent) as Agent;
      const missing = !role && held ? held.missing.find((x) => x.agent === agent) : undefined;
      if (missing) {
        problems.push(missing.reason);
        continue;
      }
      const sameProject = home !== null && found.project.id === home;
      const keptOff = home !== null && port.keptOff().includes(home);
      // An unrelated start takes no branch, so what the caller's branch allows does not matter; being kept off still does.
      const plan: CallerPlan = unrelated && !(sameProject && keptOff) ? { kind: 'base' } : await planFor({ sameProject, project: found.project.name, machine: m.name, keptOff, plainFolder: homeFolder ? !homeFolder.isGit : false, worktreePath: caller.worktreePath && !caller.worktreeDiscarded ? caller.worktreePath : null });
      if (plan.kind === 'refused') {
        problems.push(plan.reason);
        continue;
      }
      // Its half-made changes are never committed for it (one writer per worktree).
      const writer = plan.kind === 'push' && plan.commit ? this.otherWriter(caller.id, state.sessions) : null;
      if (writer) {
        problems.push(writerBusyAway(writer.title));
        continue;
      }
      const part = role !== null && sameProject && kindWrites(partKind(role)) && plan.kind === 'push';
      // `worktree: "own"` with a machine is accepted as redundant for such a part, and refused with the reason for any other.
      if (t.worktree === 'own' && !part) {
        problems.push(ownWorktreeRefusal({ role: role !== null, writes: role !== null && kindWrites(partKind(role)), sameProject, project: found.project.name, plainFolder: false, worktree: true }) ?? 'worktree "own" is for a design or build part in your own project: leave worktree out.');
        continue;
      }
      const asked = askedRun(t);
      out.push({ machine: m, project: found.project, projectThere: there, brief, agent, ...(asked ? { asked } : {}), role, plan, completion: t.completion, wasGuest: role !== null && sameProject, part });
    }
    if (problems.length > 0) throw new Refused([...new Set(problems)].join(' '));
    return out;
  }

  /** Whether the user set any of these tasks' roles to start only after they approve (Who does what here). */
  asks(tasks: readonly RemoteTask[], who: WhoDoesWhat | null): boolean {
    return who !== null && tasks.some((t) => {
      const presets = t.role ? partPresets(t.role) : null;
      return presets !== null && modeOfRole(who, presets) === 'ask';
    });
  }

  /** The approval card's line for a task sent to another computer. */
  line(t: RemoteTask, title: string | null): string {
    const from = t.plan.kind === 'push' ? ` · from \`${t.plan.branch}\`${t.plan.commit ? ' (changed files committed first)' : ''}` : '';
    return `• ${title ? `${title} · ` : ''}${t.project.name} · on ${t.machine.name}${routedWords(t)} · ${t.role ? `${partLabel(t.role)} (as set up there)` : t.agent}${t.asked?.model ? ` · model ${t.asked.model}` : ''}${t.asked?.effort ? ` · effort ${t.asked.effort}` : ''}${from}\n  ${t.brief}`;
  }

  /**
   * The caller's branch pushed once for all the tasks that start from it, its changed files committed first. Done before
   * any part of the call starts, here too: nothing new writes in the worktree while it is committed, and parts here
   * branch from the same commit. A worktree that changed since the plan refuses the whole call. `pushed` is told at once, before any other computer is asked for anything.
   */
  async send(callerId: string, caller: Session, tasks: readonly RemoteTask[], titles: readonly (string | null)[], pushed: (branch: string, committed: boolean) => void): Promise<SentBranches> {
    const sent = new Map<string, { from: ElsewhereFrom } | { refused: string }>();
    const mayCommit = async (): Promise<void> => {
      const writer = this.otherWriter(callerId, (await this.ws.state()).sessions);
      if (writer) throw new Refused(writerBusyAway(writer.title));
    };
    for (const [i, t] of tasks.entries()) {
      if (t.plan.kind !== 'push' || sent.has(t.plan.branch)) continue;
      try {
        const { from, committed } = await carryOut(caller.worktreePath!, t.plan, { title: titles[i] ?? titleFrom(t.brief), machine: t.machine.name, project: t.project.name }, { mayCommit, keptOff: () => this.rt.elsewhere?.keptOff().includes(t.project.id) ?? false });
        sent.set(t.plan.branch, { from });
        pushed(t.plan.branch, committed);
      } catch (error) {
        if (!(error instanceof Refused) || error instanceof PlanChanged) throw error;
        sent.set(t.plan.branch, { refused: error.message });
      }
    }
    return sent;
  }

  /**
   * Starts each task on its computer, from the branch `send` pushed: the
   * child recorded here under the caller (and in the workstream, `delegateElsewhere`) and started there. A task whose
   * computer cannot take it is refused with that computer's reason; Kestrel never runs it here instead. `outcome` is told
   * how each went as it is known.
   */
  async start(callerId: string, caller: Session, tasks: readonly RemoteTask[], titles: readonly (string | null)[], named: { name?: string; objective?: string }, sent: SentBranches, outcome: (task: RemoteTask, result: RemoteResult) => void, said: UserSaid | null = null, assignment?: { id: string; parentPermission?: PermissionLevel; fromBase?: true; linked: (id: string) => Promise<void> }): Promise<{ results: RemoteResult[]; workstream: { name: string; created: boolean } | null }> {
    const port = this.rt.elsewhere!;
    const state = await this.ws.state();
    const record = await this.ws.elsewhere();
    const root = rootOf(callerId, state.links);
    const depth = depthOf(callerId, state.links) + (record.parents.find((p) => p.childId === root)?.depth ?? 0);
    const parentMode = assignment?.parentPermission ?? (await this.rt.permissionOf(callerId));
    const permission = childPermission(parentMode);
    const timeoutMinutes = await this.ws.sessionTimeoutMinutes();
    const inheritsCommands = await this.rt.delegatesCommandsUnasked(callerId, parentMode);
    const computer = port.here()?.name ?? 'another computer';
    const results: RemoteResult[] = [];
    const add = (t: RemoteTask, result: RemoteResult): void => {
      results.push(result);
      outcome(t, result);
    };
    let workstream = null as { name: string; created: boolean } | null;
    for (const [i, t] of tasks.entries()) {
      const title = titles[i] ?? titleFrom(t.brief);
      const base = { id: '', title, project: t.project.name, ...agentOn(t, null), on: t.machine.name, ...(t.wasGuest ? { note: notAGuest(t.machine.name) } : {}) };
      let from: ElsewhereFrom | null = null;
      if (t.plan.kind === 'push') {
        const branch = sent.get(t.plan.branch)!;
        if ('refused' in branch) {
          add(t, { ...base, started: false, error: branch.refused });
          continue;
        }
        from = branch.from;
      }
      const startId = assignment?.id ?? randomUUID();
      const link: ElsewhereLink = { parentId: callerId, parentTitle: caller.title, computer, kind: 'delegate', depth, ...(inheritsCommands ? { inheritsCommands } : {}), ...(t.completion === 'record' ? { completion: t.completion } : {}) };
      // A part (shared/own-worktree.ts): where it branched from, kept on this side of the link; it merges back into the caller's worktree.
      // Into the worktree the caller works in: its host's when the caller is a guest there, as for a part here.
      const part: PartElsewhere | null = t.part && from ? { intoId: this.rt.recordOf(callerId)?.guest?.hostId ?? callerId, from } : null;
      const joined = await this.ws.delegateElsewhere(callerId, [{ childId: startId, timeoutMinutes, projectId: t.project.id, machine: t.machine, title, project: t.project.name, startedAt: Date.now(), ...(part ? { part } : {}) }], named);
      if (joined.workstream) workstream = { name: joined.workstream.name, created: workstream?.created === true || joined.created };
      const went = await startThere(
        { timeoutMinutes, machine: t.machine, project: t.project, projectThere: t.projectThere, repos: t.project.away ? (t.project.elsewhere?.repos ?? []) : await this.ws.repos.ofProject(t.project), startId, title, text: t.brief, ...(t.folderThere ? { folderId: t.folderThere } : {}), agent: t.agent, ...(t.model ? { model: t.model } : {}), presetId: t.presetId, ...(t.settings ? { settings: t.settings } : {}), ...(t.asked ? { asked: t.asked } : {}), role: t.role?.role ?? null, mode: remoteMode(permission, t.machine.name).mode, link, from, ...(assignment?.fromBase && !from ? { fromBase: true as const } : {}), said: this.saidOut(callerId, said) },
        this.startDeps(),
      ).catch(async (error: unknown) => {
        await this.ws.dropChildElsewhere(startId);
        outcome(t, { ...base, started: false, error: error instanceof Error ? error.message : String(error) });
        throw error;
      });
      if (!went.ok) {
        await this.ws.dropChildElsewhere(startId);
        add(t, { ...base, started: false, error: went.reason, ...(from ? { from: `${from.branch} @ ${shortSha(from.sha)}` } : {}) });
        continue;
      }
      // It starts with the caller's tags, as a child here does (`copyTags`): its tags are the account's arrangement, set
      // once that computer has made it. Read now, since a tag card may have been answered while it started.
      const tags = (await this.ws.state()).sessions.find((s) => s.id === callerId)?.tags ?? [];
      if (tags.length > 0) await this.ws.arrangement.setElsewhere({ [sessionField(startId, 'tags')]: [...tags] });
      if (assignment) await assignment.linked(startId);
      add(t, { ...base, ...agentOn(t, went.agent), id: startId, started: true, ...(from ? { from: `${from.branch} @ ${shortSha(from.sha)}` } : {}) });
    }
    return { results, workstream };
  }

  /** A `spawn` on another computer: an unrelated session there, from its project's base, not linked to the caller. */
  async spawn(callerId: string, caller: Session, task: RemoteTask, title: string | null, said: UserSaid | null = null): Promise<RemoteResult> {
    const shown = title ?? titleFrom(task.brief);
    const startId = randomUUID();
    const went = await startThere(
      { timeoutMinutes: await this.ws.sessionTimeoutMinutes(), machine: task.machine, project: task.project, projectThere: task.projectThere, repos: task.project.away ? (task.project.elsewhere?.repos ?? []) : await this.ws.repos.ofProject(task.project), startId, title: shown, text: task.brief, agent: task.agent, ...(task.asked ? { asked: task.asked } : {}), role: task.role?.role ?? null, mode: remoteMode(childPermission(await this.rt.permissionOf(callerId)), task.machine.name).mode, from: null, said: this.saidOut(callerId, said) },
      this.startDeps(),
    );
    void caller;
    return { id: went.ok ? startId : '', title: shown, project: task.project.name, ...agentOn(task, went.ok ? went.agent : null), on: task.machine.name, started: went.ok, ...(went.ok ? {} : { error: went.reason }) };
  }

  /** The user's words a child there is given (shared/user-said.ts): their pictures read from the caller's attachments folder. */
  private saidOut(callerId: string, said: UserSaid | null): StartThere['said'] {
    return said ? { said, here: this.rt.elsewhere?.here()?.name ?? 'another computer', bytes: (image) => this.rt.attachments.bytes(callerId, image) } : null;
  }

  private startDeps() {
    return { held: this.rt.held, started: (m: Machine, head: Parameters<Workspace['account']['started']>[1]) => this.ws.account.started(m, head), withdraw: (id: string) => this.ws.account.withdraw(id), answered: (id: string) => this.ws.account.answered(id), now: Date.now };
  }

  // ---- list_projects and session_status ------------------------------------------------------

  /** For `list_projects`: each project's other computers, and the projects only other computers have. Bounded. */
  async computersOf(projects: readonly Project[]): Promise<{ computers: Map<string, ComputerRow[]>; elsewhere: { name: string; here: false; computers: ComputerRow[] }[] }> {
    const port = this.rt.elsewhere;
    const others = port?.computers() ?? [];
    if (others.length === 0) return { computers: new Map(), elsewhere: [] };
    const [view, offers] = await Promise.all([this.ws.view(), this.ws.accountOffers.view()]);
    const own = new Set(projects.map((p) => p.id));
    // Each computer's last status beat, held in memory: whether it is live and how loaded, with no fetch.
    const statuses = port?.loads() ?? new Map();
    const now = Date.now();
    const computers = new Map<string, ComputerRow[]>();
    const elsewhere: { name: string; here: false; computers: ComputerRow[] }[] = [];
    for (const p of view.projects) {
      const rows = projectComputers(p, others, offers, statuses, now);
      if (own.has(p.id)) {
        if (rows.length > 0) computers.set(p.id, rows);
      } else if (rows.length > 0 && elsewhere.length < ELSEWHERE_PROJECTS_MAX) elsewhere.push({ name: p.name, here: false, computers: rows });
    }
    return { computers, elsewhere };
  }

  /**
   * One `session_status` row for a session another computer runs, from its head in the account's view and, for a child
   * this computer started there, the record of it (its last report, and a row before its head arrives). Who may see it
   * is the caller's (`statusScope`); null when neither knows it. What only its computer knows (files changed, its last
   * message when it is no child of this one) is `statusHere` there.
   */
  async statusRow(id: string): Promise<StatusRow | null> {
    const [view, record] = await Promise.all([this.ws.view(), this.ws.elsewhere()]);
    const s = view.sessions.find((x) => x.id === id && x.runsOn !== undefined);
    const c = record.children.find((x) => x.childId === id);
    if (!s && !c) return null;
    const machine = c?.machine.name ?? (await this.machineName(s!.runsOn!));
    const project = c?.project ?? view.projects.find((p) => p.id === (s!.landedIn ?? s!.startedIn))?.name ?? null;
    const there = s ? await this.statusThere(id) : null;
    return { id, title: s?.title ?? c!.title, project, runsOn: machine, agent: s?.agent ?? null, state: s?.state ?? 'unknown', note: s?.note ?? `Not heard from ${machine} yet.`, filesChanged: there?.filesChanged ?? null, lastMessage: there?.lastMessage || c?.lastReport || '' };
  }

  /**
   * What only the computer that runs a session knows of its row (`session.statusHere`, through the funnel), within
   * STATUS_THERE_MS; null when it did not answer in time or refused, so a row never waits on a computer that is away.
   */
  private async statusThere(id: string): Promise<{ filesChanged: number | null; lastMessage: string } | null> {
    const answer = await this.rt.held.attempt('session.statusHere', { sessionId: id }, { timeoutMs: STATUS_THERE_MS }).catch(() => null);
    if (!answer?.ok || !answer.result || typeof answer.result !== 'object') return null;
    const { filesChanged, lastMessage } = answer.result as Record<string, unknown>;
    return {
      filesChanged: Number.isSafeInteger(filesChanged) && (filesChanged as number) >= 0 ? (filesChanged as number) : null,
      lastMessage: typeof lastMessage === 'string' ? lastMessage.slice(0, STATUS_MESSAGE_MAX) : '',
    };
  }

  /** The name the account gives the computer `id`. */
  private async machineName(id: string): Promise<string> {
    return this.rt.elsewhere?.computers().find((m) => m.id === id)?.name ?? (await this.ws.account.machines()).find((m) => m.id === id)?.name ?? 'another computer';
  }

  /** Whether `id` is a child of the caller on another computer. */
  async isChildElsewhere(callerId: string, id: string): Promise<boolean> {
    return (await this.ws.elsewhere()).children.some((c) => c.parentId === callerId && c.childId === id);
  }

  // ---- one session asking another on another computer (ask_session, send_note, wait_for, stop_session) --------

  /**
   * Where a session that is not this computer's runs, as this computer knows it: a child it started there, a parent
   * that started one here, or a head another computer published. Null for a session of this computer, or one no
   * computer of the account has.
   */
  async whereRuns(sessionId: string): Promise<{ id: string; title: string; machine: Machine; state: SessionState | null } | null> {
    const [state, view, record] = await Promise.all([this.ws.state(), this.ws.view(), this.ws.elsewhere()]);
    if (state.sessions.some((s) => s.id === sessionId) || state.archived.sessions.some((s) => s.id === sessionId)) return null;
    const head = view.sessions.find((s) => s.id === sessionId) ?? view.archived.sessions.find((s) => s.id === sessionId);
    const known = record.children.find((c) => c.childId === sessionId)?.machine ?? record.parents.find((p) => p.parentId === sessionId)?.machine ?? null;
    const runsOn = known?.id ?? head?.runsOn ?? null;
    if (!runsOn) return null;
    const machine = known ?? this.rt.elsewhere?.computers().find((m) => m.id === runsOn) ?? (await this.ws.account.machines()).find((m) => m.id === runsOn) ?? { id: runsOn, name: 'another computer' };
    const title = head?.title ?? record.children.find((c) => c.childId === sessionId)?.title ?? record.parents.find((p) => p.parentId === sessionId)?.parentTitle ?? 'Session';
    return { id: sessionId, title, machine, state: head?.state ?? null };
  }

  /**
   * A design card's note sent back to a designer on another computer (design-reviews.ts): the user's own message there,
   * marked as relayed so its turn is a pass that reports up (`session.reply` with `relay`). Null when sent, else why not.
   * That computer answers once the designer's turn has begun, which may first bring its worktree and agent back, so it is
   * given longer than a call's own wait, and asked once more when no answer came: `relayId` makes the two one note there.
   */
  async relayDesignNote(designerId: string, note: string, relayId: string): Promise<string | null> {
    const where = await this.whereRuns(designerId);
    if (!where) return 'that session is not on another computer of the account.';
    if (!this.rt.elsewhere) return `it runs on ${where.machine.name}, and Kestrel Connect is not connected on this computer.`;
    // Through the funnel (@kestrel/held), which finds the computer that runs it as `whereRuns` does.
    const args = { sessionId: designerId, text: note, relay: true };
    // The user pressed the button now: a computer that did not answer a moment ago is tried again (`fresh`).
    const opts = { timeoutMs: RELAY_TIMEOUT_MS, fresh: true };
    let answer = await this.rt.held.attempt('session.reply', { ...args, relayId }, opts);
    // Unknown whether it arrived. Not when it never left this computer: that one is away.
    const unsure = !answer.ok && !answer.reached && !answer.notSent;
    if (unsure) answer = await this.rt.held.attempt('session.reply', { ...args, relayId }, opts);
    let once = true;
    if (!answer.ok && answer.reached && answer.reason === 'session.reply takes no relayId.') {
      // An older Kestrel there cannot tell a repeat: asked a single time.
      once = false;
      answer = await this.rt.held.attempt('session.reply', args, opts);
    }
    if (answer.ok) return null;
    if (answer.reached) return answer.reason;
    // The first may have arrived though the second never left: only when none can have is nothing sent.
    if (answer.notSent && !(unsure && once)) return `${where.machine.name} could not be reached (${answer.reason}), so nothing was sent. Send it again when it is back.`;
    return `${where.machine.name} did not answer in time, so the note may or may not have arrived. ${once ? 'Send the same note again: if it did arrive, the designer does not get it twice.' : 'Look at the designer’s session before you send it again.'}`;
  }

  /**
   * The approval to the computer the starter runs on, with the comments the user approved with. A computer whose Kestrel
   * predates them refuses the field: the approval goes again without it (it must not be lost for its comments), and the
   * card's line says the comments did not go.
   */
  async approveDesign(target: { id: string; title: string; machine: Machine }, designer: ApprovedDesign): Promise<string | undefined> {
    const args = { sessionId: target.id, designerId: designer.id, title: designer.title, finalPass: designer.finalPass };
    let left = '';
    const result = await (designer.comments ? this.askThere('ask_session', target, 'design.approved', { ...args, comments: designer.comments }, { timeoutMs: RELAY_TIMEOUT_MS }) : this.askThere('ask_session', target, 'design.approved', args, { timeoutMs: RELAY_TIMEOUT_MS })).catch(async (error: unknown) => {
      if (!designer.comments || !(error instanceof Refused) || !error.message.includes('design.approved takes no comments.')) throw error;
      left = `Your comments did not go with it: ${target.machine.name} runs an older Kestrel. Write them in “${target.title}”.`;
      return this.askThere('ask_session', target, 'design.approved', args, { timeoutMs: RELAY_TIMEOUT_MS });
    }) as { deferred?: unknown } | null;
    const deferred = typeof result?.deferred === 'string' ? result.deferred : '';
    return [deferred, left].filter(Boolean).join(' ') || undefined;
  }

  /** The links across computers this computer made (its children elsewhere), with the view's: for who may note or stop whom. */
  async relations(): Promise<{ links: Link[]; workstreams: Awaited<ReturnType<Workspace['view']>>['workstreams'] }> {
    const [view, record] = await Promise.all([this.ws.view(), this.ws.elsewhere()]);
    return { links: [...view.links, ...childLinks(record)], workstreams: [...view.workstreams, ...view.archivedWorkstreams] };
  }

  /**
   * One operation asked of the computer `target` runs on, through the funnel (@kestrel/held); refused with that
   * computer's reason, or `notReached`'s when it was not reached (unknown, never a refusal).
   */
  private async askThere(tool: AcrossTool, target: { title: string; machine: Machine }, op: HeldSessionOp, args: Record<string, unknown>, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    const port = this.rt.elsewhere;
    if (!port) throw new Refused(`"${target.title}" runs on ${target.machine.name}, and Kestrel Connect is not connected on this computer, so it cannot be asked. Nothing was sent.`);
    const answer = await this.rt.held.attempt(op, args as never, opts);
    if (answer.ok) return answer.result;
    if (!answer.reached) throw new Refused(notReached(tool, target.title, target.machine.name, answer.reason));
    // A computer whose Kestrel predates the operation refuses it as one not on its list: said as that.
    if (unknownThere(op, answer.reason)) throw new Refused(olderThere(tool, target.title, target.machine.name));
    throw new Refused(`${target.machine.name} refused it: ${refusedThere(target.machine.name, answer.reason)}`);
  }

  /** `ask_session` for a session on another computer: expected here first, so its report is accepted, then sent. */
  /**
   * `askId`: this request's own id (shared/notes.ts `MessageFrom.askId`), expected here by it and carried there, so the
   * report of the turn that does it names it. `tracked` is false when that computer's Kestrel does not know the field:
   * the work is sent without it, and its report cannot be told from that of another request to the same session;
   * `untracked` is called before it is sent that way.
   */
  async askSession(caller: Pick<Session, 'id' | 'title'>, target: { id: string; title: string; machine: Machine }, message: string, completion?: ElsewhereBrief['completion'], askId?: string, untracked?: () => void): Promise<{ queued: boolean; tracked: boolean }> {
    const expect = { whoId: caller.id, targetId: target.id, targetTitle: target.title, machine: target.machine, as: 'asker' as const, at: Date.now() };
    await this.ws.updateElsewhere((r) => withAsk(r, expect, askId));
    const args = { fromId: caller.id, fromTitle: caller.title, toId: target.id, message, ...(completion === 'record' ? { completion } : {}) };
    try {
      let tracked = !!askId;
      const result = (await this.askThere('ask_session', target, 'session.ask', askId ? { ...args, askId } : args).catch(async (error: unknown) => {
        if (!askId || !(error instanceof Refused) || !error.message.includes('session.ask takes no askId.')) throw error;
        // Its report will name no request: expected as one, as that computer reports it. The caller is told before
        // the request goes again (`untracked`): that report may arrive before this second send is answered.
        tracked = false;
        untracked?.();
        await this.ws.updateElsewhere((r) => withExpect(withoutAsks(r, expect), expect));
        return this.askThere('ask_session', target, 'session.ask', args);
      })) as { queued?: boolean } | null;
      return { queued: result?.queued === true, tracked };
    } catch (error) {
      // Only this request: another of this session's to that one is still expected.
      await this.ws.updateElsewhere((r) => withoutAsks(r, expect, askId ? [askId] : undefined));
      throw error;
    }
  }

  /** `send_note` for a session on another computer: what it did there (into the running turn, or held for the next). */
  async note(caller: Pick<Session, 'id' | 'title'>, target: { id: string; title: string; machine: Machine }, note: string): Promise<NoteOutcome> {
    const result = (await this.askThere('send_note', target, 'session.note', { fromId: caller.id, fromTitle: caller.title, toId: target.id, note })) as { outcome?: NoteOutcome } | null;
    return result?.outcome ?? 'next-turn';
  }

  /** `wait_for` on a session on another computer: recorded here (shown on the workstream page), and there, so it tells this one. */
  async wait(caller: Pick<Session, 'id' | 'title'>, target: { id: string; title: string; machine: Machine }, reason: string, workstreamId: string, removalsSeen: number): Promise<void> {
    const expect = { whoId: caller.id, targetId: target.id, targetTitle: target.title, machine: target.machine, as: 'waiter' as const, reason, workstreamId, ...(removalsSeen > 0 ? { removalsSeen } : {}), waitId: randomUUID(), at: Date.now() };
    const isThis = (e: ExpectElsewhere) => e.as === 'waiter' && e.whoId === expect.whoId && e.targetId === expect.targetId && e.at === expect.at && (!e.waitId || e.waitId === expect.waitId);
    const args = { fromId: caller.id, fromTitle: caller.title, toId: target.id, reason };
    await this.ws.updateElsewhere((r) => withExpect(r, expect));
    try {
      await this.askThere('wait_for', target, 'session.wait', { ...args, waitId: expect.waitId }).catch(async (error: unknown) => {
        if (!(error instanceof Refused) || !error.message.includes('session.wait takes no waitId.')) throw error;
        // An older Kestrel there: a wait known by its two sessions alone, on both computers. One ended meanwhile is not sent.
        const { waitId: _none, ...plain } = expect;
        if (await this.ws.updateElsewhere((r) => (r.expects.some(isThis) ? withExpect(r, plain) : null))) await this.askThere('wait_for', target, 'session.wait', args);
      });
    } catch (error) {
      // Only this wait: one declared since between the two stands.
      await this.ws.updateElsewhere((r) => ({ ...r, expects: r.expects.filter((e) => !isThis(e)) }));
      throw error;
    }
  }

  /**
   * `wait_for` with `clear` on a session on another computer: false when this session does not wait on it. The other
   * computer is told when it can be; when it cannot, its report later finds no wait here and is refused there.
   */
  async clearWait(callerId: string, targetId: string): Promise<boolean> {
    const record = await this.ws.elsewhere();
    const expect = record.expects.find((e) => e.whoId === callerId && e.targetId === targetId && e.as === 'waiter');
    if (!expect) return false;
    await this.ws.updateElsewhere((r) => withoutExpect(r, expect));
    await this.waitEnded(expect);
    return true;
  }

  /**
   * The other computer told that a wait already taken off the record here ended; when it cannot be, its report is refused
   * here. It may arrive after a new wait between the same two was declared, so it names the one that ended.
   */
  async waitEnded(wait: Pick<ExpectElsewhere, 'whoId' | 'targetId' | 'waitId'>): Promise<void> {
    await this.rt.held.attempt('session.wait', { fromId: wait.whoId, fromTitle: 'Session', toId: wait.targetId, clear: true, ...(wait.waitId ? { waitId: wait.waitId } : {}) }).catch(() => undefined);
  }

  /**
   * `stop_session` for a session on another computer: its Stop there, with who stopped it and why. The stopper is not
   * told of the stop it made, so what it expected to hear about that session (its ask, its wait) ends here now.
   */
  async stop(caller: Pick<Session, 'id' | 'title'>, target: { id: string; title: string; machine: Machine }, reason: string): Promise<void> {
    await this.askThere('stop_session', target, 'session.stop', { sessionId: target.id, by: { sessionId: caller.id, title: caller.title }, reason }, { timeoutMs: STOP_TIMEOUT_MS });
    // A review it asked for there still ends with one report (a stop cuts it short there, and says so).
    const stopsNews = (e: { whoId: string; targetId: string; as: string }) => e.whoId === caller.id && e.targetId === target.id && e.as !== 'review';
    await this.ws.updateElsewhere((r) => (r.expects.some(stopsNews) ? { ...r, expects: r.expects.filter((e) => !stopsNews(e)) } : null));
  }

  /**
   * `delegate` with role "review" naming a session on another computer (issue 141): its review started there at once,
   * by that computer's own start, after its own checks. Expected here first, so the one report of how it ended is
   * accepted (`review`); an expectation already here for an earlier review it asked for stays when this one is refused.
   */
  async review(caller: Pick<Session, 'id' | 'title'>, target: { id: string; title: string; machine: Machine }): Promise<{ reviewer: string; rounds: number }> {
    const expect = { whoId: caller.id, targetId: target.id, targetTitle: target.title, machine: target.machine, as: 'review' as const, at: Date.now() };
    const had = (await this.ws.elsewhere()).expects.some((e) => e.whoId === caller.id && e.targetId === target.id && e.as === 'review');
    if (!had) await this.ws.updateElsewhere((r) => withExpect(r, expect));
    try {
      const result = (await this.askThere('delegate', target, 'session.reviewBy', { sessionId: target.id, by: { sessionId: caller.id, title: caller.title } }, { timeoutMs: START_TIMEOUT_MS })) as { reviewer?: unknown; rounds?: unknown } | null;
      return { reviewer: typeof result?.reviewer === 'string' ? result.reviewer : 'The reviewer', rounds: typeof result?.rounds === 'number' ? result.rounds : DEFAULT_REVIEW_ROUNDS };
    } catch (error) {
      if (!had) await this.ws.updateElsewhere((r) => withoutExpect(r, expect));
      throw error;
    }
  }

  /** `caller` took back the work it asked of `targetId` there (`take_back_messages`): its report is no longer expected. */
  async forgetAsk(callerId: string, targetId: string, asks?: readonly string[]): Promise<void> {
    const e = { whoId: callerId, targetId, as: 'asker' as const };
    // The requests taken back, by id; from a computer that names none, all of them, as before.
    await this.ws.updateElsewhere((r) => (r.expects.some((x) => x.whoId === callerId && x.targetId === targetId && x.as === 'asker') ? withoutAsks(r, e, asks) : null));
  }

  // ---- the session here that another computer's session asked or waits on ---------------------

  /** The computer `device` as this one names it. */
  machineOf(device: string): Machine {
    return this.rt.elsewhere?.computers().find((m) => m.id === device) ?? { id: device, name: 'another computer' };
  }

  /** A session on another computer to tell when `targetId`'s turn ends (it asked for work) or when it finishes (it waits). */
  async listen(listener: Omit<ListenerElsewhere, 'at'>): Promise<void> {
    await this.ws.updateElsewhere((r) => withListener(r, { ...listener, at: Date.now() }));
  }

  /** A session on another computer no longer told: false when there was none, or when `waitId` is not the wait it has now. */
  async unlisten(l: Pick<ListenerElsewhere, 'targetId' | 'whoId' | 'as' | 'waitId'>): Promise<boolean> {
    return (await this.ws.updateElsewhere((r) => (r.listeners.some((x) => x.targetId === l.targetId && x.whoId === l.whoId && x.as === l.as && x.waitId === l.waitId) ? withoutListener(r, l) : null))) !== null;
  }

  /**
   * A session's turn ended: the sessions on other computers that wait on it, when it finished (each told once, so their
   * relation goes now, so each is answered with where to tell it), with what each waits for. Askers are taken by the runtime's own list (`takeAskers`).
   */
  async takeWaiters(targetId: string, finished: boolean): Promise<{ waiterId: string; reason: string; to: ReportTo }[]> {
    if (!finished) return [];
    const waiters = (await this.ws.elsewhere()).listeners.filter((l) => l.targetId === targetId && l.as === 'waiter');
    if (waiters.length === 0) return [];
    await this.ws.updateElsewhere((r) => waiters.reduce((next, l) => withoutListener(next, l), r));
    return waiters.map((w) => ({ waiterId: w.whoId, reason: w.reason ?? '', to: { sessionId: w.whoId, title: w.whoTitle, machine: w.machine, as: 'waiter', ...(w.waitId ? { waitId: w.waitId } : {}) } }));
  }

  /**
   * Who `toId` is when a turn of `fromId` is news for it as `as` and it runs on another computer: the parent that started
   * it there, or a session there that asked it or waits on it. Null when `toId` is a session of this computer.
   */
  async recipient(fromId: string, toId: string, as: ReportAs, own: ReadonlySet<string>): Promise<ReportTo | null> {
    if (own.has(toId)) return null;
    const record = await this.ws.elsewhere();
    const parent = record.parents.find((p) => p.childId === fromId && p.parentId === toId);
    if (parent) return { sessionId: toId, title: parent.parentTitle, machine: parent.machine, as, ...(parent.foldId ? { folded: true } : {}) };
    const listener = record.listeners.find((l) => l.targetId === fromId && l.whoId === toId) ?? null;
    if (listener) return { sessionId: toId, title: listener.whoTitle, machine: listener.machine, as };
    return null;
  }

  /** The askers on other computers of `targetId` were told: their relation goes. */
  async askersTold(targetId: string, whoIds: readonly string[]): Promise<void> {
    if (whoIds.length === 0) return;
    await this.ws.updateElsewhere((r) => (r.listeners.some((l) => l.targetId === targetId && l.as === 'asker' && whoIds.includes(l.whoId)) ? { ...r, listeners: r.listeners.filter((l) => !(l.targetId === targetId && l.as === 'asker' && whoIds.includes(l.whoId))) } : null));
  }

  // ---- the report ----------------------------------------------------------------------------

  /**
   * On the computer of the session told: a report from the computer the reporting session runs on, delivered as a
   * local one is (`deliver`), once per report id. Refused unless this computer made that relation with that computer:
   * a child it started there, or a session there one of its sessions asked or waits on (`reportVerdict`).
   */
  async receive<P = undefined>(device: string, a: { reportId: string; fromId: string; toId: string; as: ReportAs; text: string; asks?: readonly string[]; waitId?: string; branch?: import('@kestrel/agent-contract/delegation').ReportedBranch }, deliver: (toId: string, text: string, fromId: string, prepared?: P) => Promise<void>, prepare?: () => Promise<P>, arrival?: (prepared: P) => Arrival | null): Promise<{ delivered: boolean; retry?: true }> {
    let refusal: string | null = null;
    let already = false;
    // What must be kept before the report counts as delivered (a design's cards): done first, behind a check that would
    // deliver it, and when it fails the report is not marked delivered and the sender is asked to keep it and try again.
    let prepared: P | undefined;
    if (prepare) {
      const record = await this.ws.elsewhere();
      const verdict = reportVerdict(record, device, a);
      if ('refusal' in verdict) throw new Refused(verdict.refusal);
      if (!verdict.deliver) return { delivered: false };
      try {
        prepared = await prepare();
      } catch (error) {
        console.error('[kestrel] could not keep what a report from another computer carried; it is asked for again', error);
        return { delivered: false, retry: true };
      }
    }
    // Written in one step with what the report changes here (the branch a part is at), so nobody is told before that is known.
    const arriving = prepared === undefined ? null : (arrival?.(prepared) ?? null);
    try {
      await this.ws.updateElsewhere((r) => {
        const verdict = reportVerdict(r, device, a);
        if (verdict.deliver) return verdict.record;
        if ('refusal' in verdict) refusal = verdict.refusal;
        else already = true;
        return null;
      }, arriving?.write);
    } catch (error) {
      arriving?.settle(false);
      // What was prepared is kept by the report's id, so asking for it again gives it once.
      if (!prepare) throw error;
      console.error('[kestrel] could not mark a report from another computer delivered; it is asked for again', error);
      return { delivered: false, retry: true };
    }
    arriving?.settle(refusal === null && !already);
    if (refusal) throw new Refused(refusal);
    if (already) return { delivered: false };
    await deliver(a.toId, a.text, a.fromId, prepared);
    return { delivered: true };
  }

  /**
   * What Design parts drew, as a report from another computer brought it (design-reviews.ts): each result read again,
   * and its screenshots, sent ahead into the draft `draftId`, moved to the session told, which shows them on the card.
   * When they cannot be had, the card says where they are.
   */
  designReceived(a: { design?: unknown[]; draftId?: string }, toId: string): DesignResult[] {
    const results = (a.design ?? []).map(sanitizeDesignResult).filter((d): d is DesignResult => d !== null);
    // Each result's pictures are claimed on their own, as a card's pictures and not a message's files: a large pass, or
    // several designs in one report, never loses another's pictures, and one that cannot be had says where they are.
    return results.map((r) => {
      const ids = r.shots.filter((s) => s.kind === 'attachment').map((s) => s.ref);
      let claimed = ids.length > 0 && ids.length === r.shots.length && !!a.draftId;
      if (claimed) {
        try {
          claimed = this.rt.attachments.claimPictures(toId, { draftId: a.draftId!, ids }, DESIGN_SHOTS_MAX).length === ids.length;
        } catch (error) {
          claimed = false;
          console.error('[kestrel] could not take the design screenshots that came with a report', error);
        }
      }
      return claimed ? { ...r, shots: r.shots.map((s) => ({ ...s, sessionId: toId, kind: 'attachment' as const })) } : { ...r, shots: [], ...(r.shots.length ? { shotsLeft: (r.shotsLeft ?? 0) + r.shots.length } : {}) };
    });
  }

  /**
   * On the reporting session's computer: the report for a session on another computer when a turn ended. When that
   * computer started this session, its branch is pushed first if it has commits `origin` lacks, whichever session there
   * is told and as what, so a round asked for later comes back as the first one did. A line names the branch and commit
   * for the parent; any other session is told only of a push that failed. Resolves once it is held here, not when it is
   * delivered, and rejects when it could not be; no turn waits for it. `id`: the report's own, when it may be told again after a restart: that computer delivers each once.
   */
  reportTo(session: Session, to: ReportTo, text: string, design: readonly DesignResult[] = [], record = false, reportBody?: ReportBody, asks: readonly string[] = [], id?: string): Promise<void> {
    const report = this.report(session, to, text, design, record, reportBody, asks, id);
    this.reporting.add(report);
    const over = () => void this.reporting.delete(report);
    report.then(over, over);
    return report;
  }

  private async report(session: Session, to: ReportTo, text: string, design: readonly DesignResult[], record: boolean, reportBody: ReportBody | undefined, asks: readonly string[], id: string | undefined): Promise<void> {
    const parent = (await this.ws.elsewhere()).parents.find((p) => p.childId === session.id && !p.foldId && p.machine.id === to.machine.id);
    const branch = parent && !to.folded ? await this.pushedBranch(session) : null;
    const line = branch && (parent!.parentId === to.sessionId || branch.failed) ? branchLine(branch.branch, branch.sha, branch.made && !branch.failed, branch.failed) : null;
    // The branch and head go with it as data too: a part's parent fetches exactly that commit with merge_part (shared/own-worktree.ts).
    const reported = branch && isBranchName(branch.branch) ? { name: branch.branch, sha: branch.sha, pushed: !branch.failed } : undefined;
    await this.rt.elsewhereReports.keep(session.id, to, line ? `${text}\n${line}` : text, design, record && !branch?.failed, reportBody, asks, reported, id);
    void this.rt.elsewhereReports.flush();
  }

  /** One push of a session at a time: a turn may be told to several sessions, and the next turn may end during a push. */
  private pushedBranch(session: Session): Promise<ChildBranch | null> {
    const next = (this.pushes.get(session.id) ?? Promise.resolve()).then(() => childBranch(session.worktreeDiscarded ? null : session.worktreePath, session.branch, (worktree, b) => this.pushChild(session, worktree, b))).catch(() => null);
    this.pushes.set(session.id, next);
    void next.then(() => { if (this.pushes.get(session.id) === next) this.pushes.delete(session.id); });
    return next;
  }

  /** The child's branch pushed as a node pushes a session's (`nodePushStep`, never forced, never a base branch): null, or why not. */
  private async pushChild(child: Session, worktree: string, branch: string): Promise<string | null> {
    // On a node that pushes by itself, its pusher does it, after any push of this session it is already making.
    if (this.rt.nodePush && (await this.rt.nodePush.on())) {
      await this.rt.nodePush.turnOver(child.id);
      return (await realPushGit.ahead(worktree, branch)) > 0 ? pushFailedText(branch, 'the push did not go through; the line above in that session says why.') : null;
    }
    const g = realPushGit;
    const origin = await g.hasOrigin(worktree);
    const step = nodePushStep({ kind: 'node', on: true, session: { branch, ...(child.hostId ? { hostId: child.hostId } : {}), ...(child.review ? { review: true } : {}), ...(child.aside ? { aside: true } : {}) }, base: origin ? await g.originDefault(worktree) : null, origin, keptOff: child.startedIn !== null && (this.rt.elsewhere?.keptOff() ?? []).includes(child.startedIn), ahead: origin ? await g.ahead(worktree, branch) : 0 });
    if (!step.push) return step.why === 'nothing' ? null : pushFailedText(branch, step.why === 'no-origin' ? 'this project has no `origin` here.' : step.why === 'base' ? 'it is the base branch, which Kestrel never pushes.' : step.why === 'kept-off' ? 'this project is kept off Kestrel Connect here.' : 'it is not this session\'s own branch.');
    const pushed = await g.push(worktree, step.refspec);
    if (pushed.ok) return null;
    const failed = pushFailedText(branch, pushed.said);
    this.rt.notice(child.id, failed, 'warning');
    return failed;
  }
}
