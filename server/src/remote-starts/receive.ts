// A start another device asked of this computer (`session.start`, A8; worker-nodes.md section 11): the same start the
// New session box makes, or work another computer's session sent here. Asked of this computer by name, it reaches here
// only through the funnel (@kestrel/held, `by: AT`), from a phone or another desktop alike. Moved out of the Connect
// dispatcher whole, unchanged (Matt, 2026-12-20: one way in for every operation on a held item).
import { ASSIGNMENT_GUIDANCE } from '@kestrel/agent-contract';
import { draftRefs } from '../attachments/api.ts';
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import type { ConnectOpArgs } from '@kestrel/agent-contract/connect';
import { remoteStartsOff } from './prefs.ts';
import { agentModels } from './offers.ts';
import { askedRun, namedRun, remoteStartRun, type AgentModels, type RemoteStartPick } from '@kestrel/agent-contract/delegation';
import { checkClone } from '../project-clone/checks.ts';
import { cloneStart } from '../project-clone/clone-start.ts';
import { cloneTargetOf } from '@kestrel/agent-contract/projects';
import { doesNotHave } from '@kestrel/agent-contract/delegation';
import { noRunnerThere, startLine, withoutParent, withParent } from '@kestrel/agent-contract/delegation';
import { nextRunner, type WhoDoesWhat } from '@kestrel/agent-contract';
import { routedRunners } from '@kestrel/settings';
import { agentRunners, localAgentProject } from '@kestrel/agent-contract/factories';
import { defaultFactoryOf, whoDoes } from '@kestrel/agent-contract/factories';
import { partLabel, partOf, partPresets, roleNamed, unknownRoleRefusal, type PartAgent, type RoleDef } from '@kestrel/agent-contract/core';
import { withRoleOpening } from '@kestrel/factories';
import { fromWire } from '@kestrel/agent-contract/sessions';
import { startAt } from '../delegate-elsewhere/carry.ts';
import { chosenFolder } from '../runtime/projects.ts';
import type { CloneStart } from '../runtime/workdir.ts';
import type { ConnectDeps } from '../connect/dispatcher.ts';

/** What a start answers: the session it made, with what a desktop draws its row with before the head arrives. */
export interface StartAnswer {
  sessionId: string;
  title?: string;
  agent?: Agent;
  note?: string;
}

/** The effort and fast mode a start names with its model, off and Default included; what this computer remembers otherwise. */
const settingsOf = ({ effort, fast }: Pick<RemoteStartPick, 'effort' | 'fast'>): Pick<RemoteStartPick, 'effort' | 'fast'> => ({ ...(effort !== undefined ? { effort } : {}), ...(fast !== undefined ? { fast } : {}) });

export type StartReceiverDeps = Pick<ConnectDeps, 'workspace' | 'runtime' | 'here' | 'keptOff' | 'projectKeptOff' | 'kind' | 'clones'>;

export class StartReceiver {
  constructor(private readonly deps: StartReceiverDeps) {}

  /** Throws while this computer takes no starts from other devices (its switch is off); else the sessions it has now. */
  async mayStart(): Promise<Set<string>> {
    if (!(await this.deps.runtime.remoteStarts.prefs()).allowed) throw new Refused(remoteStartsOff(this.deps.here));
    return new Set((await this.deps.workspace.state()).sessions.map((s) => s.id));
  }

  /**
   * A new session here from a blank page on another device (A8): the same start the New session box makes,
   * with the user's typed message, so a ticket it names is taken up. Only while this computer's switch
   * allows it, and never in Bypass. The project and folder are checked by the runtime, as the box's are.
   * With a start id, a repeat (the starting device did not get the first answer in time) is answered with the
   * session the first made, never a second one (item 81), and the session is made with that id (Matt, 2026-11-28,
   * Option A; shared/session-id.ts), refused when it already names another session here. The answer comes once the row exists: a clone and the
   * agent's start come after it.
   */
  async receive(device: string, { startId, ...args }: ConnectOpArgs['session.start']): Promise<StartAnswer> {
    if (!startId) return this.startOnce(args);
    let first: StartAnswer | null = null;
    // The start id is the session's id here (Option A): the starting device has listed it under that id already.
    const { sessionId } = await this.deps.runtime.remoteStarts.ids.once(startId, async () => (first = await (args.link || args.role || args.title !== undefined || args.userSaid || args.namedModel || args.namedEffort ? this.startDelegated(device, args, startId) : this.startOnce(args, startId))).sessionId);
    return first ?? (await this.answerFor(sessionId));
  }

  /**
   * Work another computer's session sent here (worker-nodes.md section 11, "As built"): `delegate` (with `link`, and
   * `from` when it carries the caller's branch) or `spawn` (a role and a title, no link). The same checks as any start
   * (this computer's switch, never Bypass, the project here or cloned); the role resolved by this computer's own Who
   * does what (refused when none of its presets can run here); with `from`, the branch fetched and the commit checked to
   * be on it before anything is made, and the worktree cut from that commit; with `fromBase` instead, from
   * the base branch of the folder here, whatever it is on or was remembered. A delegated child's parent is recorded
   * first, so it is filed and confined as a child from its first moment (`startLinkOf`), and its first message says
   * where it starts and who asked. Its turns are never the user's: its parent hears them.
   */
  private async startDelegated(device: string, a: Omit<ConnectOpArgs['session.start'], 'startId'>, id: string): Promise<StartAnswer> {
    await this.mayStart();
    const who = await this.deps.runtime.whoDoesWhat.current();
    const role = a.role ? await this.roleHere(a.role) : null;
    const where = await this.whereToStart(a.projectId ?? null, a.from?.branch);
    const filled = await this.bookAgentFor(a, role, who, where.projectId);
    const pick: RemoteStartPick = filled?.pick ?? this.delegatedPick(a, role, who);
    const agents = pick.agent !== undefined ? await agentModels(this.deps.runtime, pick.agent) : [];
    const usual = remoteStartRun(pick, who.presets, await this.deps.workspace.getUiState(), this.deps.here, agents);
    await this.refuseAgentThatCannotRun(usual.agent, agents);
    // What the user asked for, in place of what the role or the agent runs on here.
    const asked = askedRun({ model: a.namedModel, effort: a.namedEffort });
    const run = asked ? { agent: usual.agent, permission: usual.permission, ...namedRun(usual.agent, (await agentModels(this.deps.runtime, usual.agent))[0], asked, usual, this.deps.here), modelChosen: true as const } : usual;
    // A project cloned for this start has every branch `origin` has: its worktree is cut from the commit once it arrives.
    const start = !a.from ? undefined : where.clone ? { head: a.from.sha, base: a.from.sha, baseRef: a.from.branch } : await startAt(await this.repoOf(where.projectId, a.folderId), a.from, this.deps.here);
    if (a.link) {
      const link = a.link;
      await this.deps.workspace.updateElsewhere((r) => withParent(r, { childId: id, parentId: link.parentId, parentTitle: link.parentTitle, machine: { id: device, name: link.computer }, depth: link.depth, completion: link.completion, ...(link.inheritsCommands ? { inheritsCommands: true } : {}) }));
    }
    // The user's own words its starter had, with their pictures, which arrived ahead in a draft, put with this session (shared/user-said.ts).
    const pictures = a.userSaid ? this.deps.runtime.attachments.claim(id, draftRefs({ draftId: a.draftId, attachments: a.attachments })) : [];
    try {
      const said = a.userSaid ? fromWire(a.userSaid, pictures) : null;
      // A role's own opening and, for a Design part, the user's words (shared/design-work.ts) are said here, where the child starts, as for one started here.
      const text = withRoleOpening(role?.kind ?? null, a.text, said);
      const prompt = a.link ? `${startLine(a.link, a.from ?? null)}\n\n${ASSIGNMENT_GUIDANCE}\n\n${text}` : text;
      const session = await this.deps.runtime.start({ ...run, dispatchedTimeoutMinutes: a.timeoutMinutes, id, projectId: where.projectId, folderId: where.clone ? null : (a.folderId ?? null), prompt, byUser: false, ...(a.title ? { title: a.title } : {}), ...(start ? { start } : a.fromBase ? { fromBase: true as const } : {}), ...(where.clone ? { clone: where.clone } : {}), ...(said ? { userSaid: { said, show: role?.kind === 'design' } } : {}), ...(role ? { roleRun: { ...partOf(role), brief: a.text, tried: pick.presetId && !asked ? [pick.presetId] : [], ...(filled ? { agent: filled.ranBy } : {}) } } : {}), ...(filled ? { ranBy: filled.ranBy } : {}) });
      return { sessionId: session.id, title: session.title, agent: session.agent, note: session.note };
    } catch (error) {
      for (const p of pictures) this.deps.runtime.attachments.removeFile(id, p.id);
      if (a.link) await this.deps.workspace.updateElsewhere((r) => withoutParent(r, id));
      throw error;
    }
  }

  /**
   * The agent of the account's book that fills a role started here from another computer, as one started here would be
   * filled (delegation.ts `runnerFor`, shared/account-factories.ts `whoDoes`): in the project's default factory, the one
   * for the role scoped to this project, else the factory's, run on its first runner that can run here. Recorded as the session's `ranBy`, so its parts count on its
   * scorecard. None when the start names a preset, names no role, or the project is not here yet (one being cloned).
   */
  private async bookAgentFor(a: Omit<ConnectOpArgs['session.start'], 'startId'>, role: RoleDef | null, who: WhoDoesWhat, projectId: string | null): Promise<{ pick: { presetId: string; mode?: 'ask' | 'auto' }; ranBy: PartAgent } | null> {
    if (!role || a.presetId !== undefined) return null;
    const book = await this.deps.runtime.agentBook.inUse();
    if (book.agents.length === 0) return null;
    const project = projectId ? (await this.deps.workspace.state()).projects.find((p) => p.id === projectId) : undefined;
    const keys = project ? await this.deps.workspace.repos.ofProject(project) : [];
    const homes = await this.deps.runtime.factories.homes();
    const agent = whoDoes(role.id, keys, defaultFactoryOf(keys, homes.factories, homes.defaults), book.agents, project && !project.away ? localAgentProject(project.id) : undefined);
    if (!agent) return null;
    const preset = nextRunner(agentRunners(agent, who.presets), [], this.deps.runtime.availableAgents());
    if (!preset) return null;
    return { pick: { presetId: preset.id, ...(a.mode ? { mode: a.mode } : {}) }, ranBy: { id: agent.id, version: agent.text.version, factory: agent.def.factory ?? undefined } };
  }

  /** What runs delegated work here: the role's first preset that can run (refused when it has some and none can), else the agent named. */
  private delegatedPick(a: Omit<ConnectOpArgs['session.start'], 'startId'>, role: RoleDef | null, who: WhoDoesWhat): RemoteStartPick {
    const mode = a.mode ? { mode: a.mode } : {};
    if (a.presetId !== undefined) return { presetId: a.presetId, ...mode };
    // A role the user added runs on the presets of its kind's built-in role; a verify role with no agent, on the agent named.
    const presets = role ? partPresets(partOf(role)) : null;
    if (role && presets) {
      const { runners } = routedRunners(who, presets, this.deps.runtime.planUsage.view(), this.deps.runtime.availableAgents(), Date.now());
      const preset = nextRunner(runners, [], this.deps.runtime.availableAgents());
      if (preset) return { presetId: preset.id, ...mode };
      if (runners.length > 0) throw new Refused(noRunnerThere(partLabel(partOf(role)), runners[0]!.name, this.deps.here, runners.length > 1));
    }
    return { ...(a.agent ? { agent: a.agent, ...(a.model || a.modelPicked ? { model: a.model ?? '' } : {}), ...(a.modelPicked ? { modelPicked: true } : {}), ...settingsOf(a) } : {}), ...mode };
  }

  /**
   * The role a start names, by id, as this computer's book holds it: the account's roles, so one the user added on the
   * caller's computer is here too. Refused, with the roles there are, when the book has not reached this computer yet.
   */
  private async roleHere(id: string): Promise<RoleDef> {
    const { roles } = await this.deps.runtime.agentBook.inUse();
    const role = roleNamed(id, roles);
    if (!role) throw new Refused(`${unknownRoleRefusal(id, roles) ?? `Unknown role "${id}".`} ${this.deps.here} may not have the account's roles yet. Nothing was started.`);
    return role;
  }

  /** The repository a delegated start's commit is checked in: the folder named, else the project's default. */
  private async repoOf(projectId: string | null, folderId: string | undefined): Promise<string> {
    const project = projectId ? (await this.deps.workspace.state()).projects.find((p) => p.id === projectId) : undefined;
    const folder = project ? chosenFolder(project, folderId) : null;
    if (!project || !folder) throw new Refused(`${this.deps.here} has no such project, so nothing was started.`);
    if (!folder.isGit) throw new Refused(`${project.name} is a plain folder on ${this.deps.here}, so it cannot start from a pushed branch. Nothing was started.`);
    return folder.path;
  }

  async checkStash(projectId: string): Promise<void> {
    await this.mayStart();
    if (this.deps.projectKeptOff?.(projectId) || this.deps.keptOff().includes(projectId)) throw new Refused('That project is kept off Kestrel Connect.');
  }

  /** What a repeated start answers: the session it started, as it is now. */
  private async answerFor(sessionId: string): Promise<StartAnswer> {
    const state = await this.deps.workspace.state();
    const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
    return session ? { sessionId, title: session.title, agent: session.agent, note: session.note } : { sessionId };
  }

  private async startOnce({ localWork, timeoutMinutes, projectId, folderId, presetId, agent, model, modelPicked, effort, fast, mode, text, draftId, attachments, base }: Omit<ConnectOpArgs['session.start'], 'startId'>, id?: string): Promise<StartAnswer> {
    await this.mayStart();
    const { presets } = await this.deps.runtime.whoDoesWhat.current();
    // The agent's list is asked for only when a model is named, and only the agent named: a start is accepted quickly.
    const agents = model !== undefined && agent !== undefined ? await agentModels(this.deps.runtime, agent) : [];
    const pick = { ...(presetId !== undefined ? { presetId } : {}), ...(agent !== undefined ? { agent } : {}), ...(model !== undefined ? { model } : {}), ...(modelPicked ? { modelPicked } : {}), ...settingsOf({ effort, fast }), ...(mode !== undefined ? { mode } : {}) };
    const run = remoteStartRun(pick, presets, await this.deps.workspace.getUiState(), this.deps.here, agents);
    await this.refuseAgentThatCannotRun(run.agent, agents);
    const where = await this.whereToStart(projectId ?? null, base);
    const session = await this.deps.runtime.start({ ...run, dispatchedTimeoutMinutes: timeoutMinutes, ...(id ? { id } : {}), projectId: where.projectId, folderId: where.clone ? null : (folderId ?? null), prompt: text, draft: draftRefs({ draftId, attachments }), byUser: true, localWork: where.clone ? undefined : localWork, ...(base && !where.clone ? { startBranch: base } : {}), ...(where.clone ? { clone: where.clone } : {}) });
    // The title, agent and note are for a desktop that started it, to draw its row before the head arrives (issue 52).
    return { sessionId: session.id, title: session.title, agent: session.agent, note: session.note };
  }

  /**
   * The project a start names, as this computer has it: its own project; its own project of the same repository when
   * the start names it by another computer's id; or, on a worker node, one it clones first, checked now so a refusal
   * comes before anything is made (worker-nodes.md section 9). An id it knows nothing of goes to the runtime, which says so.
   */
  private async whereToStart(projectId: string | null, base: string | undefined): Promise<{ projectId: string | null; clone?: CloneStart }> {
    if (projectId === null) {
      if (this.deps.projectKeptOff?.(null)) throw new Refused('Sessions with no project are kept off Kestrel Connect.');
      return { projectId };
    }
    const { projects } = await this.deps.workspace.view();
    const mine = projects.find((p) => !p.away && (p.id === projectId || p.alsoOn?.some((m) => m.projectId === projectId)));
    if (mine) {
      if (this.deps.projectKeptOff?.(mine.id)) throw new Refused('That project is kept off Kestrel Connect.');
      return { projectId: mine.id };
    }
    const target = cloneTargetOf(projects, projectId);
    if (!target) return { projectId };
    const clones = this.deps.clones;
    if ((this.deps.kind ?? 'app') !== 'node' || !clones) throw new Refused(doesNotHave(this.deps.here, target.name));
    const plan = await checkClone(target, { node: this.deps.here, keptOff: this.deps.keptOff(), ...(base ? { base } : {}), probe: clones.probe });
    return { projectId: null, clone: cloneStart(clones.cloner, plan, base) };
  }

  /**
   * On a worker node, a start for an agent that cannot run there is refused with the node's own sentence (which names
   * it and the command to run there; runtime/agent-trouble.ts), instead of a session whose first turn fails. The app
   * lets the session start and says it on the session, as before.
   */
  private async refuseAgentThatCannotRun(agent: Agent, known: readonly AgentModels[]): Promise<void> {
    if ((this.deps.kind ?? 'app') !== 'node') return;
    const here = (known.length > 0 ? known : await agentModels(this.deps.runtime, agent, false)).find((a) => a.agent === agent);
    if (here && !here.available) throw new Refused(here.reason?.trim() || `${AGENT_LABEL[agent]} cannot run on ${this.deps.here} now.`);
  }
}
