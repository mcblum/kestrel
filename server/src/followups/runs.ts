import { randomUUID } from 'node:crypto';
import type { SessionRuntime } from '../runtime.ts';
import type { Agent } from '@kestrel/agent-contract/core';
import type { Workspace } from '../workspace.ts';
import type { Persistence } from '../persistence/types.ts';
import { hasSubsteps, hasUnassignedWork, itemPrompt, type FollowupRow } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import type { FollowupsService } from './service.ts';
import type { RunComputer } from './computers.ts';

export const COMPLETE_ITEM = 'Complete my assigned followup item.';
export const RUN_GONE = 'The session that ran this followup was deleted, and the computer that ran it no longer keeps the list. Make a new followup from it to run it again.';
type Run = { id: string; machine: string | null; snapshot: FollowupRow; folder: string | undefined; agent?: Agent };
type RunAnswer = { sessionId: string } | { computers: Computer[] };
type Computer = RunComputer;

/** What a run asks before it starts here; a run already here is only answered. Each throws the reason it may not. */
export interface StartChecks {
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

  constructor(private readonly db: Persistence, private readonly workspace: Workspace, private readonly runtime: SessionRuntime, private readonly lists: FollowupsService) {}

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

  private async launch(id: string, choice: unknown, discover: (row: FollowupRow) => Promise<Computer[]>, { mayStart, claim, publish }: StartChecks): Promise<RunAnswer> {
    const row = (await this.lists.view()).rows.find(entry => entry.id === id);
    const state = await this.workspace.state();
    const sessions = [...state.sessions, ...state.archived.sessions];
    if (!row) return this.runOfLetGo(id, sessions);
    if (row.followupArchived) throw new Refused('Restore this followup before running it.');
    let run = row.runSessionId ? await this.runById(row.runSessionId) : null;
    if (run && sessions.some(session => session.id === run!.id)) {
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
    const source = sessions.find(session => session.id === row!.sessionId);
    const { available } = await this.runtime.agentAvailability();
    const agent = available.find(candidate => candidate === source?.agent) ?? available[0];
    if (!agent) throw new Refused('Connect a local agent to start the orchestrator.');
    let on: Pick<Run, 'machine' | 'agent' | 'folder'> | null = run;
    if (!on) {
      if (!hasUnassignedWork(row)) throw new Refused('There are no unchecked, unassigned items.');
      const computers = await discover(row);
      if (!computers.length) throw new Refused('No connected computer can take workers for this followup.');
      if (choice === undefined && computers.length > 1) return { computers };
      const computer = choice === undefined ? computers[0] : computers.find(entry => entry.id === choice);
      if (!computer) throw new Refused('That computer can no longer take workers for this followup.');
      const folder = state.projects.find(project => project.id === row!.projectId)?.folders.find(entry => entry.id === source?.folderId)?.path;
      on = { machine: computer.id, folder, agent: computer.agent };
    }
    const runner = (await claim?.(row)) ?? null;
    // The claim read the account's book: the list may have changed since it was looked at.
    const latest = (await this.lists.view()).rows.find(entry => entry.id === id);
    if (!latest || latest.followupArchived) throw new Refused('Restore this followup before running it.');
    if (!run && !hasUnassignedWork(latest)) throw new Refused('There are no unchecked, unassigned items.');
    const runId = latest.runSessionId ?? randomUUID();
    const snapshot = await this.lists.patch(latest, { runSessionId: runId, ...(runner ? { runner } : {}) });
    run = { id: runId, ...on, snapshot };
    await this.db.putSetting('followup.run.session.' + run.id, JSON.stringify(run));
    await publish?.(snapshot);
    const context = [
      'Orchestrate this saved followup. Do not perform the checklist work yourself.',
      'Call delegate with one task at a time. Set its brief to the item key shown below, and supply a short title. Kestrel supplies the actual brief, project and computer.',
      'Only assign independent, actionable work whose prerequisites are done. Delegate only leaf tasks. Items with substeps are summaries: their checkboxes follow their children automatically. Use session_status and the worker reports to follow progress. Surface requests for input. Do not reassign existing workers. If asked to retry a task, use ask_session to continue the assigned worker.',
      'End your turn when awaiting reports or user input. A worker explicitly completes its own item.',
      JSON.stringify({ title: run.snapshot.title, description: run.snapshot.description, sourceSession: run.snapshot.sessionId, sourceTurn: run.snapshot.turn, sourceReply: run.snapshot.replyId,
        items: run.snapshot.items.map(({ text, depth, checked, context, launchKey, launchedSessionId }) => ({ text, depth, checked, context, key: launchKey, worker: launchedSessionId })) }),
    ].join('\n\n');
    await this.runtime.start({
      id: run.id, agent, projectId: null, title: row.title, context,
      prompt: `Run the followup “${row.title}”.`,
    });
    return { sessionId: run.id };
  }

  async itemsFor(id: string) {
    const run = await this.runById(id);
    const row = run && (await this.lists.view()).rows.find(entry => entry.id === run.snapshot.id && !entry.followupArchived);
    return row ? row.items.map(({ text, depth, checked, launchKey, launchedSessionId }) => ({
      text, depth, checked, key: launchKey, worker: launchedSessionId,
    })) : null;
  }

  async shouldConstrain(id: string) {
    return this.runById(id);
  }

  async assign<T>(run: Run, key: string | undefined, start: (work: { id: string; project: string | null; projectId: string | null; folder?: string; machine?: string; brief: string; agent?: Agent; validate: () => Promise<void> }) => Promise<T>): Promise<T> {
    const lock = run.id;
    if (this.delegating.has(lock)) throw new Refused('An assignment is already in progress.');
    this.delegating.add(lock);
    try {
      const row = (await this.lists.view()).rows.find(entry => entry.id === run.snapshot.id);
      if (!row || row.followupArchived) throw new Refused('That followup is unavailable.');
      const index = row.items.findIndex(item => item.launchKey === key && key);
      const item = row.items[index];
      if (!item?.launchKey || item.checked) throw new Refused('Choose an unchecked item by its saved key.');
      const state = await this.workspace.view();
      const existing = item.launchedSessionId;
      if (existing) throw new Refused(`This item already has an assigned session (${existing}). Continue it with ask_session.`);
      requireLeaf(row, index);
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
        `Carry out this checklist item. When the work is complete, call send_note with session ${run.id} and note exactly "${COMPLETE_ITEM}" to check off your item. Ask for input if blocked.`);
      const validate = async () => {
        const latest = (await this.lists.view()).rows.find(entry => entry.id === row.id);
        const index = latest?.items.findIndex(entry => entry.launchKey === key) ?? -1;
        const target = latest?.items[index];
        if (!latest || latest.followupArchived || !target || target.checked || target.launchedSessionId
          || target.text !== item.text || target.context !== item.context || target.depth !== item.depth) {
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
