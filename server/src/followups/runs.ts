import { randomUUID } from 'node:crypto';
import { nextRunner, orchestratorsOf, type ModelPreset } from '@kestrel/agent-contract';
import type { SessionRuntime } from '../runtime.ts';
import type { Agent } from '@kestrel/agent-contract/core';
import type { Workspace } from '../workspace.ts';
import type { Persistence } from '../persistence/types.ts';
import { hasSubsteps, hasUnassignedWork, isRunning, itemPrompt, orchestrates, runInstructions, type FollowupRow, choiceMark, needsDecision, actionText, WORKS_WITHOUT_USER } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import { CHOOSE_FIRST } from './edit.ts';
import type { FollowupsService } from './service.ts';
import type { RunComputer } from './computers.ts';
import { usualRunInstructions } from './run-instructions.ts';
import { PlanEngine } from './plan-engine.ts';
import { RunCombiner } from './combiner.ts';
import { RunOrchestrator } from './orchestrator.ts';
import { UnaskedCombiner } from './unasked.ts';
import { PLAN_PERMISSION } from './plan-permission.ts';
import { FollowupPlans, PLAN_STARTS_ITS_OWN } from './plans.ts';
import { COMPLETE_ITEM } from './words.ts';

export const RUN_GONE = 'The session that ran this followup was deleted, and the computer that ran it no longer keeps the list. Make a new followup from it to run it again.';
export const RUN_HAS_INSTRUCTIONS = 'This list has a plan already. Review it again with these instructions, or change what the run may do on its plan.';
type Run = { id: string; machine: string | null; /** The user named the computer when the list was run (a phone asks), so a plan keeps to it. */ chosen?: true; snapshot: FollowupRow; folder: string | undefined; agent?: Agent };
type RunAnswer = { sessionId: string } | { computers: Computer[] };
type Computer = RunComputer;

/** What a run asks before it starts here; a run already here is only answered. Each throws the reason it may not. */
export interface StartChecks {
  /** How the user wants this run to go; absent or blank: by their default. */
  instructions?: string;
  /** Asked by a client that lets the user choose among several computers first (a phone); anywhere else the plan says where each part runs. */
  chooses?: boolean;
  /** For a run asked from another device: whether this computer takes starts from one. */
  mayStart?: () => Promise<unknown>;
  /** Takes the start for this computer in the account (claim.ts), last, before anything is written, on a retry too: the computer to write down as the runner. */
  claim?: (row: FollowupRow) => Promise<string | null>;
  /** Sends what was written down to the account, before the session starts. */
  publish?: (row: FollowupRow) => Promise<void>;
}

export class FollowupRuns {
  private readonly starts = new Map<string, Promise<RunAnswer>>();
  private readonly delegating = new Set<string>();

  /** The plan of each run (plans.ts), and what starts its work (plan-engine.ts). A run from before plans has neither. */
  readonly plans: FollowupPlans;
  readonly engine: PlanEngine;
  /** What tells the run's session what came of its work (orchestrator.ts). */
  readonly orchestrator: RunOrchestrator;
  /** What brings its finished work together (combiner.ts). */
  readonly combiner: RunCombiner;
  /** What brings it together when the run's session did not (unasked.ts). */
  readonly unasked: UnaskedCombiner;

  constructor(private readonly db: Persistence, private readonly workspace: Workspace, private readonly runtime: SessionRuntime, private readonly lists: FollowupsService) {
    this.plans = new FollowupPlans(workspace, runtime, lists, this);
    this.engine = new PlanEngine(workspace, runtime, lists, this);
    this.combiner = new RunCombiner(workspace, runtime, lists, this);
    this.orchestrator = new RunOrchestrator(db, workspace, runtime, lists, this);
    this.unasked = new UnaskedCombiner(workspace, lists, this);
  }

  async close(): Promise<void> {
    await Promise.all([this.plans.close(), this.engine.close(), this.orchestrator.close(), this.combiner.close(), this.unasked.close()]);
  }

  isStarting(id: string): boolean {
    return this.starts.has(id);
  }

  /** Whether this computer runs the list: only it keeps the run. */
  async isHere(followup: string, session: string): Promise<boolean> {
    return (await this.runById(session))?.snapshot.id === followup;
  }

  /** The computer the user chose for a run's work when it was started; null for this one, undefined when none was asked for. */
  async chosenFor(session: string): Promise<string | null | undefined> {
    const run = await this.runById(session);
    return run?.chosen ? run.machine : undefined;
  }

  /** The directory of the source session, for work in the followup's own project. */
  async folderOf(session: string): Promise<string | undefined> {
    return (await this.runById(session))?.folder;
  }

  private async runById(id: string): Promise<Run | null> {
    return JSON.parse(await this.db.getSetting('followup.run.session.' + id) ?? 'null');
  }

  start(id: string, choice: unknown, discover: (row: FollowupRow) => Promise<Computer[]>, checks: StartChecks = {}) {
    const prior = this.starts.get(id);
    if (prior) return prior;
    const pending = this.launch(id, choice, discover, checks).finally(() => this.starts.delete(id));
    this.starts.set(id, pending);
    return pending;
  }

  /** The run of a list this computer let go of past its limit (another computer may still have it): only ever answered, never started. */
  private async runOfLetGo(id: string, sessions: readonly { id: string }[]): Promise<RunAnswer> {
    const [gone, runner] = await Promise.all([this.lists.letGoOf(id), this.lists.runnerOf(id)]);
    if (!gone || gone.archived || !runner) throw new Refused('Restore this followup before running it.');
    if (!sessions.some(session => session.id === runner.session)) throw new Refused(RUN_GONE);
    return { sessionId: runner.session };
  }

  private async launch(id: string, choice: unknown, discover: (row: FollowupRow) => Promise<Computer[]>, { chooses, mayStart, claim, publish, instructions: own }: StartChecks): Promise<RunAnswer> {
    const row = (await this.lists.view()).rows.find(entry => entry.id === id);
    const state = await this.workspace.state();
    const sessions = [...state.sessions, ...state.archived.sessions];
    if (!row) return this.runOfLetGo(id, sessions);
    if (row.followupArchived) throw new Refused('Restore this followup before running it.');
    let run = row.runSessionId ? await this.runById(row.runSessionId) : null;
    const isThere = run !== null && sessions.some(session => session.id === run!.id);
    if (row.plan && own && own !== row.plan.instructions?.text) throw new Refused(RUN_HAS_INSTRUCTIONS);
    if (run && isThere && row.plan) return { sessionId: run.id };
    if (run && isThere) {
      if (hasUnassignedWork(row)) {
        const computers = await discover(row);
        if (!computers.length) throw new Refused('No connected computer can take workers for this followup.');
        if (!computers.some(entry => entry.id === run!.machine)) {
          if (choice === undefined) return { computers };
          const computer = computers.find(entry => entry.id === choice);
          if (!computer) throw new Refused('That computer can no longer take workers for this followup.');
          await this.db.putSetting('followup.run.session.' + run.id, JSON.stringify({ ...run, machine: computer.id, agent: computer.agent }));
        }
      }
      return { sessionId: run.id };
    }
    await mayStart?.();
    // Work the user confirmed is kept: only its session is made again.
    if (run && row.plan && isRunning(row.plan)) {
      await this.revive(row);
      return { sessionId: run.id };
    }
    const source = sessions.find(session => session.id === row!.sessionId);
    const reviewer = await this.reviewer(row);
    const instructions = runInstructions(own || null, await usualRunInstructions(this.workspace.settings));
    await this.plans.brief(row, instructions);
    let on: Pick<Run, 'machine' | 'chosen' | 'agent' | 'folder'> | null = run;
    if (!on) {
      const computers = await discover(row);
      if (!computers.length) throw new Refused('No connected computer can take workers for this followup.');
      if (choice === undefined && chooses && computers.length > 1) return { computers };
      const computer = choice === undefined ? computers[0] : computers.find(entry => entry.id === choice);
      if (!computer) throw new Refused('That computer can no longer take workers for this followup.');
      const folder = state.projects.find(project => project.id === row!.projectId)?.folders.find(entry => entry.id === source?.folderId)?.path;
      on = { machine: computer.id, ...(choice === undefined ? {} : { chosen: true as const }), folder, agent: computer.agent };
    }
    const runner = (await claim?.(row)) ?? null;
    // The claim read the account's book: the list may have changed since it was looked at.
    const latest = (await this.lists.view()).rows.find(entry => entry.id === id);
    if (!latest || latest.followupArchived) throw new Refused('Restore this followup before running it.');
    const context = await this.plans.brief(latest, instructions);
    const runId = latest.runSessionId ?? randomUUID();
    const snapshot = await this.lists.patch(latest, { runSessionId: runId, review: true, instructions, ...(runner ? { runner } : {}) });
    run = { id: runId, ...on, snapshot };
    await this.db.putSetting('followup.run.session.' + run.id, JSON.stringify(run));
    await publish?.(snapshot);
    await this.runtime.start({ id: run.id, ...reviewer, permission: PLAN_PERMISSION, projectId: null, title: row.title, context, prompt: `Review the followup “${row.title}” and propose a plan.` });
    return { sessionId: run.id };
  }

  /**
   * Who plans the list: the user's Orchestrate choice in Who does what, the first that can start here. With none, the
   * agent of the session the followup came from, else the first that can, on its own default model.
   */
  async reviewer(row: FollowupRow): Promise<Pick<ModelPreset, 'agent'> & Partial<Pick<ModelPreset, 'model' | 'effort' | 'fast'>>> {
    const state = await this.workspace.state();
    const source = [...state.sessions, ...state.archived.sessions].find(session => session.id === row.sessionId);
    const { available } = await this.runtime.agentAvailability();
    const chosen = nextRunner(orchestratorsOf(await this.runtime.whoDoesWhat.current()), [], available);
    if (chosen) return { agent: chosen.agent, model: chosen.model, effort: chosen.effort, fast: chosen.fast };
    const agent = available.find(candidate => candidate === source?.agent) ?? available[0];
    if (!agent) throw new Refused('Connect a local agent to start the orchestrator.');
    return { agent };
  }

  /** The run's session, there to be asked: restored when it was archived; false when it is gone. */
  private async restored(session: string): Promise<boolean> {
    const state = await this.workspace.state();
    if (state.sessions.some(entry => entry.id === session)) return true;
    if (!state.archived.sessions.some(entry => entry.id === session)) return false;
    await this.workspace.setArchived('session', session, false);
    return true;
  }

  /** Another review of the list, in the run's own session. */
  async reviewIn(row: FollowupRow, context: string): Promise<void> {
    const id = row.runSessionId!;
    if (await this.restored(id)) await this.runtime.reply(id, context, {}, { composed: true });
    else await this.runtime.start({ id, ...(await this.reviewer(row)), permission: PLAN_PERMISSION, projectId: null, title: row.title, context, prompt: `Review the followup “${row.title}” and propose a plan.` });
  }

  /** Makes sure the session the plan's work is started from is there: every session of the plan is its child. */
  async revive(row: FollowupRow): Promise<void> {
    if (await this.restored(row.runSessionId!)) return;
    await this.runtime.start({
      id: row.runSessionId!, ...(await this.reviewer(row)), permission: PLAN_PERMISSION, projectId: null, title: row.title, context: PLAN_STARTS_ITS_OWN,
      prompt: `Take up the run of the followup “${row.title}”: its reports come to you. Say that you are ready and end your turn.`,
    });
  }

  async itemsFor(id: string) {
    const run = await this.runById(id);
    const row = run && (await this.lists.view()).rows.find(entry => entry.id === run.snapshot.id && !entry.followupArchived);
    return row ? row.items.filter(item => !needsDecision(item, item.launchedSessionId !== undefined)).map(item => ({
      text: actionText(item, true), depth: item.depth, checked: item.checked, key: item.launchKey, worker: item.launchedSessionId,
    })) : null;
  }

  async shouldConstrain(id: string) {
    return this.runById(id);
  }

  /** The list whose plan a session orchestrates, whole or one track of it, archived or not; null for any other session and for a run from before plans. */
  async planLedBy(session: string): Promise<FollowupRow | null> {
    return (await this.lists.view()).rows.find((row) => orchestrates({ ...row, followupArchived: false }, session)) ?? null;
  }

  async assign<T>(run: Run, key: string | undefined, start: (work: { id: string; project: string | null; projectId: string | null; folder?: string; machine?: string; brief: string; agent?: Agent; validate: () => Promise<void> }) => Promise<T>): Promise<T> {
    const lock = run.id;
    if (this.delegating.has(lock)) throw new Refused('An assignment is already in progress.');
    this.delegating.add(lock);
    try {
      const row = (await this.lists.view()).rows.find(entry => entry.id === run.snapshot.id);
      if (!row || row.followupArchived) throw new Refused('That followup is unavailable.');
      if (row.plan) throw new Refused(PLAN_STARTS_ITS_OWN);
      const index = row.items.findIndex(item => item.launchKey === key && key);
      const item = row.items[index];
      if (!item?.launchKey || item.checked) throw new Refused('Choose an unchecked item by its saved key.');
      const state = await this.workspace.view();
      const existing = item.launchedSessionId;
      if (existing) throw new Refused(`This item already has an assigned session (${existing}). Continue it with ask_session.`);
      requireLeaf(row, index);
      if (needsDecision(item)) throw new Refused(CHOOSE_FIRST);
      const project = state.projects.find(entry => entry.id === run.snapshot.projectId);
      if (run.snapshot.projectId && !project) throw new Refused('The followup project is unavailable.');
      if (project && run.machine && this.runtime.elsewhere?.keptOff().includes(project.id)) throw new Refused('The followup project is kept off Kestrel Connect.');
      const reservation = 'followup.run.item.' + item.launchKey;
      const id = await this.db.getSetting(reservation) ?? randomUUID();
      await this.db.putSetting(reservation, id);
      if ([...state.sessions, ...state.archived.sessions].some(session => session.id === id)) {
        await this.link(run.id, id, key!);
        throw new Refused(`This item already has an assigned session (${id}).`);
      }
      const brief = itemPrompt('start', row, index,
        `Carry out this checklist item. When the work is complete, call send_note with session ${run.id} and note exactly "${COMPLETE_ITEM}" to check off your item. Ask for input if blocked. ${WORKS_WITHOUT_USER}`);
      const validate = async () => {
        const latest = (await this.lists.view()).rows.find(entry => entry.id === row.id);
        const index = latest?.items.findIndex(entry => entry.launchKey === key) ?? -1;
        const target = latest?.items[index];
        if (!latest || latest.followupArchived || !target || target.checked || target.launchedSessionId
          || target.text !== item.text || target.context !== item.context || target.notes !== item.notes || target.depth !== item.depth
          || choiceMark(target) !== choiceMark(item) || needsDecision(target)) {
          throw new Refused('The checklist changed while this assignment was pending. Check session_status and try again.');
        }
        requireLeaf(latest, index);
      };
      return await start({ id, validate, project: project?.name ?? null, projectId: project?.id ?? null, folder: run.folder, machine: run.machine ?? undefined, brief, agent: run.agent });
    } finally {
      this.delegating.delete(lock);
    }
  }

  async link(runId: string, worker: string, key: string) {
    const run = await this.runById(runId);
    if (!run) throw new Refused('The followup run is unavailable.');
    await this.lists.patch(run.snapshot, { launchKey: key, launchedSessionId: worker });
  }

  async complete(runId: string, worker: string, title: string, machine: string | null) {
    const run = await this.runById(runId);
    if (!run || (machine !== null && !(await this.workspace.elsewhere()).children.some(child => child.childId === worker && child.parentId === runId && child.machine.id === machine))) throw new Refused('This session is not assigned to the followup run.');
    const row = (await this.lists.view()).rows.find(entry => entry.id === run.snapshot.id);
    let item = row?.items.find(entry => entry.launchedSessionId === worker);
    if (!item && row && machine && (await this.workspace.elsewhere()).children.some(child => child.childId === worker && child.parentId === runId && child.machine.id === machine)) {
      for (const candidate of row.items) {
        if (!candidate.launchKey || candidate.launchedSessionId) continue;
        if (await this.db.getSetting('followup.run.item.' + candidate.launchKey) !== worker) continue;
        await this.link(runId, worker, candidate.launchKey);
        item = candidate;
        break;
      }
    }
    if (!row || !item?.launchKey || await this.db.getSetting('followup.run.item.' + item.launchKey) !== worker) {
      throw new Refused('This session has no assigned item in the followup.');
    }
    await this.lists.patch(row, { completion: { key: item.launchKey, worker, title } });
  }

  async undo(rowId: string, token: unknown) {
    const row = (await this.lists.view()).rows.find(entry => entry.id === rowId);
    if (!row) throw new Refused('The followup is unavailable.');
    await this.lists.patch(row, { undoCompletion: token });
  }
}

function requireLeaf(row: FollowupRow, index: number) {
  if (hasSubsteps(row, index)) {
    throw new Refused('Assign the substeps of this item. Their completion checks the parent automatically.');
  }
}
