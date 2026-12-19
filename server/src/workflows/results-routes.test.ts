import { describe, expect, it } from 'vitest';
import { FACTORIES_OFF } from '@kestrel/agent-host/shared/factories-switch';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { Workflow } from '@kestrel/agent-contract/shared/workflow';
import { DAY_MS } from '../shared/factory-results.ts';
import { BUILT_IN_RESULTS_REFUSAL, resultsRoute, type ResultsDeps } from './results-routes.ts';

const NOW = Date.UTC(2026, 11, 17, 12);
const ended = (id: string): Run => ({ id, workflow: { id: 'w1', version: 1, name: 'Ship' }, def: { stages: {} }, state: 'ended', at: null, history: [], stages: { build: { session: null, runs: 1, tries: 1, report: null } }, startedAt: NOW - DAY_MS, updatedAt: NOW - DAY_MS + 60_000, endedAt: NOW - DAY_MS + 60_000, endedAs: 'done', activeMs: 60_000, tallied: true }) as unknown as Run;

function deps(on: boolean): ResultsDeps {
  return {
    factoriesOn: () => on,
    workflow: async (id) => ({ id, def: { stages: { build: { name: 'Build' } } } as unknown as Workflow }),
    runs: async () => [ended('r1'), ended('r2')],
    agents: async () => ({ agents: [{ id: 'a1', def: { name: 'Kestrel Design', role: 'design', factory: 'f1', scope: 'all' } }], roles: [{ id: 'design', name: 'Design' }] }),
    parts: async () => [],
    factories: async () => [{ id: 'f1', projects: [] }],
    now: () => NOW,
  };
}
const ask = (path: string, on = true, query = '') => resultsRoute(path.split('/').filter(Boolean), 'GET', new URLSearchParams(query), deps(on));

describe('the Results routes', () => {
  it('are refused while Factories is off', async () => {
    expect(await ask('/api/workflows/w1/results', false)).toEqual({ status: 409, body: { error: FACTORIES_OFF } });
    expect(await ask('/api/agents/a1/results', false)).toEqual({ status: 409, body: { error: FACTORIES_OFF } });
  });

  it("answer a workflow's and an agent's Results while it is on", async () => {
    const w = await ask('/api/workflows/w1/results', true, `days=7&until=${NOW}`);
    expect(w?.status).toBe(200);
    expect(w?.body).toMatchObject({ days: 7, few: true, now: { runs: 2, done: 2 }, stages: [{ id: 'build', runs: 2 }] });
    const a = await ask('/api/agents/a1/results');
    expect(a?.body).toMatchObject({ days: 28, roleName: 'Design', now: { completed: 0 }, peers: [{ id: 'a1' }] });
  });

  it('refuse the built-in workflow, an unknown agent and a period not offered, and leave other paths alone', async () => {
    await expect(ask('/api/workflows/pull-request/results')).rejects.toThrow(BUILT_IN_RESULTS_REFUSAL);
    await expect(ask('/api/agents/nobody/results')).rejects.toThrow('There is no such agent.');
    await expect(ask('/api/workflows/w1/results', true, 'days=3')).rejects.toThrow('Choose the last 28 days or the last 7.');
    expect(await ask('/api/workflows/w1')).toBeNull();
  });
});
