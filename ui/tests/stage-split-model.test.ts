import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { asRun, HISTORY_MAX, newRun, runJson, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { isCurrentVisit, isFailedEndVisit, visitActions } from '../src/factories/stageSplitModel.ts';
import { listingControl } from '../src/factories/floorModel.ts';
import { traceOf } from '../src/factories/runTrace.ts';

const parsed = parseWorkflow({
  name: 'Ship',
  stages: {
    review: { name: 'Review', does: { role: 'review' }, prompt: 'Review.', to: [{ stage: 'approve' }] },
    approve: { name: 'Approve', does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'end', when: 'Approve' }] },
  },
}, { roles: BUILT_IN_ROLES, agents: [] });
if (!parsed.ok) throw new Error('the sample workflow does not parse');
const def = parsed.workflow;

const step = (run: Run, event: RunEvent, at: number): Run => workflowStep(run, event, at).run;

function started(): Run {
  const run = newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: def.name }, def, machine: 'm1', lead: null, project: null, input: { kind: 'you', text: 'Ship the change.' } } as Parameters<typeof newRun>[0], 1_000);
  return step(run, { type: 'started' } as RunEvent, 2_000);
}

const reviewed = (run: Run, at: number): Run => step(run, { type: 'report', stage: 'review', report: { outcome: 'done', to: 'approve', headline: 'Looks right', summary: 'Looks right.', evidence: [] } } as RunEvent, at);

test('a gate the run waits at is answered, not retried; stopped at it, Retry raises it again', () => {
  const waiting = reviewed(started(), 3_000);
  assert.equal(waiting.at, 'approve');
  assert.equal(waiting.state, 'waiting');
  assert.deepEqual(visitActions(waiting, true, true), { retry: false, skip: true, primaryRetry: false });

  const stopped = step(waiting, { type: 'stop', reason: 'Stopped by you.' } as RunEvent, 4_000);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.at, 'approve');
  assert.deepEqual(visitActions(stopped, true, true), { retry: true, skip: true, primaryRetry: true });
  // The engine takes that Retry: the gate waits on its answer again.
  const raised = step(stopped, { type: 'retry' } as RunEvent, 5_000);
  assert.equal(raised.at, 'approve');
  assert.equal(raised.state, 'waiting');

  // Nothing on a visit that is not the current one, or on a run held on another computer.
  assert.deepEqual(visitActions(stopped, false, true), { retry: false, skip: false, primaryRetry: false });
  assert.deepEqual(visitActions(stopped, true, false), { retry: false, skip: false, primaryRetry: false });
});

test('a run ended as failed by a stage\'s failure way offers Retry on that visit and its row, and reopens there', () => {
  const p = parseWorkflow({ name: 'Probe', start: 'check', stages: { check: { name: 'Check', does: { command: 'probe' }, retries: 0, to: [{ stage: 'end', when: 'It works', on: 'pass' }, { stage: 'end', when: 'It fails', on: 'fail', as: 'failed' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!p.ok) throw new Error(p.problem);
  const run0 = newRun({ id: 'r2', workflow: { id: 'w2', version: 1, name: 'Probe' }, def: p.workflow, machine: 'm1', lead: null, project: null, input: { kind: 'you', text: 'Probe.' } } as Parameters<typeof newRun>[0], 1_000);
  const ended = step(step(run0, { type: 'started' } as RunEvent, 2_000), { type: 'exit', stage: 'check', code: 1, output: 'no' } as RunEvent, 3_000);
  assert.equal(ended.endedAs, 'failed');
  const events = traceOf(ended);
  const last = events.length - 1;
  assert.equal(isCurrentVisit(ended, events, last), false);
  assert.equal(isFailedEndVisit(ended, events, last), true);
  assert.deepEqual(visitActions(ended, true, true), { retry: true, skip: false, primaryRetry: true });
  assert.deepEqual(visitActions(ended, true, false), { retry: false, skip: false, primaryRetry: false });
  assert.equal(listingControl(ended), 'retry');
  // Scheduled: only while its worktree is kept, by the workflow's own days, else the account's.
  const scheduled = { ...ended, input: { ...ended.input, kind: 'schedule' as const }, endedAt: 1_000 };
  const day = 24 * 60 * 60 * 1000;
  assert.equal(listingControl(scheduled, 7, 2_000), 'retry');
  assert.equal(listingControl(scheduled, 0, 2_000), undefined);
  assert.equal(listingControl(scheduled, 7, 8 * day), undefined);
  assert.equal(listingControl({ ...scheduled, def: { ...scheduled.def, keepFailedRunDays: 0 } }, 7, 2_000), undefined);
  assert.equal(listingControl({ ...scheduled, def: { ...scheduled.def, keepFailedRunDays: 'always' } }, 0, 800 * day), 'retry');
  assert.equal(listingControl(scheduled, Infinity, 800 * day), 'retry');
  assert.equal(listingControl({ ...scheduled, def: { ...scheduled.def, keepFailedRunDays: 30 } }, 0, 8 * day), 'retry');
  const reopened = step(ended, { type: 'retry' } as RunEvent, 4_000);
  assert.equal(reopened.at, 'check');
  assert.equal(reopened.state, 'running');
  // A run that ended well offers nothing.
  const fine = step(reopened, { type: 'exit', stage: 'check', code: 0, output: '' } as RunEvent, 5_000);
  assert.equal(fine.state, 'ended');
  assert.equal(listingControl(fine), undefined);
  assert.equal(isFailedEndVisit(fine, traceOf(fine), traceOf(fine).length - 1), false);
});

test('a visit keeps its key while the run updates and once it reports, so an open stage stays open', () => {
  const live = started();
  const key = traceOf(live).at(-1)!.key;
  // An update of the visit under way (a later change time, its session recorded) leaves its key as it was.
  const updated = { ...step(live, { type: 'session', stage: 'review', session: 's1' } as RunEvent, 2_500), updatedAt: 2_600 };
  assert.notEqual(updated.updatedAt, live.updatedAt);
  assert.equal(traceOf(updated).at(-1)!.key, key);
  // Reported, the same visit keeps it; the gate after it has a key of its own.
  const done = traceOf(reviewed(updated, 3_000));
  assert.equal(done.find((e) => e.stage === 'review')!.key, key);
  assert.notEqual(done.at(-1)!.key, key);
  assert.equal(new Set(done.map((e) => e.key)).size, done.length);
});

const loop = (() => {
  const p = parseWorkflow({
    name: 'Loop',
    limits: { stages: 200 },
    stages: {
      review: { name: 'Review', does: { role: 'review' }, prompt: 'Review.', to: [{ stage: 'build' }] },
      build: { name: 'Build', does: { role: 'build' }, prompt: 'Build.', to: [{ stage: 'review', when: 'Again' }, { stage: 'end', when: 'Done' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!p.ok) throw new Error('the loop workflow does not parse');
  return p.workflow;
})();

const report = (run: Run, stage: string, to: string | null, at: number, outcome: 'done' | 'failed' = 'done'): Run =>
  step(run, { type: 'report', stage, report: { outcome, to, headline: `${stage} at ${at}`, summary: `${stage} at ${at}.`, evidence: [] } } as RunEvent, at);

test('a visit keeps its key when it reports across the history limit, and every key stays unique', () => {
  let run = newRun({ id: 'r2', workflow: { id: 'w2', version: 1, name: loop.name }, def: loop, machine: 'm1', lead: null, project: null, input: { kind: 'you', text: 'Loop.' } } as Parameters<typeof newRun>[0], 1_000);
  run = step(run, { type: 'started' } as RunEvent, 2_000);
  let at = 3_000;
  // Enough reports that the next one trims the history: the review under way is then its 51st visit.
  while (run.history.length < HISTORY_MAX) {
    assert.equal(run.state, 'running', run.reason ?? 'the run stopped');
    run = run.at === 'review' ? report(run, 'review', 'build', at++) : report(run, 'build', 'review', at++);
  }
  assert.equal(run.at, 'review');
  const open = traceOf(run).at(-1)!.key;
  const after = report(run, 'review', 'build', at++);
  assert.equal(after.history.length, HISTORY_MAX);
  const events = traceOf(after);
  assert.equal(events.find((e) => e.key === open)?.headline, `review at ${at - 1}`);
  assert.equal(new Set(events.map((e) => e.key)).size, events.length);
  // Stored and read back (another computer, a restart), the lines keep what they were stamped with.
  assert.deepEqual(traceOf(asRun(JSON.parse(JSON.stringify(runJson(after))))!).map((e) => e.key), events.map((e) => e.key));
});

test('a new try is its own card: the failed line keeps its key and the new try keeps its key through its report', () => {
  let run = newRun({ id: 'r3', workflow: { id: 'w3', version: 1, name: loop.name }, def: loop, machine: 'm1', lead: null, project: null, input: { kind: 'you', text: 'Loop.' } } as Parameters<typeof newRun>[0], 1_000);
  run = step(run, { type: 'started' } as RunEvent, 2_000);
  const failed = report(run, 'review', null, 3_000, 'failed');
  const failedKey = traceOf(failed).find((e) => e.step === 'failed')!.key;
  // The engine tries again by itself or stops for the user's Retry; either way a new try of the same visit starts.
  const retried = failed.state === 'stopped' ? step(failed, { type: 'retry' } as RunEvent, 4_000) : failed;
  assert.equal(retried.state, 'running');
  assert.equal(retried.at, 'review');
  const live = traceOf(retried);
  assert.equal(live.find((e) => e.step === 'failed')!.key, failedKey);
  const tryKey = live.at(-1)!.key;
  assert.notEqual(tryKey, failedKey);
  const done = traceOf(report(retried, 'review', 'build', 5_000));
  assert.equal(done.find((e) => e.step === 'done')!.key, tryKey);
  assert.equal(new Set(done.map((e) => e.key)).size, done.length);
});

test('a line of an older run, without a stamp, keeps its key as the oldest line is trimmed', () => {
  let run = newRun({ id: 'r4', workflow: { id: 'w4', version: 1, name: loop.name }, def: loop, machine: 'm1', lead: null, project: null, input: { kind: 'you', text: 'Loop.' } } as Parameters<typeof newRun>[0], 1_000);
  run = step(run, { type: 'started' } as RunEvent, 2_000);
  let at = 3_000;
  while (run.history.length < HISTORY_MAX) {
    assert.equal(run.state, 'running', run.reason ?? 'the run stopped');
    run = run.at === 'review' ? report(run, 'review', 'build', at++) : report(run, 'build', 'review', at++);
  }
  // Written before lines were stamped, and read back from storage.
  const raw = JSON.parse(JSON.stringify(runJson(run)));
  raw.history = raw.history.map(({ attempt: _, ...line }: Record<string, unknown>) => line);
  const older = asRun(raw)!;
  assert.ok(older.history.every((h) => h.attempt === undefined));
  const before = traceOf(older);
  const second = before.filter((e) => e.stage === 'review')[1]!;
  // One more report: a stamped line is added and the oldest unstamped one trimmed.
  const after = traceOf(report(older, run.at!, run.at === 'review' ? 'build' : 'review', at++));
  assert.equal(after.length, before.length);
  assert.equal(after.find((e) => e.key === second.key)?.headline, second.headline);
  for (const e of before.slice(1, -1)) assert.equal(after.find((x) => x.key === e.key)?.headline, e.headline, e.key);
  assert.equal(new Set(after.map((e) => e.key)).size, after.length);
});
