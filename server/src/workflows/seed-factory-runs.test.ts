// The factory runs scene (`pnpm demo --factory-runs`, seed-factory-runs.ts): each case the run page's stage split draws.
import { expect, it } from 'vitest';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { memoryPersistence } from '../persistence/memory.ts';
import { seedFactoryRuns, type FactoryRunsSeedTarget } from './seed-factory-runs.ts';
import { Workspace } from '../workspace.ts';

function target(): FactoryRunsSeedTarget {
  let def: Workflow | null = null;
  return {
    agentBook: { setFactories: async () => undefined, switch: { whenRead: async () => undefined } },
    factories: { create: async () => ({ id: 'factory' }) },
    workflows: {
      save: async (_id, raw) => {
        const parsed = parseWorkflow(raw, { roles: BUILT_IN_ROLES, agents: [] });
        if (!parsed.ok) throw new Error(JSON.stringify(parsed));
        def = parsed.workflow;
        return { id: 'workflow', version: 1 };
      },
      workflow: async () => ({ def: def!, version: 1 }),
    },
  };
}

it('seeds a stopped run, a gate here, a stage waiting on its permission request and a run elsewhere, each past a command with long output', async () => {
  const ws = new Workspace(memoryPersistence());
  const runs: Run[] = [];
  await seedFactoryRuns(target(), { put: async (run) => void runs.push(run) }, 'here', ws, Date.UTC(2026, 11, 20, 12));
  const by = (id: string) => runs.find((r) => r.id === id)!;
  expect(by('sample-run-failed')).toMatchObject({ state: 'stopped', at: 'confirm' });
  expect(by('sample-run-gate')).toMatchObject({ state: 'waiting', at: 'approve', machine: 'here' });
  expect(by('sample-run-running')).toMatchObject({ state: 'running', machine: 'sample-worker-node' });
  const asking = by('sample-run-asking');
  expect(asking).toMatchObject({ state: 'waiting', at: 'confirm', ask: { kind: 'question', session: 'sample-stage-review' } });
  // The stage session holds the open permission request the split answers.
  const detail = await ws.detail('sample-stage-review');
  expect(detail?.messages.at(-1)?.input).toMatchObject({ kind: 'approval', options: [{ label: 'Allow once' }, { label: 'Deny' }] });
  // The command stage recorded its exit and output, long enough to scroll.
  for (const run of runs) {
    const verify = run.history.find((h) => h.stage === 'verify')!;
    expect(verify).toMatchObject({ outcome: 'passed', report: 'Runner online and accepting jobs' });
    expect(verify.summary.split('\n').length).toBeGreaterThan(40);
    // A command ran no model; agent stages carry what they ran on and spent (Codex reviews: no cost).
    expect(verify.ran).toBeUndefined();
    expect(run.history.find((h) => h.stage === 'investigate')).toMatchObject({ ran: { agent: 'claude', effort: 'high' }, usage: { costUsd: expect.any(Number) } });
    for (const review of run.history.filter((h) => h.stage === 'review')) {
      expect(review.ran).toMatchObject({ agent: 'codex' });
      expect(review.usage?.costUsd).toBeUndefined();
    }
  }
  // A retried review counts only its own turns; the stage under way elsewhere shows what it began on.
  const reviews = by('sample-run-failed').history.filter((h) => h.stage === 'review');
  expect(reviews[1]!.usage!.input).toBe(reviews[0]!.usage!.input);
  expect(by('sample-run-running').stages.prepare!.ran).toMatchObject({ agent: 'claude' });
});
