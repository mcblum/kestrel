// A pull request workflow is a workflow of the built-in pull request workflow (shared/pr-workflow.ts), one row of the
// workflows table like any workflow's. What the card, the column, the phone, the seen record and the rest of Kestrel read
// is its record (`PRWorkflowRecord`, the shape the workflow always had), made from the row by one function,
// `prRecordOf`. Writes the user makes to a workflow that has not started (its choices, starting it, skipping or bringing
// back the offer), the seeds of tests and the first reading of the old `pr-workflows` setting go the other way, by
// `prRunOf`; once a workflow runs, only `workflowStep` moves it (workflows/runner.ts, pull-requests/pr-actions.ts).
import { NEST_ID, NEST_NAME } from '@kestrel/agent-contract/factories';
import { endReason, newRun, type ActionWait, type StageRecord, type Run, type RunData } from '@kestrel/agent-contract/workflows';
import { PR_WORKFLOW, PR_WORKFLOW_ID, PR_WORKFLOW_VERSION, PR_STEPS, type PRStep } from '@kestrel/agent-contract/reviews';
import { workflowSteps, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import { LOCAL_RUN_MACHINE } from '../shared/account-runs.ts';
import type { PRForm } from './create.ts';
import type { PRRepair } from './repair.ts';
import type { HostKind } from '@kestrel/agent-contract/core';

export interface PRWorkflowRecord extends Omit<PRWorkflowProgress, 'repair'> {
  /** What the workflow does about the step that failed (repair.ts); a window is told only its question. */
  repair?: PRRepair;
  form?: PRForm;
  branch?: string;
  number?: number;
  host?: HostKind;
  autopilotRun?: string;
  terminal?: true;
  retry?: true;
  skipped?: true;
  cancelled?: true;
  cancellationPending?: true;
  /**
   * When the user ended it (Cancel workflow, before or after Start; design/card-cancel/): the agent may not offer a
   * workflow for the same branch again until the user has written since (`endedByUserAt` in workflow-records.ts).
   */
  endedByUserAt?: number;
  /** Started or resumed over Kestrel Connect: its Mark session complete touches only what that device may (runtime.ts). */
  connectGuard?: true;
  /** Started by what the user granted a followup's run, and only as long as they do: the followup and the combination it opens. */
  grant?: RunGrant;
}

export interface RunGrant {
  followup: string;
  combine: string;
}

/** A row of the built-in pull request workflow. */
export const isPRRun = (run: Pick<Run, 'workflow'>): boolean => run.workflow.id === PR_WORKFLOW_ID;
/** One of this computer's sessions' workflows: another computer's, read for its Factories page, are its own sessions'. */
export const isLocalPRRun = (run: Pick<Run, 'workflow' | 'machine'>): boolean => isPRRun(run) && run.machine === LOCAL_RUN_MACHINE;
/** Another computer's session's workflow, as that computer sent it: drawn here, carried out there (`pr.*Workflow`). */
export const isElsewherePRRun = (run: Pick<Run, 'workflow' | 'machine'>): boolean => isPRRun(run) && run.machine !== LOCAL_RUN_MACHINE;

/** What the record says that the row holds as its own state, not as data. */
const DERIVED = ['id', 'index', 'status', 'line', 'terminal'] as const;
/** Where the row keeps the place, status and line of a workflow that has not started (it is at no stage yet). */
const PRE = 'pre';

type Status = PRWorkflowProgress['status'];
const toneOf = (status: Status): ActionWait['tone'] => (status === 'needs your input' ? 'needs-you' : status === 'failed' ? 'failed' : 'working');
const statusOf = (tone: ActionWait['tone']): Status => (tone === 'needs-you' ? 'needs your input' : tone === 'failed' ? 'failed' : 'working');

/** The record of a pull request workflow, from its row. Read only; the same row always gives the same record. */
export function prRecordOf(run: Run): PRWorkflowRecord {
  const { [PRE]: rawPre, ...data } = run.data as RunData & { [PRE]?: { index?: number; status?: Status; line?: string; terminal?: true } };
  const kept = data as Partial<PRWorkflowRecord>;
  const steps = kept.choices ? workflowSteps(kept.choices, kept.existing) : [];
  const pre = { index: rawPre?.index ?? 0, status: rawPre?.status ?? 'working', line: rawPre?.line ?? '', ...(rawPre?.terminal ? { terminal: true as const } : {}) };
  const place = run.at ? Math.max(0, (run.route ?? steps).indexOf(run.at)) : run.visits > 0 ? steps.length : pre.index;
  let shown: { index: number; status: Status; line: string; terminal?: true };
  if (run.state === 'ended') shown = { index: steps.length, status: 'working', line: run.reason && run.reason !== endReason(run.def) ? run.reason : 'Workflow complete' };
  else if (run.state === 'stopped') shown = kept.skipped ? { ...pre, terminal: true } : { index: place, status: 'failed', line: run.reason ?? '', terminal: true };
  else if (run.visits === 0) shown = pre;
  else if (run.wait) shown = { index: place, status: statusOf(run.wait.tone), line: run.wait.line };
  else shown = { index: place, status: 'working', line: run.at ? (PR_STEPS[run.at as PRStep] ?? run.at) : '' };
  return { ...kept, id: run.id, index: shown.index, status: shown.status, line: shown.line, ...(shown.terminal ? { terminal: true as const } : {}) } as PRWorkflowRecord;
}

/** The record's own data: everything but what the row says by its state. */
function dataOf(record: PRWorkflowRecord, started: boolean): RunData {
  const data: Record<string, unknown> = { ...record };
  for (const key of DERIVED) delete data[key];
  if (!started) data[PRE] = { index: record.index, status: record.status, line: record.line, ...(record.terminal ? { terminal: true } : {}) };
  return JSON.parse(JSON.stringify(data)) as RunData;
}

export interface PRRunBase {
  /** The session the workflow belongs to: its lead. */
  lead: string;
  /** Its project, on this computer. */
  project: string | null;
  now: number;
  /** When it started: kept from the row it replaces; for a new one, after the session's others. */
  startedAt: number;
}

/**
 * The row a record is kept as: placed where the record says it is, keeping the id, history and start of the row it
 * replaces. A workflow that waits for the user's choice, or was skipped, has not started; one past its last step has
 * ended; one failed and terminal is stopped there; any other waits at its step on the outside world, saying what the
 * record says, and is looked at again on the next pass.
 */
export function prRunOf(record: PRWorkflowRecord & { id: string }, base: PRRunBase, prev: Run | null): Run {
  const steps = record.choices ? workflowSteps(record.choices, record.existing) : [];
  const started = !record.awaitingStart && !record.skipped;
  const fresh = newRun({
    id: record.id,
    workflow: { id: PR_WORKFLOW_ID, version: PR_WORKFLOW_VERSION, name: PR_WORKFLOW.name },
    // The pull request workflow is The Nest's (shared/factory-ids.ts).
    inFactory: { id: NEST_ID, name: NEST_NAME },
    def: PR_WORKFLOW,
    machine: LOCAL_RUN_MACHINE,
    lead: base.lead,
    project: base.project,
    input: { kind: 'session', text: record.title ?? record.form?.title ?? '', session: base.lead },
    data: dataOf(record, started),
    quiet: true,
  }, base.now);
  const run: Run = { ...fresh, startedAt: prev?.startedAt ?? base.startedAt, history: prev?.history ?? [], route: started ? steps : null };
  if (!started) {
    return record.skipped
      ? { ...run, state: 'stopped', reason: 'Skipped' }
      : { ...run, state: 'waiting', wait: { line: record.line, tone: record.awaitingStart ? 'needs-you' : toneOf(record.status) } };
  }
  const done = (count: number): Record<string, StageRecord> => Object.fromEntries(steps.slice(0, count).map((id) => [id, { session: null, runs: 1, tries: 1, report: { outcome: 'done', to: null, summary: '', evidence: [] } }]));
  if (record.index >= steps.length) {
    return { ...run, state: 'ended', at: null, visits: steps.length, stages: done(steps.length), reason: record.line === 'Workflow complete' || !record.line ? endReason(PR_WORKFLOW) : record.line };
  }
  const at = steps[Math.max(0, record.index)]!;
  const placed: Run = { ...run, at, visits: record.index + 1, stages: { ...done(record.index), [at]: { session: null, runs: 1, tries: 1, report: null } } };
  if (record.terminal) return { ...placed, state: 'stopped', reason: record.line };
  return { ...placed, state: 'waiting', wait: { line: record.line, tone: toneOf(record.status) } };
}
