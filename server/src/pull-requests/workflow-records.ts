import { workflowActive } from '@kestrel/agent-contract/reviews';
import type { PRWorkflowRecord } from './pr-runs.ts';
import { isQuiet } from './repair.ts';

/**
 * How a session's pull request workflows are kept: a list per session, oldest first, so several requests of one
 * session each run their own workflow (design/workflow-dock/). What was stored before held one record per session,
 * and is read as a list of one.
 */
export type WorkflowLists = Record<string, PRWorkflowRecord[]>;

/** How many workflows with nothing left to do a session keeps, besides those still running. */
export const FINISHED_WORKFLOWS_KEPT = 10;

/** The stored setting, either shape, as lists. Anything that is not a record is left out. */
export function readWorkflowLists(raw: unknown): WorkflowLists {
  const lists: WorkflowLists = Object.create(null);
  if (!raw || typeof raw !== 'object') return lists;
  for (const [sessionId, value] of Object.entries(raw as Record<string, unknown>)) {
    const flows = (Array.isArray(value) ? value : [value]).filter(isRecord);
    if (flows.length) lists[sessionId] = flows;
  }
  return lists;
}

const isRecord = (value: unknown): value is PRWorkflowRecord =>
  !!value && typeof value === 'object' && typeof (value as PRWorkflowRecord).index === 'number' && !!(value as PRWorkflowRecord).choices;

/** Still doing something, or still holding something of the session's that a cancellation must hand back. */
export const workflowLive = (flow: PRWorkflowRecord): boolean =>
  workflowActive(flow) || !!(flow.cancelled && (flow.cancellationPending || flow.reviewerId || flow.autopilotRun));

const same = (a: PRWorkflowRecord, b: PRWorkflowRecord): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Which stored workflow `expected` names: its instance, or for one stored before ids, the identical record. */
function indexOf(list: readonly PRWorkflowRecord[], expected: PRWorkflowRecord): number {
  return expected.id ? list.findIndex(flow => flow.id === expected.id) : list.findIndex(flow => same(flow, expected));
}

/**
 * The list after one write, or null when `expected` is not what is stored (someone else changed it first).
 * - `expected` a record: that workflow is replaced by `record`, and only that one.
 * - `expected` null: `record` is a new workflow, added after the others.
 * - `expected` left out: the workflow with `record`'s id is replaced, or added when there is none. A record with no id
 *   (a caller from before a session held several) replaces the session's workflows, as it always did.
 */
export function putWorkflow(list: readonly PRWorkflowRecord[], record: PRWorkflowRecord, expected?: PRWorkflowRecord | null, id?: string): PRWorkflowRecord[] | null {
  if (expected === undefined) {
    if (!id) return [record];
    const at = list.findIndex(flow => flow.id === id);
    return at < 0 ? pruned([...list, record]) : list.map((flow, index) => index === at ? record : flow);
  }
  if (expected === null) return pruned([...list, record]);
  const at = indexOf(list, expected);
  if (at < 0 || !same(list[at]!, expected)) return null;
  return list.map((flow, index) => index === at ? record : flow);
}

/** Every workflow still running, and the newest `FINISHED_WORKFLOWS_KEPT` of the rest, in their order. */
export const prunedWorkflows = (list: readonly PRWorkflowRecord[]): PRWorkflowRecord[] => pruned(list);
function pruned(list: readonly PRWorkflowRecord[]): PRWorkflowRecord[] {
  const finished = list.filter(flow => !workflowLive(flow));
  const dropped = new Set(finished.slice(0, Math.max(0, finished.length - FINISHED_WORKFLOWS_KEPT)));
  return list.filter(flow => !dropped.has(flow));
}

/**
 * The workflows drawn for a session: every one still running, and its newest when that one has finished, as one
 * session's single workflow was until another replaced it. A skipped or cancelled workflow is never drawn.
 */
export function visibleWorkflows(list: readonly PRWorkflowRecord[]): PRWorkflowRecord[] {
  const last = list.at(-1);
  return list.filter(flow => !flow.skipped && !flow.cancelled && (workflowActive(flow) || flow === last));
}

/** The one workflow of a session that callers from before several read: its newest running one, else its newest. */
export function primaryWorkflow(list: readonly PRWorkflowRecord[] | undefined): PRWorkflowRecord | undefined {
  if (!list?.length) return undefined;
  return list.findLast(flow => workflowLive(flow)) ?? list.at(-1);
}

/** The workflow `workflowId` names, or, given only a request number, the newest one for that request. */
export function findWorkflow(list: readonly PRWorkflowRecord[] | undefined, workflowId: unknown, number?: unknown): PRWorkflowRecord | undefined {
  if (!list) return undefined;
  if (typeof workflowId === 'string') return list.find(flow => flow.id === workflowId);
  if (typeof number === 'number') return list.findLast(flow => flow.number === number);
  return primaryWorkflow(list);
}

/**
 * When the user ended the newest workflow of `branch` (Cancel workflow on a running one, or before its Start), when that
 * is how it ended; else null. While it stands, offer_pr_workflow does not raise the card again for the same branch until
 * the user has written in the session since (design/card-cancel/, 2026-12-18: a cancelled card must not come back).
 */
export function endedByUserAt(list: readonly PRWorkflowRecord[] | undefined, branch: string): number | null {
  const last = list?.findLast((flow) => flow.branch === branch);
  return last && (last.cancelled || last.skipped) && last.endedByUserAt !== undefined ? last.endedByUserAt : null;
}

/** Why no other workflow of the branch may start while `flow` is there: it runs, or it stopped at a step and is the user's to retry or cancel. */
export function workflowInTheWay(flow: PRWorkflowRecord): string {
  if (flow.status !== 'working') return `The pull request workflow of this branch is not running: it stopped and waits for the user. ${flow.line.trim()} They can go on with it or cancel it on its card; once it is cancelled and they ask for one, a new workflow can be offered.`;
  if (flow.repair && !isQuiet(flow.repair)) return `The pull request workflow of this branch is already running: a step failed and Kestrel tries it again by itself. ${flow.line.trim()} Do not offer another; end your turn.`;
  return 'A pull request workflow is already running.';
}

/** Whether the user wrote in the conversation after `at` (a message of theirs sent since). */
export const writtenSince = (messages: readonly { author: string; sentAt?: number | undefined }[], at: number): boolean =>
  messages.some((m) => m.author === 'you' && (m.sentAt ?? 0) > at);
