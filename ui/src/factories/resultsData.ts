// Results as the workflow and agent pages read them (server workflows/results-routes.ts, shared/factory-results.ts):
// asked for by route per period through `useResource`, so what is held shows at once when the tab is opened again and
// Loading shows only the first time. Asked again when the runs or the agents' parts change. The period chosen is the
// user's, remembered per account and per page.
import { useMemo } from 'react';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { DEFAULT_PERIOD, isResultPeriod, type AgentResults, type ResultPeriod, type WorkflowResults } from '@kestrel/server/factory-results';
import { useResource } from '../data/resources.ts';
import { useApp } from '../store.ts';
import { useRemembered } from './remembered.ts';
import { useRuns } from './workflowsData.ts';

/** The start of tomorrow here: the end of the period, which counts today and the days before it. */
export function startOfTomorrow(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
}

const validPeriod = (v: string): boolean => isResultPeriod(Number(v));

/** The period chosen on a page (`workflow.<id>` or `agent.<id>`), the last 28 days until one is chosen. */
export function useResultPeriod(page: string): [ResultPeriod, (next: ResultPeriod) => void] {
  const [value, choose] = useRemembered(`${page}.results.period`, String(DEFAULT_PERIOD), validPeriod);
  const period = Number(value);
  return [isResultPeriod(period) ? period : DEFAULT_PERIOD, (next) => choose(String(next))];
}

const asWorkflow = (raw: unknown): Sourced<WorkflowResults> => ready(raw as WorkflowResults);
const asAgent = (raw: unknown): Sourced<AgentResults> => ready(raw as AgentResults);
const query = (days: number, until: number) => `results?days=${days}&until=${until}`;

/** A workflow's Results for the period, asked again whenever one of its runs changes. */
export function useWorkflowResults(workflowId: string, days: ResultPeriod, until: number): Sourced<WorkflowResults> {
  const runs = useRuns();
  const key = useMemo(() => {
    const mine = runs.filter((r) => r.workflow.id === workflowId);
    return `${mine.length}:${mine.reduce((n, r) => Math.max(n, r.updatedAt), 0)}`;
  }, [runs, workflowId]);
  return useResource(`/api/workflows/${encodeURIComponent(workflowId)}/${query(days, until)}`, asWorkflow, key, undefined, true).value;
}

/** An agent's Results for the period, asked again whenever the agents' counted parts change. */
export function useAgentResults(agentId: string, days: ResultPeriod, until: number): Sourced<AgentResults> {
  const scorecards = useApp((s) => s.agents?.scorecards);
  const key = useMemo(() => Object.values(scorecards ?? {}).map((c) => c.versions.map((v) => `${v.parts}.${v.sentBack}.${v.findings}.${v.claimsTried}.${v.claimsFailed}`).join(',')).join('|'), [scorecards]);
  return useResource(`/api/agents/${encodeURIComponent(agentId)}/${query(days, until)}`, asAgent, key, undefined, true).value;
}
