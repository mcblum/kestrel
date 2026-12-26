import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobOfWorkflow, jobUnderWay, jobRunOfRun, occurrenceOfRun, runOfOccurrence, workflowOfJob } from '../src/runLinks.ts';

// One reused session ran three occurrences; the middle one started two workflow runs.
const job = {
  id: 'checks',
  runs: [
    { occurrence: '1', claim: { by: 'mini', session: 's', at: 100 }, end: { outcome: 'failed', summary: 'first', at: 190 } },
    { occurrence: '2', claim: { by: 'mini', session: 's', at: 200 }, end: { outcome: 'failed', summary: 'second', at: 290 } },
    { occurrence: '3', claim: { by: 'mini', session: 's', at: 300 } },
    { occurrence: '4', end: { outcome: 'skipped', summary: 'Nothing due', at: 400 } },
  ],
  runRows: ['1', '2', '3'].map((occurrence) => ({ occurrence, at: Number(occurrence) * 100, outcome: 'failed', computer: 'mini', sessionId: 's', test: false })),
};
const run = (id: string, startedAt: number, lead = 's') => ({ id, lead, startedAt, workflow: { id: 'wf', version: 1, name: 'Checks' }, input: { session: null } });

test('a run belongs to the occurrence of its reused session that was claimed last before it started', () => {
  assert.equal(occurrenceOfRun(job as never, run('a', 150))?.occurrence, '1');
  assert.equal(occurrenceOfRun(job as never, run('b', 210))?.occurrence, '2');
  assert.equal(occurrenceOfRun(job as never, run('c', 350))?.occurrence, '3');
  // Started by another session, or after its occurrence ended and before the next was claimed: none.
  assert.equal(occurrenceOfRun(job as never, run('d', 210, 'other')), null);
  assert.equal(occurrenceOfRun(job as never, run('e', 195)), null);
});

test('an occurrence opens the first run it started, never the newest run of the session', () => {
  const runs = [run('c', 350), run('b2', 250), run('b', 210), run('a', 150)];
  assert.equal(runOfOccurrence(job as never, '2', runs)?.id, 'b');
  assert.equal(runOfOccurrence(job as never, '4', runs), null);
  assert.equal(jobRunOfRun([job] as never, run('b2', 250))?.row.occurrence, '2');
  assert.equal(workflowOfJob(job as never, runs)?.id, 'wf');
  assert.equal(jobOfWorkflow([job] as never, runs)?.id, 'checks');
  assert.equal(jobOfWorkflow([job] as never, [run('x', 50)]), null);
});

test('a job is under way through its own run, a test, or the workflow run it started, and not once that is done', () => {
  const def = { name: 'Checks' };
  const settled = { ...job, def };
  const working = (id: string, startedAt: number, extra = {}) => ({ ...run(id, startedAt), state: 'running', wait: null, ...extra });
  assert.equal(jobUnderWay(settled as never, []), null);
  const test = { occurrence: 't-1', at: 500, outcome: 'running', computer: 'mini', sessionId: 's', test: true };
  assert.equal(jobUnderWay({ ...settled, runRows: [test, ...job.runRows] } as never, [])?.occurrence, 't-1');
  // The occurrence's session ended, its workflow run goes on.
  assert.equal(jobUnderWay(settled as never, [working('b', 210)] as never)?.occurrence, '2');
  assert.equal(jobUnderWay(settled as never, [working('b', 210, { state: 'ended' })] as never), null);
  // A factory's schedule settles at once and its workflow run names it by the arrival's key.
  const factory = { ...settled, def: { ...def, factoryInput: { factory: 'nm', input: 'daily' } } };
  const arrived = working('f', 310, { lead: null, input: { session: null, key: 'schedule|daily|3' } });
  assert.equal(jobUnderWay(factory as never, [arrived] as never)?.occurrence, '3');
  assert.equal(jobUnderWay(settled as never, [arrived] as never), null);
});
