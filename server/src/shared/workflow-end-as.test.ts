import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow, retargetWay, workflowText, type Workflow } from '@kestrel/agent-contract/workflows';
import { asRun, HISTORY_MAX, endedFailed, newRun, runGroup, runJson, runNotice, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { flowStatus } from '@kestrel/factories';
import { requestStand } from '@kestrel/agent-contract/factories';
import { unseenFailures } from '@kestrel/factories';
import { endingOf, failedStages } from '@kestrel/factories';

const known = { roles: BUILT_IN_ROLES, agents: [] };
const define = (raw: Record<string, unknown>): Workflow => {
  const parsed = parseWorkflow(raw, known);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const problem = (raw: Record<string, unknown>): string => {
  const parsed = parseWorkflow(raw, known);
  if (parsed.ok) throw new Error('it parsed');
  return parsed.problem;
};

/** A check whose failure is investigated, then reaches the end as a failure; a pass reaches the plain end. */
const checks = (over: Record<string, unknown> = {}): Workflow => define({
  name: 'Checks',
  start: 'check',
  quiet: true,
  stages: {
    check: { does: { command: 'run-checks' }, retries: 0, to: [{ stage: 'end', when: 'Checks passed', on: 'pass' }, { stage: 'investigate', when: 'Checks failed', on: 'fail' }] },
    investigate: { does: { role: 'build' }, prompt: 'Find out why.', retries: 0, to: [{ stage: 'end', when: 'Investigation reported', as: 'failed' }] },
  },
  ...over,
});

const start = (f: Workflow): Run => newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: f.name }, def: f, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Check.', session: 'lead' } }, 0);
function play(run: Run, events: RunEvent[]): Run {
  let t = 0;
  for (const e of events) run = workflowStep(run, e, (t += 60_000)).run;
  return run;
}
const failedRun = (f = checks()): Run => play(start(f), [
  { type: 'started' },
  { type: 'exit', stage: 'check', code: 1, output: 'SyntaxError' },
  { type: 'session', stage: 'investigate', session: 's1' },
  { type: 'report', stage: 'investigate', report: { outcome: 'done', to: 'end', summary: 'The tools have a duplicate import.', evidence: [] } },
]);

it('round trips opt-in stage archiving independently of quiet and refuses invalid values', () => {
  const def = checks({ archiveOnSuccess: true, quiet: false });
  expect(define(JSON.parse(workflowText(def))).archiveOnSuccess).toBe(true);
  expect(checks().archiveOnSuccess).toBeUndefined();
  expect(problem({ ...def, archiveOnSuccess: 'yes' })).toContain('archiveOnSuccess');
  // 0 is a choice of its own, never read as unset.
  expect(define(JSON.parse(workflowText(checks({ keepFailedRunDays: 0 })))).keepFailedRunDays).toBe(0);
  expect(define(JSON.parse(workflowText(checks({ keepFailedRunDays: 'always' })))).keepFailedRunDays).toBe('always');
  expect(problem({ ...def, keepFailedRunDays: 'never' })).toContain('keepFailedRunDays');
  expect(checks().keepFailedRunDays).toBeUndefined();
  expect(problem({ ...def, keepFailedRunDays: 91 })).toContain('keepFailedRunDays');
});

describe('command exit codes that finish successfully', () => {
  const probe = (endSuccessfullyOn: unknown = [10, 11]) => ({
    name: 'Checks', quiet: true, start: 'due',
    stages: {
      due: { does: { command: 'probe' }, endSuccessfullyOn, to: [{ stage: 'check', when: 'Due', on: 'pass' }, { stage: 'end', when: 'Error', on: 'fail' }] },
      check: { does: { command: 'check' }, to: [{ stage: 'end' }] },
    },
  });
  const exit = (code: number, def = define(probe()), synthetic = false) => play(start(def), [
    { type: 'started' }, { type: 'exit', stage: 'due', code, output: 'output', synthetic },
  ]);

  it.each([10, 11])('ends quietly on %i without entering the next stage or recording a failure', (code) => {
    const def = define(JSON.parse(workflowText(define(probe()))));
    const run = asRun(JSON.parse(JSON.stringify(runJson(exit(code, def)))))!;
    expect(run.def.stages.due?.endSuccessfullyOn).toEqual([10, 11]);
    expect(run.state).toBe('ended');
    expect(run.stages.due?.report).toMatchObject({ outcome: 'done', to: 'end' });
    expect(run.history).toMatchObject([{ stage: 'due', outcome: 'passed', to: 'end', summary: `Exit ${code}. output` }]);
    expect(endingOf(run)).toBe('done');
    expect(unseenFailures([run], {})).toEqual([]);
    expect(runNotice(run)).toBeNull();
  });

  it('preserves pass and fail routing and never treats a host failure as a successful exit', () => {
    expect(exit(0).at).toBe('check');
    expect(endingOf(exit(1))).toBe('failed');
    expect(endingOf(exit(10, define(probe([]))))).toBe('failed');
    expect(define(probe(null)).stages.due?.endSuccessfullyOn).toBeUndefined();
    expect(endingOf(exit(10, define(probe(null))))).toBe('failed');
    expect(endingOf(exit(125, define(probe([125]))))).toBe('done');
    expect(endingOf(exit(124, define(probe([124])), true))).toBe('failed');
  });

  it('rejects invalid codes and non-command stages', () => {
    for (const invalid of [10, ['10'], [0], [-1], [1.5], [126], [127], [128], [143], [255], [256], [10, 10]]) {
      expect(problem(probe(invalid))).toContain('due.endSuccessfullyOn');
    }
    expect(problem({ name: 'W', stages: { a: { does: { role: 'build' }, prompt: 'Build.', endSuccessfullyOn: [10], to: [{ stage: 'end' }] } } })).toContain('only a command');
  });
});

describe('a way to the end that ends the run as done', () => {
  const reviewed = (as?: string) => define({ name: 'Fix', quiet: true, start: 'review', stages: {
    review: { does: { command: 'review' }, retries: 0, to: [{ stage: 'recheck', when: 'Clear', on: 'pass' }, { stage: 'recheck', when: 'Fixed', on: 'fail' }] },
    recheck: { does: { command: 'review' }, retries: 0, to: [{ stage: 'end', when: 'Done', on: 'pass', ...(as ? { as } : {}) }, { stage: 'end', when: 'Failed', on: 'fail', as: 'failed' }] },
  } });
  const run = (as: string | undefined, code: number) => play(start(reviewed(as)), [
    { type: 'started' }, { type: 'exit', stage: 'review', code: 1, output: '' }, { type: 'exit', stage: 'recheck', code, output: '' },
  ]);

  it('succeeds past a stage that failed, survives being stored, and is no failure to acknowledge', () => {
    const kept = asRun(JSON.parse(JSON.stringify(runJson(run('done', 0)))))!;
    expect(kept).toMatchObject({ state: 'ended', endedAs: 'done', endedWell: true });
    expect(endingOf(kept)).toBe('done');
    expect(unseenFailures([kept], {})).toEqual([]);
    expect(runNotice(kept)).toBeNull();
  });

  it('changes nothing for a run without it, or one that leaves by the failure way', () => {
    expect(run(undefined, 0).endedWell).toBeUndefined();
    expect(endingOf(run(undefined, 0))).toBe('failed');
    expect(endingOf(run('done', 1))).toBe('failed');
  });

  it('remembers a stage that failed once its line is trimmed from the history, stored or not', () => {
    const def = define({ name: 'Loop', start: 'check', limits: { stages: 200, minutes: 1000 }, stages: {
      check: { does: { command: 'a' }, retries: 1, to: [{ stage: 'work', when: 'Next', on: 'pass' }] },
      work: { does: { command: 'b' }, retries: 0, to: [{ stage: 'more', when: 'Next', on: 'pass' }] },
      more: { does: { command: 'c' }, retries: 0, to: [{ stage: 'work', when: 'Again', on: 'pass' }, { stage: 'end', when: 'Failed', on: 'fail' }] },
    } });
    let long = play(start(def), [{ type: 'started' }, { type: 'exit', stage: 'check', code: 1, output: '' }, { type: 'exit', stage: 'check', code: 0, output: '' }]);
    for (let i = 0; i < HISTORY_MAX; i++) long = workflowStep(long, { type: 'exit', stage: long.at!, code: 0, output: '' }, 200_000 + i).run;
    expect(long.history).toHaveLength(HISTORY_MAX);
    expect(long.history.some((line) => line.outcome === 'exited')).toBe(false);
    expect(failedStages(long)).toEqual(['check']);
    expect(failedStages(asRun(JSON.parse(JSON.stringify(runJson(long))))!)).toEqual(['check']);
  });

  it('forgets it when the run is reopened', () => {
    const failed = { ...run('done', 1), endedWell: true as const };
    expect(workflowStep(failed, { type: 'retry' }, 1_000_000).run.endedWell).toBeUndefined();
  });
});

describe('a way to the end that ends the run as failed', () => {
  it('is read on a way to the end and kept in the canonical text', () => {
    const f = checks();
    expect(f.stages.investigate!.to[0]).toMatchObject({ stage: 'end', as: 'failed' });
    expect(f.stages.check!.to[0]!.as).toBeUndefined();
    const again = define(JSON.parse(workflowText(f)));
    expect(again.stages.investigate!.to[0]!.as).toBe('failed');
  });

  it('is refused on a way to a stage, and for any word but "failed"', () => {
    expect(problem({ name: 'X', stages: { a: { does: { command: 'x' }, to: [{ stage: 'b', as: 'failed' }] }, b: { does: { command: 'y' }, to: [{ stage: 'end' }] } } })).toContain('only a way to "end" says how the run ends');
    expect(problem({ name: 'X', stages: { a: { does: { command: 'x' }, to: [{ stage: 'end', as: 'passed' }] } } })).toContain('write "failed"');
  });

  it('ends a run whose handled failure reached the end as failed, and says so', () => {
    const run = failedRun();
    expect(run.state).toBe('ended');
    expect(run.endedAs).toBe('failed');
    expect(endedFailed(run)).toBe(true);
    expect(run.reason).toBe('It reached the end of "Checks" from "investigate", which ends it as failed.');
    expect(runGroup(run)).toBe('finished');
    expect(flowStatus(run)).toBe('failed');
    expect(endingOf(run)).toBe('failed');
  });

  it('leaves a run that passed by the plain end as finished', () => {
    const run = play(start(checks()), [{ type: 'started' }, { type: 'exit', stage: 'check', code: 0, output: '' }]);
    expect(run.state).toBe('ended');
    expect(run.endedAs).toBe('done');
    expect(endedFailed(run)).toBe(false);
    expect(flowStatus(run)).toBe('finished');
    expect(endingOf(run)).toBe('done');
  });

  it('is news as a failure even in a quiet workflow; the quiet pass is not news', () => {
    const notice = runNotice(failedRun());
    expect(notice).toMatchObject({ kind: 'failed', title: 'Checks' });
    expect(notice!.body).toMatch(/^Failed: It reached the end of "Checks"/);
    const passed = play(start(checks()), [{ type: 'started' }, { type: 'exit', stage: 'check', code: 0, output: '' }]);
    expect(runNotice(passed)).toBeNull();
    expect(runNotice(failedRun(checks({ quiet: false })))).toMatchObject({ kind: 'failed' });
  });

  it('is taken by a gate\'s way to the end too', () => {
    const f = define({ name: 'G', stages: {
      ask: { does: { gate: true }, prompt: 'Ship?', to: [{ stage: 'ship', when: 'Ship it' }, { stage: 'end', when: 'Reject', as: 'failed' }] },
      ship: { does: { command: 'ship' }, to: [{ stage: 'end' }] },
    } });
    const run = play(start(f), [{ type: 'started' }, { type: 'answer', stage: 'ask', to: 'end' }]);
    expect(run.endedAs).toBe('failed');
    expect(run.reason).toContain('from "ask"');
  });

  it('is kept when the run is stored and read back, and an ended run read as failed only from that record', () => {
    const run = failedRun();
    const back = asRun(JSON.parse(JSON.stringify(runJson(run))));
    expect(back?.endedAs).toBe('failed');
    expect(endedFailed(back!)).toBe(true);
    expect(endedFailed({ ...back!, endedAs: 'done' })).toBe(false);
    expect(endedFailed({ ...back!, state: 'stopped' })).toBe(false);
  });

  it('makes a request to another factory that went to it come out failed', () => {
    const arrival = { decision: 'routed' as const, reason: null, runs: ['r1'] };
    const stand = requestStand(arrival, [{ id: 'r1', name: 'Checks', state: 'ended', reason: 'It reached the end.', endedAs: 'failed', summary: 'Duplicate import.' }]);
    expect(stand).toMatchObject({ outcome: { result: 'failed' } });
    expect((stand as { outcome: { summary: string } }).outcome.summary).toContain('"Checks" ended as failed');
    expect(requestStand(arrival, [{ id: 'r1', name: 'Checks', state: 'ended', reason: null, summary: '' }])).toMatchObject({ outcome: { result: 'done' } });
  });

  it('takes the way the result chose when a pass way and a fail way both go to the end, in either order', () => {
    const pass = { stage: 'end', when: 'Passed', on: 'pass' };
    const fail = { stage: 'end', when: 'Failed', on: 'fail', as: 'failed' };
    for (const to of [[fail, pass], [pass, fail]]) {
      const f = define({ name: 'Both', start: 'check', stages: { check: { does: { command: 'check' }, retries: 0, to } } });
      const ok = play(start(f), [{ type: 'started' }, { type: 'exit', stage: 'check', code: 0, output: '' }]);
      expect(ok.endedAs).toBe('done');
      expect(endingOf(ok)).toBe('done');
      const bad = play(start(f), [{ type: 'started' }, { type: 'exit', stage: 'check', code: 1, output: '' }]);
      expect(bad.endedAs).toBe('failed');
    }
  });

  it('forgets how a run last ended when it is tried again, so a retry that passes ends done', () => {
    const f = define({ name: 'Once', start: 'check', stages: { check: { does: { command: 'check' }, retries: 0, to: [{ stage: 'end', when: 'Passed', on: 'pass' }] } } });
    const stopped = play(start(f), [{ type: 'started' }, { type: 'exit', stage: 'check', code: 1, output: '' }]);
    expect(stopped.state).toBe('stopped');
    expect(stopped.endedAs).toBe('failed');
    const again = workflowStep(stopped, { type: 'retry' }, 900_000).run;
    expect(again.endedAs).toBeUndefined();
    expect(again.endedAt).toBeUndefined();
    const passed = workflowStep(again, { type: 'exit', stage: 'check', code: 0, output: '' }, 960_000).run;
    expect(passed.endedAs).toBe('done');
    expect(endingOf(passed)).toBe('done');
    expect(runNotice(passed)?.kind).toBe('done');
  });

  it('records a stop Kestrel made because something failed as failed, and a person\'s stop as stopped', () => {
    const running = play(start(checks()), [{ type: 'started' }]);
    expect(workflowStep(running, { type: 'stop', reason: 'The gate could not be shown.', internal: true }, 120_000).run.endedAs).toBe('failed');
    expect(workflowStep(running, { type: 'stop', reason: 'Stopped by you.' }, 120_000).run.endedAs).toBe('stopped');
  });

  it('never lets a done report leave by a way offered only for a failure, nor offers it as a choice', () => {
    const f = define({ name: 'Two', start: 'build', stages: {
      build: { does: { role: 'build' }, prompt: 'Build it.', retries: 0, to: [{ stage: 'test', when: 'Built', on: 'pass' }, { stage: 'end', when: 'Gave up', on: 'fail', as: 'failed' }] },
      test: { does: { command: 'test' }, to: [{ stage: 'end', when: 'Passed' }] },
    } });
    const at = play(start(f), [{ type: 'started' }, { type: 'session', stage: 'build', session: 's1' }]);
    const after = workflowStep(at, { type: 'report', stage: 'build', report: { outcome: 'done', to: 'end', summary: 'Done.', evidence: [] } }, 200_000).run;
    expect(after.state).not.toBe('ended');
    expect(after.history.at(-1)?.outcome).toBe('done');
    expect(after.stages.test).toBeUndefined();
    const first = workflowStep(start(f), { type: 'started' }, 60_000).act;
    expect(first.type).toBe('start-session');
    const text = (first as { text: string }).text;
    expect(text).toContain('- "test": Built');
    expect(text).not.toContain('Gave up');
  });

  it('drops "as" when a way is sent from the end to a stage, and keeps it on the end', () => {
    expect(retargetWay({ stage: 'end', when: 'Failed', as: 'failed' as const }, 'fix')).toEqual({ stage: 'fix', when: 'Failed' });
    expect(retargetWay({ stage: 'fix', when: 'Failed' }, 'end')).toEqual({ stage: 'end', when: 'Failed' });
    expect(retargetWay({ stage: 'end', when: 'Failed', as: 'failed' as const }, 'end')).toEqual({ stage: 'end', when: 'Failed', as: 'failed' });
  });

  it('skips a stage as passed when no destination is named, and carries a fail way named on purpose with its ending', () => {
    const f = define({ name: 'Skip', start: 'build', stages: {
      build: { does: { role: 'build' }, prompt: 'Build it.', retries: 0, to: [{ stage: 'end', when: 'Gave up', on: 'fail', as: 'failed' }, { stage: 'test', when: 'Built', on: 'pass' }] },
      test: { does: { command: 'test' }, to: [{ stage: 'end', when: 'Passed' }] },
    } });
    const at = play(start(f), [{ type: 'started' }, { type: 'session', stage: 'build', session: 's1' }]);
    const skipped = workflowStep(at, { type: 'skip' }, 200_000).run;
    expect(skipped.state).toBe('running');
    expect(skipped.at).toBe('test');
    expect(skipped.history.at(-1)).toMatchObject({ outcome: 'skipped', to: 'test' });
    const toEnd = workflowStep(at, { type: 'skip', to: 'end' }, 200_000).run;
    expect(toEnd.state).toBe('ended');
    expect(toEnd.endedAs).toBe('failed');
    expect(endingOf(toEnd)).toBe('failed');
  });
});
