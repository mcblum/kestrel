import { describe, expect, it } from 'vitest';
import type { PlanWork } from '@kestrel/agent-contract/core';
import { mainStarted, startedByItem, startedByWork, type StartedFrom, type StartedRun } from './followup-run-started.ts';

const run = (id: string, more: Partial<Omit<StartedRun, 'input'>> = {}, input: Partial<StartedRun['input']> = {}): StartedRun => ({
  id, workflow: { id: 'restore', version: 1, name: 'Restore access' }, lead: null, state: 'running', startedAt: 1, quiet: false, ...more, input: { session: null, ...input },
});
const work = (more: Partial<PlanWork> = {}): PlanWork => ({ id: 's1', kind: 'session', items: ['a'], at: 1, state: 'started', ...more });
const none: StartedFrom = { runs: [], workstreams: [] };
const request = work({ id: 'r', kind: 'request', arrival: 'x1' });

describe('what a step of a run started', () => {
  it('is the workflow run a request became, and the request until there is one', () => {
    expect(startedByWork(request, 'f1', none)).toEqual([{ kind: 'request', factory: 'f1', arrival: 'x1' }]);
    const runs = [run('w1', {}, { arrival: 'x1' }), run('other', {}, { arrival: 'x2' })];
    expect(startedByWork(request, 'f1', { ...none, runs })).toEqual([{ kind: 'workflow', run: 'w1', workflow: 'restore', name: 'Restore access', isOver: false }]);
    expect(startedByWork(work({ kind: 'request' }), 'f1', { ...none, runs: [run('w1')] })).toEqual([{ kind: 'request', factory: 'f1', arrival: null }]);
  });

  it('is the run that took the place of one the user moved', () => {
    const runs = [run('w1', { state: 'stopped' }, { arrival: 'x1' }), run('w2', { startedAt: 2 }, { arrival: 'x1', movedFrom: 'w1' })];
    expect(startedByWork(request, 'f1', { ...none, runs })).toMatchObject([{ run: 'w2' }]);
  });

  it('is a session, the workstream it leads and the workflows it started, without its pull request’s own', () => {
    const from: StartedFrom = {
      workstreams: [{ id: 'k1', name: 'Launch', sessionIds: ['lead', 's1'] }, { id: 'k2', name: 'Storage', sessionIds: ['s1', 's2'] }],
      runs: [run('w1', { lead: 's1' }), run('w2', { startedAt: 2, lead: 'stage' }, { session: 's1' }), run('pr', { lead: 's1', quiet: true })],
    };
    expect(startedByWork(work(), undefined, from).map((s) => (s.kind === 'workflow' ? s.run : s.kind === 'request' ? s.factory : s.id))).toEqual(['s1', 'k2', 'w2', 'w1']);
  });

  it('leads to a workflow that goes on, and to the session once it is over', () => {
    const at = (state: StartedRun['state']) => mainStarted(startedByWork(work(), undefined, { ...none, runs: [run('w1', { state, lead: 's1' })] }));
    expect([at('running')?.kind, at('waiting')?.kind, at('ended')?.kind, at('stopped')?.kind]).toEqual(['workflow', 'workflow', 'session', 'session']);
    expect(mainStarted([])).toBeNull();
  });

  it('is nothing for a refused start, and an item’s own session where it has one', () => {
    expect(startedByWork(work({ state: 'refused' }), undefined, none)).toEqual([]);
    const box = { work: [work()] };
    expect(startedByItem(box, { key: 'a', own: { session: 's9', stand: 'working' } }, null, none)).toEqual([{ kind: 'session', id: 's9' }]);
    expect(startedByItem(box, { key: 'a', own: { session: null, stand: 'working' } }, null, none)).toEqual([]);
    expect(startedByItem(box, { key: 'b' }, null, none)).toEqual([]);
    expect(startedByItem(box, { key: 'b' }, 's3', none)).toEqual([{ kind: 'session', id: 's3' }]);
  });
});
