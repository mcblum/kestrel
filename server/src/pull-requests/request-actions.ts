// The request actions in a run of any workflow of the account's (Matt, 2026-12-12; shared/request-actions.ts; Factories
// design, section 15, "Request actions in any workflow"). Each action stage is carried out as its step of the pull
// request workflow, by the same code (`advanceStep` in pr-actions.ts) and the same functions it calls (publish, ready,
// review, Autopilot, complete): never a second implementation. What differs is only what the built-in workflow keeps on
// its own record: the run keeps its request under `data.request`; the choices Autopilot gets come from the stages still
// ahead in the definition (`requestChoicesOf`); the form is the one Create pull request prepares, for the lead session's
// own branch, never a base branch; and a step done passes the stage by its pass way, as any action's does.
//
// A run works in its lead session's worktree and on its branch: its role stages are guests there (delegation.ts
// `startStage`), so every stage of one run shares that branch, and the request is the lead session's.
import type { SessionView } from '@kestrel/agent-contract/model';
import { PR_STEPS } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { baseBranchRefusal, NEEDS_REQUEST, noRequestRefusal, requestChoicesOf, requestStepOf } from '../shared/request-actions.ts';
import type { Run, RunData, RunEvent } from '@kestrel/agent-contract/shared/workflow-run';
import { stageKind } from '@kestrel/agent-contract/shared/workflow';
import type { HostKind } from '@kestrel/agent-contract/shared/host-terms';
import type { WorkflowActions } from '../workflows/runner.ts';
import type { PRForm } from './create.ts';
import { advanceStep, type PRActionDeps } from './pr-actions.ts';
import { isPRRun, type PRWorkflowRecord } from './pr-runs.ts';

export interface RequestActionDeps extends PRActionDeps {
  /** The form Create pull request prepares for the session's checkout, and the branch it is on (no draft flag yet). */
  prepare(session: SessionView): Promise<{ form: Omit<PRForm, 'draft'>; branch: string }>;
  /** The request open (or draft) for the session's branch, when there is one. */
  askToCommit?(session: SessionView): Promise<void>;
  branchWorking?(session: SessionView): boolean;
  openRequest(session: SessionView): Promise<{ number: number; host: HostKind } | null>;
}

/** What a run keeps of its request, under `data.request`. */
export interface RunRequest {
  number?: number;
  host?: HostKind;
  branch?: string;
  title?: string;
  reviewerId?: string;
  autopilotRun?: string;
  completion?: PRWorkflowRecord['completion'];
  /** The stage and try the kept review or Autopilot belongs to: another try of the same stage is a retry. */
  attempt?: string;
  commitAsked?: string;
}

const KEPT: readonly (keyof RunRequest & keyof PRWorkflowRecord)[] = ['number', 'host', 'branch', 'title', 'reviewerId', 'autopilotRun', 'completion'];

const requestOf = (run: Run): RunRequest => ((run.data.request ?? {}) as RunRequest);

/** The action a run is at, when it is a request action Kestrel carries out here. */
function actionAt(run: Run): { stage: string; name: string; step: NonNullable<ReturnType<typeof requestStepOf>> } | null {
  if (!run.at) return null;
  const stage = run.def.stages[run.at];
  if (!stage || stageKind(stage.does) !== 'action') return null;
  const step = requestStepOf((stage.does as { action: string }).action);
  return step ? { stage: run.at, name: stage.name, step } : null;
}

const live = (run: Run): boolean => run.state === 'running' || run.state === 'waiting';

export class RequestActions implements WorkflowActions {
  constructor(private readonly deps: RequestActionDeps) {}

  handles(run: Run): boolean {
    return !isPRRun(run) && live(run) && !!run.lead && actionAt(run) !== null;
  }

  async pass(runs: readonly Run[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    const state = await this.deps.workspace.state();
    const lists = await this.deps.workspace.prWorkflowLists();
    for (const run of [...runs].sort((a, b) => a.startedAt - b.startedAt)) {
      const session = state.sessions.find((s) => s.id === run.lead);
      if (!session) {
        await send(run.id, { type: 'stop', reason: 'The session the run works in is gone.' }).catch(() => null);
        continue;
      }
      await this.look(run, session, lists[session.id] ?? [], send);
    }
  }

  private async look(run: Run, session: SessionView, list: readonly PRWorkflowRecord[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    const at = actionAt(run);
    if (!at) return;
    const kept = { ...requestOf(run) };
    const attempt = `${at.stage}:${run.stages[at.stage]?.tries ?? 1}`;
    const commitAttempt = `${attempt}:${run.stages[at.stage]?.runs ?? 1}:${run.history.at(-1)?.at ?? run.startedAt}`;
    const retry = !!kept.attempt && kept.attempt.startsWith(`${at.stage}:`) && kept.attempt !== attempt;
    const base: PRWorkflowRecord = { ...kept, id: run.id, choices: requestChoicesOf(run.def, at.stage), index: 0, status: 'working', line: PR_STEPS[at.step], ...(retry ? { retry: true as const } : {}) };
    let sent = false;
    const sendFor = (flow: PRWorkflowRecord) => async (change: Partial<PRWorkflowRecord>, force = false) => {
      const next = { ...flow, ...change } as PRWorkflowRecord;
      const request: RunRequest = { attempt, ...(kept.commitAsked ? { commitAsked: kept.commitAsked } : {}) };
      for (const key of KEPT) if (next[key] !== undefined) (request as Record<string, unknown>)[key] = next[key];
      if (!force && JSON.stringify(next) === JSON.stringify(flow) && JSON.stringify(request) === JSON.stringify(kept)) return;
      sent = true;
      await send(run.id, eventFor(at.stage, next, next.index === flow.index + 1, { request: request as unknown as RunData[string] }, at.step)).catch(() => undefined);
    };
    let flow: PRWorkflowRecord;
    try {
      flow = { ...base, ...(await this.startOf(session, at, base)) };
    } catch (error) {
      return sendFor(base)({ status: 'failed', terminal: true, line: error instanceof Error ? error.message : String(error) });
    }
    const save = sendFor(flow);
    // Opened by an earlier stage of this run (a loop back to it, or a draft before an open): nothing to open again.
    if ((at.step === 'draft' || at.step === 'open') && kept.number !== undefined) return save({ index: 1 });
    const still = async () => {
      const now = await this.deps.workspace.runs.get(run.id);
      return !!now && live(now) && now.at === at.stage;
    };
    const opening = at.step === 'draft' || at.step === 'open';
    if (opening && (this.deps.branchWorking?.(session) ?? session.state === 'running')) {
      if (run.state === 'running') await save({ line: 'Waiting for the branch owner’s turn to finish.' });
      return;
    }
    await advanceStep(this.deps, {
      session, flow, step: at.step, followingLine: 'Done', list, save: (change) => save(change), still,
      ...(opening ? {
        prepare: async () => {
          const { form, branch } = await this.deps.prepare(session);
          if (branch === form.base) throw new Error(baseBranchRefusal(branch));
          return { form: { ...form, draft: at.step === 'draft' }, branch };
        },
        commit: async (reason: string) => {
          if (!(await still())) return;
          if (this.deps.askToCommit && kept.commitAsked !== commitAttempt) {
            try {
              kept.commitAsked = commitAttempt;
              await save({ line: 'Waiting for the branch owner to commit the run’s work.' }, true);
              if (await still()) await this.deps.askToCommit(session);
              return;
            } catch (error) {
              reason += ` ${error instanceof Error ? error.message : String(error)}`;
            }
          }
          await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason } });
        },
      } : {}),
    });
    // A step that only looks (a review under way, a session still on its turn) waits on the outside world, its time not counted.
    if (!sent && run.state === 'running') await save({}, true);
  }

  /** Where a step that needs an existing request finds it on the lead's branch. */
  private async startOf(session: SessionView, at: { name: string; step: string }, flow: PRWorkflowRecord): Promise<Partial<PRWorkflowRecord>> {
    if (NEEDS_REQUEST.has(at.step as never) && flow.number === undefined) {
      const open = await this.deps.openRequest(session);
      if (!open) throw new Error(noRequestRefusal(at.name));
      return { number: open.number, host: open.host };
    }
    return {};
  }
}

/** A step done is the action passed; a terminal failure stops the run; anything else waits, saying how it stands. */
function eventFor(stage: string, next: PRWorkflowRecord, done: boolean, data: RunData, step: NonNullable<ReturnType<typeof requestStepOf>>): RunEvent {
  if (next.terminal) return { type: 'stop', reason: next.line, data };
  if (done) return { type: 'action', stage, result: { outcome: 'done', data, ...((step === 'draft' || step === 'open') && next.number !== undefined ? { summary: `Request #${next.number}` } : {}) } };
  const tone = next.status === 'needs your input' ? 'needs-you' : next.status === 'failed' ? 'failed' : 'working';
  return { type: 'action', stage, result: { outcome: 'waiting', wait: { line: next.line, tone }, data } };
}
