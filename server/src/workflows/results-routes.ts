// Results over HTTP (shared/factory-results.ts; Factories design, section 15, "Results"), behind the Factories switch:
//
//   GET /api/workflows/:id/results?days=28&until=<ms>   a workflow's Results for the period of `days` ending at `until`
//   GET /api/agents/:id/results?days=28&until=<ms>      an agent's
//
// Computed per request from the runs and the agents' parts this computer holds (its own and the account's other
// computers', each read once per change and shared), never pushed in the workspace state and never to a phone. A run
// or part of a project kept off Kestrel Connect never reaches another computer, so it is counted only where it ran.
// `until` is the start of the day after the period, in the reader's time zone; one far from now is replaced by now.
import { FACTORIES_OFF } from '@kestrel/agent-host/shared/factories-switch';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { agentResults, DEFAULT_PERIOD, isResultPeriod, untilOf, workflowResults, type AgentResults, type WorkflowResults } from '../shared/factory-results.ts';
import type { AgentPart } from '../shared/agent-parts.ts';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { Workflow } from '@kestrel/agent-contract/shared/workflow';
import { Refused } from '@kestrel/agent-contract/refused';

/** The built-in pull request workflow's runs are kept by its card, not stage by stage, so it has no Results. */
export const BUILT_IN_RESULTS_REFUSAL = 'The pull request workflow has no Results: its runs are kept by its card, not stage by stage.';

export interface ResultsDeps {
  factoriesOn: () => boolean;
  workflow: (id: string) => Promise<{ id: string; def: Workflow }>;
  runs: () => Promise<readonly Run[]>;
  agents: () => Promise<{ agents: readonly { id: string; def: { name: string; role: string; factory: string | null; scope: string } }[]; roles: readonly { id: string; name: string }[] }>;
  parts: () => Promise<readonly AgentPart[]>;
  factories: () => Promise<readonly { id: string; projects: readonly string[] }[]>;
  now?: () => number;
}

type Answer = { status: number; body: unknown } | null;

const daysOf = (query: URLSearchParams): number => {
  const days = Number(query.get('days') ?? DEFAULT_PERIOD);
  if (!isResultPeriod(days)) throw new Refused('Choose the last 28 days or the last 7.');
  return days;
};

export async function resultsRoute(parts: readonly string[], method: string, query: URLSearchParams, deps: ResultsDeps): Promise<Answer> {
  if (method !== 'GET' || parts.length !== 4 || parts[3] !== 'results' || (parts[1] !== 'workflows' && parts[1] !== 'agents')) return null;
  if (!deps.factoriesOn()) return { status: 409, body: { error: FACTORIES_OFF } };
  const id = parts[2]!;
  const days = daysOf(query);
  const until = untilOf(query.get('until'), (deps.now ?? Date.now)());
  if (parts[1] === 'workflows') return { status: 200, body: await workflowResultsOf(id, days, until, deps) };
  return { status: 200, body: await agentResultsOf(id, days, until, deps) };
}

async function workflowResultsOf(id: string, days: number, until: number, deps: ResultsDeps): Promise<WorkflowResults> {
  if (isBuiltInWorkflow(id)) throw new Refused(BUILT_IN_RESULTS_REFUSAL);
  const workflow = await deps.workflow(id);
  const stages = Object.entries(workflow.def.stages).map(([sid, s]) => ({ id: sid, name: s.name }));
  return workflowResults({ workflowId: workflow.id, stages, runs: await deps.runs(), days, until });
}

async function agentResultsOf(id: string, days: number, until: number, deps: ResultsDeps): Promise<AgentResults> {
  const [view, parts, factories] = await Promise.all([deps.agents(), deps.parts(), deps.factories()]);
  const agent = view.agents.find((a) => a.id === id);
  if (!agent) throw new Refused('There is no such agent.');
  const roleName = view.roles.find((r) => r.id === agent.def.role)?.name ?? agent.def.role;
  return agentResults({ agent, agents: view.agents, factories, parts, roleName, days, until });
}
