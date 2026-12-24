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
import type { SessionView } from '@kestrel/agent-contract/core';
import { PR_STEPS } from '@kestrel/agent-contract/reviews';
import { baseBranchRefusal, NEEDS_REQUEST, noRequestRefusal, requestChoicesOf, requestStepOf } from '@kestrel/code-review';
import type { Run, RunData, RunEvent } from '@kestrel/agent-contract/workflows';
import { stageKind } from '@kestrel/agent-contract/workflows';
import type { HostKind } from '@kestrel/agent-contract/core';
import type { WorkflowActions } from '../workflows/runner.ts';
import { CommitRequired, type PRForm } from './create.ts';
import { advanceStep, type PRActionDeps } from './pr-actions.ts';
import { isPRRun, type PRWorkflowRecord } from './pr-runs.ts';

export interface RequestActionDeps extends PRActionDeps {
  /** The form Create pull request prepares for the session's checkout, and the branch it is on (no draft flag yet). */
  /**
   * The form Create pull request prepares for the session's checkout. `ask.base`: the stage's own base (shared/
   * workflow-release.ts: "develop", "line:newest", "line:{{options.<id>}}" or a branch), resolved with the run's answers.
   */
  prepare(session: SessionView, ask?: { base: string; options: Readonly<Record<string, unknown>>; run: string }): Promise<{ form: Omit<PRForm, 'draft'>; branch: string }>;
  /** The request open (or draft) for the session's branch, when there is one. */
  askToCommit?(session: SessionView): Promise<void>;
  branchWorking?(session: SessionView): boolean;
  openRequest(session: SessionView): Promise<{ number: number; host: HostKind } | null>;
  /**
   * How the session's finished review by `reviewerId` stands, with the findings it left that nobody fixed
   * (`Delegation.reviewReportOf`); '' when the session's review is another one or is not over.
   */
  reviewReport?(session: SessionView, reviewerId: string): string;
  /** The requests runs publish now (`RunPublications`), shared with the card guard. */
  publications?: RunPublications;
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
  /** What is done about the action that failed (repair.ts): of the try it failed in. */
  repair?: PRWorkflowRecord['repair'];
  /** The stage and try the kept review or Autopilot belongs to: another try of the same stage is a retry. */
  attempt?: string;
  commitAsked?: string;
  /**
   * The visit of the review stage the kept reviewer belongs to (`<stage>:<visit>`): a later visit (a loop back through a
   * build) or another review stage starts its own reviewer, never signs off on one that read earlier work.
   */
  reviewVisit?: string;
  /** What the run's last review stage reported (`reviewReport`), for the description of the request the run opens. */
  reviewReport?: string;
  /**
   * The run opened the kept request itself. A request only looked up for a stage (Watch CI finding the branch's request)
   * is acted on but never the run's own, so the session is still offered its review and Autopilot for it.
   */
  published?: true;
}

const KEPT: readonly (keyof RunRequest & keyof PRWorkflowRecord)[] = ['number', 'host', 'branch', 'title', 'reviewerId', 'autopilotRun', 'completion', 'repair'];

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

/**
 * Whether a run of one of the account's workflows that is not over owns `link`, a request linked to `sessionId`: the
 * session leads the run and the request is the one the run keeps. Such a request is the run's: the session is offered no
 * review, Autopilot or pull request workflow of its own for it, since the run's own stages carry those out unattended.
 * Any other request on the session is offered as usual. A request the run is publishing, before its number is kept, is
 * told by `RunPublications`.
 */
export const runOwnsRequestsOf = (runs: readonly Run[], sessionId: string, link: { number: number; host: HostKind }): boolean =>
  runs.some((run) => {
    if (isPRRun(run) || run.lead !== sessionId || !(live(run) || run.state === 'paused')) return false;
    const kept = requestOf(run);
    return kept.published === true && kept.number === link.number && (kept.host === undefined || kept.host === link.host);
  });

/**
 * The requests runs are publishing now, by lead session (this server's own): from just before the push until the run has
 * kept the request's number, so a request seen in that gap is told apart from one opened by hand. While a publication is
 * under way a link on its branch is the run's; once the host answered, only the request it named is.
 */
type Opened = { number: number; host: HostKind };

export class RunPublications {
  private readonly now = new Map<string, { branch: string; answer: Promise<Opened | null>; settle: (opened: Opened | null) => void; opened?: Opened }>();
  begin(sessionId: string, branch: string): void {
    let settle: (opened: Opened | null) => void = () => undefined;
    const answer = new Promise<Opened | null>((resolve) => { settle = resolve; });
    this.now.get(sessionId)?.settle(null);
    this.now.set(sessionId, { branch, answer, settle });
  }
  /** The host answered with the request it opened. */
  opened(sessionId: string, opened: Opened): void {
    const at = this.now.get(sessionId);
    if (!at) return;
    this.now.set(sessionId, { ...at, opened });
    at.settle(opened);
  }
  /** Over: the run kept the number, or the publication failed (nothing was opened). */
  end(sessionId: string): void {
    const at = this.now.get(sessionId);
    this.now.delete(sessionId);
    at?.settle(at.opened ?? null);
  }
  /**
   * Whether `link` is the request a run is publishing on `sessionId`'s branch. A link on that branch seen before the host
   * answered waits for the answer: only the request the host named is the run's, and any other (opened by hand, or there
   * already) is not, nor is anything when the publication failed.
   */
  async owns(sessionId: string, link: Opened & { branch: string }): Promise<boolean> {
    const at = this.now.get(sessionId);
    if (!at || (!at.opened && at.branch !== link.branch)) return false;
    const opened = at.opened ?? await at.answer;
    return !!opened && opened.number === link.number && opened.host === link.host;
  }
}

/**
 * Whether Autopilot may merge for the run that turned it on (`AutopilotRecord.workflowId`), checked right before the
 * host is asked: a run of one of the account's workflows only while it is not over and at its merge stage, so a pilot
 * kept from before (or one whose run stopped) never merges while the run waits at CI, a review or a gate. The one other
 * merge it allows is the repair of a failed target-branch pipeline while the run waits for that pipeline: Autopilot's
 * repair round (`repairOf` the run's Autopilot) merging the new request it opened, never the run's own request again.
 * Autopilot the user turned on, or the built-in pull request workflow's, is not held here.
 */
export function runMayMerge(run: Run | null, pilot?: { repairOf?: string; number: number }, number?: number): boolean {
  if (!run || isPRRun(run)) return true;
  if (!live(run)) return false;
  const step = actionAt(run)?.step;
  if (step === 'merge') return true;
  const kept = requestOf(run);
  return step === 'pipeline' && !!pilot?.repairOf && !!kept.autopilotRun && pilot.repairOf === kept.autopilotRun
    && number !== undefined && pilot.number === number && number !== kept.number;
}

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
    // A review belongs to the visit of the stage that started it: a later review stage (a final review after CI) or a
    // later visit of the same one (a loop back through a build) starts its own, never takes a finished one for its sign-off.
    const visits = run.stages[at.stage]?.runs ?? 1;
    const visit = `${at.stage}:${visits}`;
    // Kept before visits were recorded (`<stage>:<try>`, no `reviewVisit`): only a first visit can be the reviewer's own.
    const sameVisit = kept.reviewVisit ? kept.reviewVisit === visit : visits === 1 && !!kept.attempt?.startsWith(`${at.stage}:`);
    if (at.step === 'review' && kept.reviewerId && !sameVisit) delete kept.reviewerId;
    // A try is a try of one visit (`<stage>:<visit>:<try>`): a later visit is never a retry of an earlier one, so it never
    // adopts a review or Autopilot the earlier visit left; one kept in the old form is never taken for a retry either.
    const attempt = `${visit}:${run.stages[at.stage]?.tries ?? 1}`;
    const commitAttempt = `${attempt}:${run.history.at(-1)?.at ?? run.startedAt}`;
    if (kept.attempt !== attempt) delete kept.repair;
    const retry = !!kept.attempt && kept.attempt.startsWith(`${visit}:`) && kept.attempt !== attempt;
    const base: PRWorkflowRecord = { ...kept, id: run.id, choices: requestChoicesOf(run.def, at.stage), index: 0, status: 'working', line: PR_STEPS[at.step], ...(retry ? { retry: true as const } : {}) };
    let sent = false;
    let published = kept.published === true;
    const sendFor = (flow: PRWorkflowRecord) => async (change: Partial<PRWorkflowRecord>, force = false) => {
      const next = { ...flow, ...change } as PRWorkflowRecord;
      const done = next.index === flow.index + 1;
      // A review stage done says how its own review ended and carries forward what it left (findings that do not block).
      const report = done && at.step === 'review' && next.reviewerId ? this.deps.reviewReport?.(session, next.reviewerId) ?? '' : '';
      const reviewVisit = at.step === 'review' && next.reviewerId ? visit : kept.reviewVisit;
      const reviewReport = report || kept.reviewReport;
      const request: RunRequest = { attempt, ...(kept.commitAsked ? { commitAsked: kept.commitAsked } : {}), ...(reviewVisit ? { reviewVisit } : {}), ...(reviewReport ? { reviewReport } : {}), ...(published ? { published: true as const } : {}) };
      for (const key of KEPT) if (next[key] !== undefined) (request as Record<string, unknown>)[key] = next[key];
      if (!force && JSON.stringify(next) === JSON.stringify(flow) && JSON.stringify(request) === JSON.stringify(kept)) return;
      sent = true;
      await send(run.id, eventFor(at.stage, next, done, { request: request as unknown as RunData[string] }, at.step, report)).catch(() => undefined);
      if (request.number !== undefined) this.deps.publications?.end(session.id);
    };
    const flow = base;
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
    const publications = this.deps.publications;
    const deps: PRActionDeps = { ...this.deps, publish: async (s, form, branch, how) => {
      publications?.begin(s.id, branch ?? '');
      try {
        const opened = await this.deps.publish(s, form, branch, how);
        published = true;
        // Held until the run has kept the number (`sendFor`), which `runOwnsRequestsOf` reads from then on.
        publications?.opened(s.id, opened);
        return opened;
      } catch (error) {
        // Nothing was opened: a link held for the answer is offered as usual.
        publications?.end(s.id);
        throw error;
      }
    } };
    await advanceStep(deps, {
      session, flow, step: at.step, followingLine: 'Done', list, save: (change) => save(change), still,
      find: () => this.startOf(session, at, base),
      // A run has nobody at a card: it stops with the question's words, and Retry stage begins the repair afresh.
      giveUp: async (line, error) => {
        if (error instanceof CommitRequired) {
          const { repair: _repair, ...request } = kept;
          await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason: line, data: { request: request as unknown as RunData[string] } } }).catch(() => undefined);
        }
        else await save({ status: 'failed', terminal: true, line, repair: undefined });
      },
      ...(opening ? {
        prepare: async () => {
          const base = (run.def.stages[at.stage]?.does as { base?: unknown } | undefined)?.base;
          const { form, branch } = await this.deps.prepare(session, typeof base === 'string' ? { base, options: run.options, run: run.id } : undefined);
          if (branch === form.base) throw new Error(baseBranchRefusal(branch));
          // Only this run's own review, as its review stage reported it, goes in the description: never another review of the session.
          const body = kept.reviewReport ? `${form.body.trimEnd()}\n\n## Review\n\n${kept.reviewReport}` : form.body;
          return { form: { ...form, body, draft: at.step === 'draft' }, branch };
        },
        commit: async (asked: string) => {
          let reason = asked;
          if (!(await still())) return true;
          if (this.deps.askToCommit && kept.commitAsked !== commitAttempt) {
            try {
              kept.commitAsked = commitAttempt;
              await save({ line: 'Waiting for the branch owner to commit the run’s work.' }, true);
              if (await still()) await this.deps.askToCommit(session);
              return true;
            } catch (error) {
              reason += ` ${error instanceof Error ? error.message : String(error)}`;
            }
          }
          if (reason !== asked) throw new CommitRequired(reason);
          return false;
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
function eventFor(stage: string, next: PRWorkflowRecord, done: boolean, data: RunData, step: NonNullable<ReturnType<typeof requestStepOf>>, report = ''): RunEvent {
  if (next.terminal) return { type: 'stop', reason: next.line, data };
  const summary = (step === 'draft' || step === 'open') && next.number !== undefined ? `Request #${next.number}` : report;
  if (done) return { type: 'action', stage, result: { outcome: 'done', data, ...(summary ? { summary } : {}) } };
  const tone = next.status === 'needs your input' ? 'needs-you' : next.status === 'failed' ? 'failed' : 'working';
  return { type: 'action', stage, result: { outcome: 'waiting', wait: { line: next.line, tone }, data } };
}
