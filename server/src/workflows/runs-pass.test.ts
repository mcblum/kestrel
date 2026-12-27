// One run that moves is one run read again. Every computer of the account holds every run, and is told each time any
// computer's changes; reading all of them at each step of that pass held the thread of every computer for seconds.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { newRun, parseWorkflow, type Run } from '@kestrel/agent-contract/workflows';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { arrivingRuns, keptRuns, runsAsFields, runsOfFields, travellingRuns } from '../shared/account-runs.ts';
import { Runs } from './runs.ts';

const parsed = parseWorkflow({ name: 'Fix', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
if (!parsed.ok) throw new Error(parsed.problem);
const def = parsed.workflow;
const runOf = (id: string, machine = 'm2'): Run => newRun({ id, workflow: { id: 'f1', version: 1, name: 'Fix' }, def, machine, lead: 'lead', project: 'p1', input: { kind: 'session', text: `Broken ${id}.`, session: 'lead' } }, 1);
const byId = (runs: readonly Run[]) => new Map(runs.map((r) => [r.id, r]));

describe('a pass over the account’s runs', () => {
  it('hands on the runs that did not change as they are, and reads the one that did', async () => {
    const db = sqlitePersistence();
    const runs = new Runs(db);
    for (let i = 0; i < 30; i++) await runs.put(runOf(`w${i}`, i % 2 ? 'm2' : 'm1'));
    const before = byId(await runs.list());
    const stored = await runs.book();
    const moved = { ...runOf('w1'), updatedAt: 5, reason: 'Moved.' };
    // As it comes from another computer: text through JSON, never the same string again.
    const arrived = arrivingRuns(JSON.parse(JSON.stringify(runsAsFields([moved, ...[3, 5, 7].map((i) => runOf(`w${i}`))]))));
    const kept = keptRuns({ ...stored, ...arrived });
    const sent = runsOfFields(travellingRuns(kept, { me: 'm1', keptOff: [] }));
    await runs.saveBook(kept, stored);
    const after = byId(await runs.list());
    expect(after.size).toBe(30);
    expect([...after].filter(([id, run]) => run !== before.get(id)).map(([id]) => id)).toEqual(['w1']);
    expect(after.get('w1')).toMatchObject({ updatedAt: 5, reason: 'Moved.' });
    expect(sent).toHaveLength(15);
    for (const run of sent) expect(run).toBe(before.get(run.id));
  });

  it('gives a run to be changed as one of its own, so what is shared never changes under anyone', async () => {
    for (const db of [sqlitePersistence(), memoryPersistence()]) {
      const runs = new Runs(db);
      await runs.put(runOf('w1'));
      const shared = (await runs.list())[0]!;
      await runs.change('w1', (stored) => {
        stored!.visits = 9;
        stored!.history.push({ stage: 'build', at: 2, outcome: 'done', to: null, summary: '' });
        return { write: { ...stored!, updatedAt: 3 }, answer: null };
      });
      expect([shared.visits, shared.history.length]).toEqual([0, 0]);
      expect((await runs.list())[0]!.visits).toBe(9);
    }
  });
});
