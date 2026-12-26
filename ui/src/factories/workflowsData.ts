// The workflows and the runs as the Factories pages read them (server workflows/). Both are held once, in the
// store's `workflows` slice, pushed whole by the server; the pages read them through these selectors.
import type { WorkflowSummary } from '@kestrel/factories';
import { firstLine, type Run } from '@kestrel/agent-contract/workflows';
import { NO_ACCOUNT_COMPUTERS, type AccountComputers } from '@kestrel/agent-contract/computers';
import { useApp } from '../store.ts';
import { tabActions } from '../tabsStore.ts';

const NO_WORKFLOWS: readonly WorkflowSummary[] = [];
const NO_RUNS: readonly Run[] = [];

export const useWorkflows = (): readonly WorkflowSummary[] => useApp((s) => s.workflows?.workflows ?? NO_WORKFLOWS);
export const useRuns = (): readonly Run[] => useApp((s) => s.workflows?.runs ?? NO_RUNS);
/** The account's computers, which a workflow names by id: every place that shows or reads one goes by these. */
export const useAccountComputers = (): AccountComputers => useApp((s) => s.workflows?.computers ?? NO_ACCOUNT_COMPUTERS);
/** The lead session's title, which names a run on its row; the workflow's name until the session is here. */

/** What a run's row says under its title: what it waits on, why it stopped, or what it is doing. */
export function runLine(w: Run): string {
  if (w.state === 'waiting' && w.wait) return w.wait.line;
  // A stage asks: its question's first line, which the row's title opens the stage's session to answer.
  if (w.state === 'waiting' && w.ask) return firstLine(w.ask.line);
  if (w.state === 'paused' && w.reason) return w.reason;
  if (w.state === 'waiting') return w.at ? w.def.stages[w.at]?.prompt || `Answer at ${w.def.stages[w.at]?.name ?? w.at}` : 'Waiting for you';
  if (w.state === 'stopped') return w.reason ?? 'Stopped';
  if (w.state === 'paused') return 'Paused';
  if (w.state === 'ended') return w.history.at(-1)?.summary || 'Finished';
  const stage = w.at ? w.def.stages[w.at] : undefined;
  return stage ? `${stage.name}` : 'Starting';
}

/**
 * New workflow: a New session of its own, its first message filled in and not sent, asking the agent to work the
 * workflow out with the user and end in `workflow_propose`, whose card saves it.
 */
export const NEW_WORKFLOW_TEXT = 'Help me make a workflow: the stages a piece of work goes through, who or what does each, and where I decide. Ask me what the work is, read the roles and agents with agent_list, and when we agree, propose it with workflow_propose.';
export const openNewWorkflow = (factory: { id: string; name: string }): void => tabActions.openTeach(`For the factory "${factory.name}" (id ${factory.id}): ${NEW_WORKFLOW_TEXT} Pass ${JSON.stringify(factory.id)} as the factory argument to workflow_propose.`, null, null);
