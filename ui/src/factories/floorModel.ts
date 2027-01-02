// What the factory level's pages say (design/factories-studio), worked out from the store's slices: what waits on the
// user across factories, a run's status and title, an arrival's decision in words, and the Arrivals filter. Pure and
// browser-safe: the pages and their tests use it, and each word below means one thing on every page.
import { workflowRunsOn, type Workflow } from '@kestrel/agent-contract/workflows';
import { answerWords } from '@kestrel/agent-contract/workflows';
import { ARRIVALS_PUSHED, type ArrivalSummary, type ArrivalDecision, type ArrivalSourceKind } from '@kestrel/agent-contract/sessions';
import { runFactoryOf } from '@kestrel/agent-contract/factories';
import { endedFailed, FAILED_RUN_DAYS_DEFAULT, failedEndStage, firstLine, isRunningNow, isStopping, leftOutLine, retryClosed, runGroup, type Run } from '@kestrel/agent-contract/workflows';
import { shortLineOf } from '@kestrel/agent-contract/sessions';
import { endingOf, failedStages, failedStepsWords, failurePoint } from '@kestrel/factories';
import { isBuiltInWorkflow, PR_WORKFLOW_ID } from '@kestrel/agent-contract/reviews';
import { sessionWorkflows, workflowCardKey, workflowCardShown } from '@kestrel/agent-contract/reviews';
import { projectOn } from '@kestrel/agent-contract/delegation';
import type { Project, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import type { PullRequestLookup } from '@kestrel/agent-contract/core';
import type { Sourced } from '@kestrel/agent-contract/core';
import { isOwnLesson, type AgentLesson } from '@kestrel/agent-contract/factories';

/**
 * Use live definitions so an open manual routing form follows changes to the workflow's computer list. `on`: the computer
 * whose workflows are offered (an arrival's or a run's, which does the route there), or every computer of the account
 * when absent (a start by hand goes to a computer the workflow runs on; Matt, 2026-12-20).
 */
export function routeWorkflows(workflows: readonly { id: string; factory: string; builtIn?: boolean; def: Pick<Workflow, 'name' | 'project' | 'on'> }[], factory: string, on?: { id: string; name?: string | undefined }) {
  return workflows.filter(w => w.factory === factory && !w.builtIn && (!on || workflowRunsOn(w.def.on, on.id, on.name ? [on.name] : [])))
    .map(w => ({ id: w.id, name: w.def.name, project: w.def.project }));
}

/** A run's status as its row says it: what it waits on the user for, or where it is. */
export type RunStatus = 'Agent question' | 'Design review' | 'QA failure' | 'Gate' | 'Waiting on you' | 'Running' | 'Stopping' | 'Paused' | 'Stopped' | 'Failed' | 'Finished';
/** An arrival's status: the foreman's decision, or what it waits on. */
export type ArrivalStatus = 'Needs a decision' | 'With the foreman' | 'Routed' | 'Declined' | 'Could not start';
export type Status = RunStatus | ArrivalStatus;

const NEEDS_YOU: readonly Status[] = ['Needs a decision', 'Agent question', 'Design review', 'QA failure', 'Gate', 'Waiting on you'];
export const needsYou = (s: Status): boolean => NEEDS_YOU.includes(s);

/** What answering it is called on Factory overview's rows. */
export const ANSWER_WORDS: Partial<Record<Status, string>> = {
  'Needs a decision': 'Review request',
  'Agent question': 'Answer question',
  'QA failure': 'Review finding',
  'Gate': 'Answer gate',
  'Design review': 'Review design',
  'Waiting on you': 'Answer',
};

export function runStatus(run: Run): RunStatus {
  if (run.state === 'paused') return 'Paused';
  // Stopped, with steps that always run still to do: it is a run under way until they are over.
  if (isStopping(run)) return 'Stopping';
  const group = runGroup(run);
  // Ended as failed, or past a stage whose last visit failed (`endingOf`, the one rule Results and the red count use).
  if (endedFailed(run) || (run.state === 'ended' && endingOf(run) === 'failed')) return 'Failed';
  if (group === 'finished') return 'Finished';
  if (group === 'stopped') return 'Stopped';
  if (isRunningNow(run)) return 'Running';
  if (run.ask) return run.ask.kind === 'design' ? 'Design review' : run.ask.kind === 'verify' ? 'QA failure' : 'Agent question';
  const stage = run.at ? run.def.stages[run.at] : undefined;
  if (stage && 'gate' in stage.does) return 'Gate';
  return 'Waiting on you';
}


/**
 * The action available from the Runs listing for a run, on any computer of the account: the control is carried to the
 * computer that runs it (`controlRun`). Matt, 2026-12-20: no control of a run is only for the computer that holds it.
 * A failed scheduled run whose worktree is kept no longer has no Retry stage; `failedRunDays`: the account's keep time.
 */
export function listingControl(run: Run, failedRunDays = FAILED_RUN_DAYS_DEFAULT, now = Date.now()): 'pause' | 'resume' | 'retry' | undefined {
  if (isBuiltInWorkflow(run.workflow.id)) return;
  const status = runStatus(run);
  if (status === 'Running') return 'pause';
  if (status === 'Paused') return 'resume';
  if (status === 'Stopped' || (failedEndStage(run) && !retryClosed(run, now, failedRunDays))) return 'retry';
}

/**
 * Whether a person can stop the run from Factories: anything not already over, on any computer of the account (the stop
 * is carried to the one that runs it), the pull request workflow's included (its card's cancel). Matt, 2026-12-18:
 * "Sometimes they get stuck ... I can't get to the card."
 */
export const canStopRun = (run: Pick<Run, 'state'>): boolean => run.state === 'running' || run.state === 'waiting' || run.state === 'paused';

export function decisionLabel(run: Run): string | undefined {
  const status = runStatus(run);
  if (!needsYou(status)) return;
  if (isBuiltInWorkflow(run.workflow.id)) return run.data.awaitingStart ? 'Choose options' : 'Open workflow card';
  return run.startWait ? 'Choose options' : ANSWER_WORDS[status];
}

/** Resolve the owner of the exact PR workflow card, including why it cannot be opened. */
export function runDecisionOwner(run: Pick<Run, 'id' | 'lead'>, owner: SessionView | undefined, archived: WorkspaceState['archived'] | undefined, putAway: ReadonlySet<string>) {
  const flow = owner && sessionWorkflows(owner).find(({ id }) => id === run.id);
  if (owner && flow && workflowCardShown(flow, putAway.has(workflowCardKey(owner.id, flow)))) return { kind: 'card', session: owner } as const;
  const session = archived?.sessions.find(({ id }) => id === run.lead);
  if (archived && session) {
    const container = archived.groups.find(({ id }) => id === session.groupId)?.name ??
      archived.projects.find(({ id }) => id === session.filing.projectId)?.name;
    return { kind: 'archived', session, container } as const;
  }
  return owner ? { kind: 'unavailable', session: owner } as const : { kind: 'missing' } as const;
}

/** The PR store's requests by session, as the store holds them (`pullRequests`). */
export type RequestLookups = ReadonlyMap<string, Sourced<PullRequestLookup>>;

/**
 * What a run is called. A pull request workflow's run by its request, as the composer's card names it: the PR store's
 * title for its number, else the title it opened with, else its number. Scheduled runs take the saved input name
 * because the scheduler can supply generic text. Chained runs inherit the source but have their own brief. A run started
 * for a request to another factory takes the request's title; any other run the short line of what it was given (its
 * first line, a leading "Label:" or "(...)" preamble dropped, clipped at a word; shared/request-title.ts).
 */
export function runTitle(run: Pick<Run, 'input' | 'workflow' | 'data' | 'lead'>, requests?: RequestLookups): string {
  if (run.input.kind === 'schedule' && !run.input.chain && run.workflow.id !== PR_WORKFLOW_ID) {
    return run.input.sourceName?.trim() || run.workflow.name;
  }
  if (run.workflow.id !== PR_WORKFLOW_ID) return run.input.title?.trim() || shortLineOf(run.input.text) || run.workflow.name;
  const given = firstLine(run.input.text);
  const number = typeof run.data?.number === 'number' ? run.data.number : undefined;
  const lookup = run.lead ? requests?.get(run.lead) : undefined;
  const stored = lookup?.state === 'ready' && number !== undefined ? lookup.value.pullRequests.find((pr) => pr.number === number)?.title : undefined;
  return stored || given || (number !== undefined ? `Pull request #${number}` : 'Pull request not opened yet');
}

/**
 * "1 failed stage" for a run that succeeded though a stage failed on the way, tried again or dealt with after, and "1
 * failed step" for one of its stages' steps that did, which changed nothing the run went by; else null.
 */
export function failedOnTheWay(run: Run): string | null {
  if (runStatus(run) !== 'Finished') return null;
  const count = failedStages(run).length;
  return [count ? `${count} failed ${count === 1 ? 'stage' : 'stages'}` : null, failedStepsWords(run)].filter(Boolean).join(' · ') || null;
}

/**
 * "Finished · 1 failed step": what a run that went to its end is called when a step after one of its stages failed. Its
 * card and every list of runs take the words from here; null for any other run, which each words as it did.
 */
export function finishedWords(run: Run): string | null {
  const status = runStatus(run);
  return status === 'Finished' && failedStepsWords(run) ? `${status} · ${failedOnTheWay(run)}` : null;
}

/**
 * The stage an ended run failed at; null for any other run. A run its definition or a person ended as failed is at the
 * stage that decided it, where Retry stage is (`failedEndStage`), even past an earlier failure that was dealt with. One
 * read as failed from its history is at the stage whose last visit failed (`failurePoint`).
 */
export function failedAtStage(run: Run): string | null {
  if (endedFailed(run)) return failedEndStage(run);
  return run.state === 'ended' && runStatus(run) === 'Failed' ? failurePoint(run) : null;
}

/** The stage a run is at, or last was, by name; for one that ended as a failure, the stage it failed at. */
export function runStage(run: Run): string {
  if (run.workflow.id === PR_WORKFLOW_ID && run.data.awaitingStart) return 'Start options';
  const id = run.at ?? failedAtStage(run) ?? run.history.at(-1)?.stage ?? null;
  return (id && run.def.stages[id]?.name) || (run.state === 'ended' ? 'Done' : 'Starting');
}

export function arrivalStatus(decision: ArrivalDecision): ArrivalStatus {
  if (decision === 'asked') return 'Needs a decision';
  if (decision === 'pending') return 'With the foreman';
  if (decision === 'declined') return 'Declined';
  if (decision === 'failed') return 'Could not start';
  return 'Routed';
}

/** Where an arrival came from, as its row's second line says it. */
export const SOURCE_WORDS: Record<ArrivalSourceKind, string> = {
  hook: 'Address',
  ticket: 'Ticket',
  'pull-request': 'Pull request',
  schedule: 'Schedule',
  you: 'Direct request',
  session: 'Session',
  workflow: 'Workflow',
  factory: 'Another factory',
};
export const arrivalTitle = (a: Pick<ArrivalSummary, 'source' | 'firstLine'>): string =>
  a.source.kind === 'schedule' ? a.source.name.trim() || a.firstLine : a.firstLine;

export function sourceLine({ source: { kind, name } }: Pick<ArrivalSummary, 'source'>): string {
  if (kind === 'schedule' || kind === 'you') return SOURCE_WORDS[kind];
  if (kind === 'session' || kind === 'workflow' || kind === 'factory') return `${SOURCE_WORDS[kind]} · ${name}`;
  return name;
}

/** Under an arrival's decision: where it went (project → workflow, one per route), else the reason or the question. */
export function decisionLine(a: Pick<ArrivalSummary, 'decision' | 'routes' | 'reason'>, projectName: (key: string) => string): string {
  if (a.decision === 'asked') return arrivalQuestion(a);
  if (a.routes.length > 0) return a.routes.map((r) => `${projectName(r.project)} → ${r.workflowName}`).join(' · ');
  if (a.decision === 'pending') return 'The foreman is choosing a project and workflow.';
  return a.reason ?? '';
}

export const arrivalQuestion = (a: Pick<ArrivalSummary, 'reason'>): string =>
  a.reason || 'Review the request and choose how to proceed.';

/** How long ago, as the drawing says it: "Now", "4 min", "3 h", "2 d". */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** One row of "Waiting on you": an arrival the foreman asked about, or a run waiting on the user. */
export interface WaitingItem {
  key: string;
  kind: 'arrival' | 'run';
  id: string;
  factory: string;
  title: string;
  status: Status;
  at: number;
  /** A run's project id and workflow name and stage; an arrival's source line. */
  project: string | null;
  workflow: string | null;
  stage: string | null;
  source: string | null;
}

const arrivalWaits = (a: Pick<ArrivalSummary, 'decision'>): boolean => a.decision === 'asked';
const runWaits = (r: Pick<Run, 'state'> & Partial<Pick<Run, 'wait'>>): boolean => runGroup(r) === 'waiting';

/** How many things wait on the user: the length of `waitingItems` over every factory, for the sidebar's count. */
export const waitingCount = (arrivals: readonly Pick<ArrivalSummary, 'decision'>[], runs: readonly Run[]): number =>
  arrivals.filter(arrivalWaits).length + runs.filter(runWaits).length;

/** Everything waiting on the user, arrivals first (nothing can start until they are answered), then runs, each oldest first. */
export function waitingItems(arrivals: readonly ArrivalSummary[], runs: readonly Run[], workflows: readonly { id: string; factory: string }[], factory?: string, titleOf: (run: Run) => string = runTitle): WaitingItem[] {
  const asked = arrivals.filter((a) => arrivalWaits(a) && (!factory || a.factory === factory)).sort((a, b) => a.at - b.at)
    .map((a): WaitingItem => ({ key: `a:${a.id}`, kind: 'arrival', id: a.id, factory: a.factory, title: arrivalTitle(a), status: arrivalStatus(a.decision), at: a.updatedAt, project: null, workflow: null, stage: null, source: sourceLine(a) }));
  const waiting = runs.filter((r) => runWaits(r) && (!factory || runFactoryOf(r, workflows) === factory)).sort((a, b) => a.updatedAt - b.updatedAt)
    .map((r): WaitingItem => ({ key: `r:${r.id}`, kind: 'run', id: r.id, factory: runFactoryOf(r, workflows) ?? '', title: titleOf(r), status: runStatus(r), at: r.updatedAt, project: r.project, workflow: r.workflow.name, stage: runStage(r), source: null }));
  return [...asked, ...waiting];
}

/** The runs of a factory (or every factory), those waiting on the user first, then the most recently changed. */
export function runsOf(runs: readonly Run[], workflows: readonly { id: string; factory: string }[], factory?: string): Run[] {
  return runs.filter((r) => !factory || runFactoryOf(r, workflows) === factory)
    .sort((a, b) => Number(needsYou(runStatus(b))) - Number(needsYou(runStatus(a))) || b.updatedAt - a.updatedAt);
}

/** The Runs list's filter, by the run's status. */
export const RUN_FILTERS = ['All', 'Waiting on you', 'Running', 'Paused', 'Stopped', 'Failed', 'Finished'] as const;
export type RunFilter = (typeof RUN_FILTERS)[number];
export const isRunFilter = (v: string): v is RunFilter => (RUN_FILTERS as readonly string[]).includes(v);
export function runShown(run: Run, filter: RunFilter): boolean {
  const status = runStatus(run);
  return filter === 'All' || (filter === 'Waiting on you' ? needsYou(status) : status === filter || (filter === 'Running' && status === 'Stopping'));
}

/** Arrivals' filter: by source kind, decision, project (repository key) and a forgiving text search. */
export interface ArrivalFilter {
  source: ArrivalSourceKind | 'all';
  status: ArrivalStatus | 'all';
  project: string | 'all';
  text: string;
}
export const NO_ARRIVAL_FILTER: ArrivalFilter = { source: 'all', status: 'all', project: 'all', text: '' };

const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);

export function arrivalShown(a: ArrivalSummary, f: ArrivalFilter, projectName: (key: string) => string): boolean {
  if (f.source !== 'all' && a.source.kind !== f.source) return false;
  if (f.status !== 'all' && arrivalStatus(a.decision) !== f.status) return false;
  if (f.project !== 'all' && !a.routes.some((r) => r.project === f.project)) return false;
  const wanted = words(f.text);
  if (wanted.length === 0) return true;
  const hay = `${arrivalTitle(a)} ${a.firstLine} ${sourceLine(a)} ${a.source.label} ${decisionLine(a, projectName)}`.toLowerCase();
  return wanted.every((w) => hay.includes(w));
}

/** The arrivals pushed for a factory, newest first, with the older pages read so far after them, each once. */
export function mergedArrivals(pushed: readonly ArrivalSummary[], older: readonly ArrivalSummary[], factory: string): ArrivalSummary[] {
  const seen = new Set<string>();
  const out: ArrivalSummary[] = [];
  for (const a of [...pushed, ...older]) {
    if (a.factory !== factory || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push(a);
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The stages a run went through to the end: done, passed, answered or skipped. */
const PASSED = new Set(['done', 'passed', 'answered', 'skipped', 'replied']);

/** The stage path along the top of a run: a tick on each stage it got past, the one it is at in bold. */
export function stagePath(run: Pick<Run, 'def' | 'history' | 'at' | 'state'>): { id: string; name: string; passed: boolean; current: boolean }[] {
  const ids = Object.keys(run.def.stages);
  const past = new Set(run.history.filter((h) => PASSED.has(h.outcome)).map((h) => h.stage));
  const current = run.state === 'ended' ? (run.history.at(-1)?.stage ?? null) : run.at;
  return ids.map((id) => ({ id, name: run.def.stages[id]!.name, passed: past.has(id) && (id !== current || run.state === 'ended'), current: id === current }));
}

/**
 * A run's stage flow once it is over (design/workflow-inputs, "Run · draft first" and "Run · review first"): each stage
 * it came to, in order, once, with what came of its last visit; a stage its options left out says so and why. And its
 * options in words for the heading ("Order: Review first").
 */
/** An answer as a card or the stage flow shows it: a toggle reads On or Off, as drawn; the rest as `answerWords` says. */
export function answerShown(field: Parameters<typeof answerWords>[0], value: Parameters<typeof answerWords>[1]): string {
  return field.kind === 'toggle' ? (value === true ? 'On' : 'Off') : answerWords(field, value);
}

const FAILED_OUTCOMES = new Set(['failed', 'exited', 'timed out', 'blocked']);

export function stageFlowOf(run: Pick<Run, 'def' | 'history' | 'options' | 'answers' | 'state'>): { flow: { id: string; name: string; leftOut: boolean; failed: boolean; text: string }[]; options: string } {
  const last = new Map<string, Run['history'][number]>();
  for (const h of run.history) if (h.outcome !== 'asked' && h.outcome !== 'replied') last.set(h.stage, h);
  // In the definition's order. A finished run also names the stages its answers closed the way to, with the reason.
  const flow = Object.keys(run.def.stages).flatMap((id) => {
    const name = run.def.stages[id]!.name ?? id;
    const h = last.get(id);
    if (h) return [{ id, name, leftOut: h.outcome === 'left out', failed: FAILED_OUTCOMES.has(h.outcome), text: h.summary || h.outcome }];
    const why = run.state === 'ended' ? leftOutLine(run, id) : null;
    return why ? [{ id, name, leftOut: true, failed: false, text: why }] : [];
  });
  const options = (run.def.options ?? []).filter((f) => run.options[f.id] !== undefined).map((f) => `${f.label}: ${answerShown(f, run.options[f.id])}`).join(' · ');
  return { flow, options };
}

/** Where a lesson went, as the Overview's Destination column says it. */
export function lessonDestination(l: Pick<AgentLesson, 'where' | 'state'>): string {
  if (l.where?.kind === 'notes') return `${l.where.project} / ${l.where.path}`;
  if (l.where?.kind === 'knowledge') return 'Knowledge base · proposed';
  return isOwnLesson(l) && l.state === 'proposed' ? 'Agent lessons · waiting for you' : 'Agent lessons';
}

/** Whether a factory may have arrivals older than those pushed: only when the push carried as many as it carries. */
export const mayHaveOlder = (pushedCount: number): boolean => pushedCount >= ARRIVALS_PUSHED;

/** How many things in each factory wait on the user: its runs waiting on them and the arrivals its foreman asked about. */
export function waitingByFactory(factories: readonly { id: string; runs: { waiting: number } }[], arrivals: readonly Pick<ArrivalSummary, 'factory' | 'decision'>[]): Map<string, number> {
  const n = new Map(factories.map((f) => [f.id, f.runs.waiting]));
  for (const a of arrivals) if (a.decision === 'asked' && n.has(a.factory)) n.set(a.factory, n.get(a.factory)! + 1);
  return n;
}

/**
 * The requests a run sent to other factories (factories/requests.ts keeps them under `data.sent`), as its page links
 * them: the arrival each became and the factory asked.
 */
export function sentRequests(w: Pick<Run, 'data'>): { arrival: string; factory: string; factoryName: string }[] {
  const raw = w.data.sent;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v) => (v && typeof v === 'object' && typeof (v as { arrival?: unknown }).arrival === 'string' && typeof (v as { factory?: unknown }).factory === 'string'
    ? [{ arrival: (v as { arrival: string }).arrival, factory: (v as { factory: string }).factory, factoryName: String((v as { factoryName?: unknown }).factoryName ?? '') }]
    : []));
}

/** The run that asked for this one, when another factory's run sent the request it was started for. */
/** A request's origin key that names a session, not a run (`sessionOriginRun` in shared/factory-requests.ts): no run to link. */
export const isSessionOrigin = (id: string): boolean => id.startsWith('session:');
export const askedByRun = (w: Pick<Run, 'input'>): string | null => (typeof w.input.data?.fromRun === 'string' && !isSessionOrigin(w.input.data.fromRun) ? w.input.data.fromRun : null);

/** A run records its project's id on the machine that ran it. */
export function runProject(projects: readonly Project[] | undefined, run: Pick<Run, 'project' | 'machine'> | undefined) {
  if (!run?.project) return undefined;
  return projects?.find(p => projectOn(p, run.machine) === run.project) ?? projects?.find(p => p.id === run.project);
}
