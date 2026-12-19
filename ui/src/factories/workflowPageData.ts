// A workflow's own page as it reads and changes things (docs/designs/factories.md sections 9 and 15). The workflow and its
// runs are the store's `workflows` slice, read through selectors; the picture comes from the one pure layout
// (shared/workflow-flow.ts), the work at each stage and the counts from shared/run-live.ts, each worked out once per
// change of what it reads, never per render. A workflow whole (its kept versions) and a diff between two are routes,
// held once through useResource. Every control is a route of the runner; a refusal shows in the app's toast stack.
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AccountWorkflow } from '@kestrel/server/account-workflows';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import { actionLabel } from '@kestrel/server/request-actions';
import { stageKind, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/shared/workflow';
import { workflowPicture, type WorkflowPicture } from '@kestrel/server/workflow-flow';
import { factoryWork, type FactoryWork } from '@kestrel/server/run-live';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { RoleDef } from '@kestrel/agent-contract/shared/roles';
import type { AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { act, call, useApp } from '../store.ts';
import { tabActions } from '../tabsStore.ts';
import { useRuns } from './workflowsData.ts';

export const useWorkflow = (id: string): WorkflowSummary | undefined => useApp((s) => s.workflows?.workflows.find((f) => f.id === id));
export const useRun = (id: string): Run | undefined => useApp((s) => s.workflows?.runs.find((w) => w.id === id));
/** Whether the first push has come: until then a workflow not found is still loading. */
export const useWorkflowsLoaded = (): boolean => useApp((s) => s.workflows !== null);

/** Pictures by definition: the same definition object (kept across pushes) gives the same picture without laying it out again. */
const pictures = new WeakMap<Workflow, WorkflowPicture>();
export function pictureOf(def: Workflow): WorkflowPicture {
  let p = pictures.get(def);
  if (!p) pictures.set(def, (p = workflowPicture(def)));
  return p;
}

/** The work in one workflow, worked out again only when the runs change. */
export function useFactoryWork(workflowId: string): FactoryWork {
  const runs = useRuns();
  return useMemo(() => factoryWork(runs, workflowId), [runs, workflowId]);
}

/** This computer's id on the account; a run another computer runs is read here and controlled there. */
export const useMachineHere = (): string => useApp((s) => s.jobComputerHere);
/** A computer's name, by its id on the account. */
export const useMachineName = (id: string): string => useApp((s) => s.jobComputers.find((c) => c.id === id)?.name ?? id);
export { isHere } from './floorModel.ts';

// ---- what a stage does, in words ----------------------------------------------------------------------------------------

/** What a stage's row says it is done by: "Build agent", an agent's name, "Shell command", "Pull request step: Open PR", "Starts Triage", "Asks Infrastructure", "Human gate". */
export function doesLabel(stage: Pick<WorkflowStage, 'does'>, roles: readonly RoleDef[], agents: readonly AccountAgent[], workflows: readonly Pick<WorkflowSummary, 'id' | 'def'>[] = [], factories: readonly { id: string; name: string }[] = []): string {
  const does = stage.does;
  if ('workflow' in does) return `${does.waits ? 'Runs' : 'Hands over to'} ${workflows.find((w) => w.id === does.workflow)?.def.name ?? 'a workflow no longer here'}`;
  if ('factory' in does) return `${does.waits ? 'Asks and waits on' : 'Asks'} ${factories.find((f) => f.id === does.factory)?.name ?? 'a factory no longer here'}`;
  if ('role' in does) return `${roles.find((r) => r.id === does.role)?.name ?? does.role} agent`;
  if ('agent' in does) return agents.find((a) => a.id === does.agent)?.def.name ?? does.agent;
  if ('command' in does) return 'Shell command';
  if ('action' in does) return `Pull request step: ${actionLabel(does.action)}`;
  return 'Human gate';
}

/** The kind of icon a stage is drawn with: a review agent's differs from the others'. */
export type StageIcon = 'agent' | 'review' | 'command' | 'action' | 'workflow' | 'request' | 'gate';
export function stageIcon(stage: Pick<WorkflowStage, 'does'>, roles: readonly RoleDef[]): StageIcon {
  const kind = stageKind(stage.does);
  if (kind === 'role' && 'role' in stage.does) {
    const id = stage.does.role;
    return (roles.find((r) => r.id === id)?.kind ?? id) === 'review' ? 'review' : 'agent';
  }
  return kind === 'role' || kind === 'agent' ? 'agent' : kind;
}

/** "Ticket or session": what starts a workflow, as the page's header says it: a session, and its factory's inputs pinned to it. */
const INPUT_WORDS: Record<string, string> = { session: 'Session', schedule: 'Schedule', ticket: 'Ticket', 'pull-request': 'Pull request', hook: 'Address' };
export const inputsText = (kinds: readonly string[]): string => ['session', ...new Set(kinds)].map((k, n) => (n === 0 ? (INPUT_WORDS[k] ?? k) : (INPUT_WORDS[k] ?? k).toLowerCase())).join(' or ');
/** The kinds of the factory's inputs pinned to a workflow, from the factories' view. */
export const usePinnedKinds = (workflow: { id: string; factory: string }): string[] =>
  useApp(useShallow((s) => (s.factories?.factories.find((f) => f.id === workflow.factory)?.inputs ?? []).filter((i) => i.pin?.workflow === workflow.id).map((i) => i.kind)));

// ---- the workflow whole, and what changed between two versions ---------------------------------------------------------

const asWorkflow = (raw: unknown): Sourced<AccountWorkflow> => ready(raw as AccountWorkflow);
const asDiff = (raw: unknown): Sourced<string> => ready(typeof (raw as { diff?: unknown })?.diff === 'string' ? (raw as { diff: string }).diff : '');
const workflowPath = (id: string) => `/api/workflows/${encodeURIComponent(id)}`;

/** A workflow with its kept versions, asked again when its version changes. */
export function useWholeWorkflow(id: string, version: number): AccountWorkflow | null {
  const held = useResource(workflowPath(id), asWorkflow, String(version), undefined, true).value;
  return held.state === 'ready' ? held.value : null;
}

/** The unified diff from one kept version to another; null while it is asked for. */
export function useVersionDiff(id: string, from: number | null, to: number): string | null {
  const held = useResource(from === null ? null : `${workflowPath(id)}/diff/${from}/${to}`, asDiff).value;
  return held.state === 'ready' ? held.value : null;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** Save the next version through the same route from either workflow editor. */
export const writeWorkflowVersion = (id: string, text: string) =>
  call<{ id: string; version: number }>(workflowPath(id), json('PUT', { def: text }));

// ---- a run's controls ---------------------------------------------------------------------------------------------

export type RunControl = 'retry' | 'skip' | 'pause' | 'resume' | 'stop';
const runPath = (id: string, what: string) => `/api/runs/${encodeURIComponent(id)}/${what}`;

export const controlRun = (id: string, control: RunControl, body: Record<string, unknown> = {}): Promise<Run | undefined> => act(() => call<Run>(runPath(id, control), json('POST', body)));
/** A gate answered from the page: the same answer its card gives (the gate's choices from `gateChoices`), and the card says so. */
export const answerGate = (id: string, stage: string, to: string | null, answers?: Record<string, unknown>, card?: { revision: string; note?: string }): Promise<Run | undefined> => act(() => call<Run>(runPath(id, 'answer'), json('POST', { stage, ...(to ? { to } : {}), ...(answers ? { answers } : {}), ...(card ? { revision: card.revision, ...(card.note ? { note: card.note } : {}) } : {}) })));
/** The options a run waits for before its first stage, answered from its page. */
export const answerOptions = (id: string, answers: Record<string, unknown>): Promise<Run | undefined> => act(() => call<Run>(runPath(id, 'options'), json('POST', { answers })));

// ---- Change this workflow -------------------------------------------------------------------------------------------------

/** The first message of the session Change this workflow opens: what to change, ending in `workflow_propose`. */
export const changeWorkflowText = (f: Pick<WorkflowSummary, 'id' | 'version'> & { def: Pick<Workflow, 'name'> }): string =>
  `Help me change the workflow "${f.def.name}" (id ${f.id}, version ${f.version}). Read it with workflow_read first, then ask me what should change. When we agree, propose the new version with workflow_propose.`;
export const openChangeWorkflow = (f: WorkflowSummary): void => tabActions.openTeach(changeWorkflowText(f), null, null);
