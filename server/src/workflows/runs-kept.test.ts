// The list of runs is read from the table once; every write after that changes it in place (workflows/runs.ts). It has
// to stay exactly what a fresh read of the table gives.
import { describe, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { newRun, parseWorkflow, type Run } from '@kestrel/agent-contract/workflows';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { runsAsFields } from '../shared/account-runs.ts';
import { Runs } from './runs.ts';

const parsed = parseWorkflow({ name: 'Flow', start: 'a', stages: { a: { does: { role: 'build' }, prompt: 'Do it.', to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
if (!parsed.ok) throw new Error(parsed.problem);
const def = parsed.workflow;
const runOf = (id: string, at: number, machine = 'mine'): Run => ({ ...newRun({ id, workflow: { id: 'f', version: 1, name: 'Flow' }, def, machine, lead: 'l', project: null, input: { kind: 'session', text: id, session: 'l' } }, at), updatedAt: at });

describe('the kept list of runs', () => {
  it('stays what the table holds through every kind of write, and reads the table once', async () => {
    const db = sqlitePersistence();
    const runs = new Runs(db);
    for (const [id, at] of [['a', 1], ['b', 3], ['c', 2]] as const) await runs.put(runOf(id, at));
    const reads = vi.spyOn(db, 'listRuns');
    const same = async () => {
      const kept = await runs.list();
      const reads_ = reads.mock.calls.length;
      expect(kept).toEqual(await new Runs(db).list());
      return { ids: kept.map((r) => r.id), reads: reads_ };
    };
    expect((await same()).ids).toEqual(['b', 'c', 'a']);
    const untouched = (await runs.list()).find((r) => r.id === 'c');
    await runs.change('a', (r) => ({ write: { ...r!, updatedAt: 9 }, answer: null }));
    expect((await same()).ids).toEqual(['a', 'b', 'c']);
    await runs.transact(async (tx) => { await tx.put(runOf('d', 3)); await tx.delete(['b']); });
    expect((await same()).ids).toEqual(['a', 'd', 'c']);
    const read = await runs.book();
    const theirs = runsAsFields([runOf('e', 5, 'other'), runOf('c', 2)]);
    await runs.saveBook(theirs, read);
    expect((await same()).ids).toEqual(['e', 'c']);
    expect((await runs.list()).find((r) => r.id === 'c')).toBe(untouched);
    reads.mockClear();
    await runs.put(runOf('f', 7));
    await runs.book();
    await runs.list();
    expect(reads).not.toHaveBeenCalled();
  });

  it('is not changed by a write that failed, and a failed read is tried again', async () => {
    const own = sqlitePersistence();
    const runs = new Runs(own);
    vi.spyOn(own, 'listRuns').mockRejectedValueOnce(new Error('busy'));
    await expect(runs.list()).rejects.toThrow('busy');
    await runs.put(runOf('a', 1));
    expect((await runs.list()).map((r) => r.id)).toEqual(['a']);
    await expect(runs.transact(async (tx) => { await tx.put(runOf('b', 2)); throw new Error('no'); })).rejects.toThrow('no');
    expect((await runs.list()).map((r) => r.id)).toEqual(['a']);
    // What a writer does to its own object afterwards is not in the list.
    const mine = runOf('g', 4);
    await runs.put(mine);
    (mine as { state: string }).state = 'stopped';
    expect((await runs.list())[0]!.state).not.toBe('stopped');
  });
});
