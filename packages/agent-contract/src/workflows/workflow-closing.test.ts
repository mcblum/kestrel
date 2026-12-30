// The closing of a visit as pure run logic (workflow-stage-actions design, section 8.3): what runs when the work passed,
// failed for good, was skipped or the run stopped there; and Stop, Stop now, pause, skip, a time limit, Retry stage and a
// loop, each at the work and at a step. Every state a run goes through here is stored and read back on the way, so what
// a restart would lose shows.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { attemptOf } from './workflow-attempt.ts';
import { closingAnswers, closingSteps, isStopping, stepUnderWay, thisAnswers, visitKey, type AfterResult } from './workflow-closing.ts';
import { asRun, newRun, nextTimeout, runJson, runTold, waitsOn, workflowStep, type Run, type RunAct, type RunEvent } from './workflow-run.ts';
import { parseWorkflow } from './workflow.ts';

type Raw = Record<string, unknown>;
const SEC = 1_000;
const MIN = 60 * SEC;
const note = (id: string, on: string, more: Raw = {}): Raw => ({ action: 'notify', channel: '#ops', text: `${id} {{this.result}}`, id, name: id, on, ...more });
const three = [note('good', 'pass'), note('bad', 'fail'), note('any', 'always')];

const runOf = (raw: Raw): Run => {
  const parsed = parseWorkflow(raw, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  return newRun({ id: 'run-1', workflow: { id: 'w', version: 1, name: 'Release' }, def: parsed.workflow, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: '', session: 'lead' } }, 0);
};
const build = (after: Raw[], stage: Raw = {}): Raw => ({ name: 'Build', does: { command: 'make' }, retries: 0, timeoutMinutes: 10, after, ...stage });
/** Build, with a failure way to Repair; then the end. */
const made = (after: Raw[], stage: Raw = {}, more: Raw = {}): Run => runOf({
  name: 'Release', start: 'build', limits: { stages: 10, minutes: 60 },
  stages: {
    build: build(after, { to: [{ stage: 'end', when: 'ok', on: 'pass' }, { stage: 'repair', when: 'no', on: 'fail' }], ...stage }),
    repair: { name: 'Repair', does: { command: 'fix' }, retries: 0, to: [{ stage: 'end' }] },
  }, ...more,
});
/** Build alone, with no way for a failure. */
const stopsOnFail = (after: Raw[], stage: Raw = {}): Run => runOf({ name: 'Release', stages: { build: build(after, { to: [{ stage: 'end', when: 'ok' }], ...stage }) }, limits: { stages: 10, minutes: 60 } });

class Play {
  acts: RunAct[] = [];
  t = 0;
  run: Run;
  constructor(run: Run) {
    this.run = run;
    this.go({ type: 'started' }, 0);
  }
  go(event: RunEvent, after = SEC): this {
    this.t += after;
    const { run, act } = workflowStep(this.run, event, this.t);
    this.acts.push(act);
    // What was held while paused is the one thing a restart drops, as before.
    expect(asRun(JSON.parse(JSON.stringify(runJson(run))))).toEqual(JSON.parse(JSON.stringify({ ...run, held: null })));
    this.run = run;
    return this;
  }
  get act(): RunAct {
    return this.acts.at(-1)!;
  }
  exit(code: number, more: Partial<Extract<RunEvent, { type: 'exit' }>> = {}, after = SEC): this {
    return this.go({ type: 'exit', stage: 'build', code, output: 'out', ...more }, after);
  }
  /** The step under way came out so. */
  step(result: AfterResult = { outcome: 'done', line: 'Sent' }, after = SEC): this {
    const at = stepUnderWay(this.run)!;
    return this.go({ type: 'step', stage: at.stage, attempt: at.attempt, step: at.id, try: at.try, result }, after);
  }
  stop(more: Raw = {}): this {
    return this.go({ type: 'stop', reason: 'Stopped by you.', ...more });
  }
  /** The steps of the last visit that has any: their state, or why they were left out. */
  get steps(): Record<string, string> {
    return Object.fromEntries((this.run.history.filter((h) => h.after).at(-1)?.after ?? []).map((s) => [s.id, s.state === 'left out' ? s.line : s.state]));
  }
  get under(): string | null {
    return stepUnderWay(this.run)?.id ?? null;
  }
  commands(stage: string): number {
    return this.acts.filter((a) => a.type === 'run-command' && a.stage === stage).length;
  }
}
const failed = (reason = 'Slack did not answer in time.'): AfterResult => ({ outcome: 'failed', reason });

describe('what a step reads is this try\'s own', () => {
  const store = { does: { action: 'store', collection: 'releases', id: 'last', read: ['version'] }, prompt: '' };
  const landed = (p: Play, version?: string) => p.go(version ? { type: 'action', stage: 'build', result: { outcome: 'done', summary: 'Read', answers: { version } } } : { type: 'action', stage: 'build', result: { outcome: 'failed', reason: 'The store could not be read.', final: true } });
  const known = (p: Play) => [thisAnswers(p.run)['this.version'], closingAnswers(p.run)['build.version']];

  it('a retry that fails does not pass on what the read before it found, which later stages still see', () => {
    const p = landed(new Play(stopsOnFail([note('any', 'always')], store)), '123');
    expect(known(p)).toEqual(['123', '123']);
    p.stop().step();
    expect(p.run.state).toBe('stopped');
    landed(p.go({ type: 'retry' }));
    expect([p.under, thisAnswers(p.run)['this.result'], ...known(p)]).toEqual(['any', 'failed', undefined, undefined]);
    expect(p.run.answers.build).toEqual({ version: '123' });
  });

  it('a ticket not created again leaves no key of the one before, and `this.key` stays the visit\'s', () => {
    const ticket = { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Release' }, prompt: 'Ship it.' };
    const p = new Play(stopsOnFail([{ action: 'store', collection: 'told', id: 'last', read: ['who'], on: 'always' }, note('any', 'always')], ticket));
    p.go({ type: 'action', stage: 'build', result: { outcome: 'done', summary: 'Made', answers: { key: 'PLAT-123' } } });
    expect(closingAnswers(p.run)['build.key']).toBe('PLAT-123');
    p.stop().step({ outcome: 'done', line: 'Read', answers: { who: 'Ops' } }).step().go({ type: 'retry' });
    p.go({ type: 'action', stage: 'build', result: { outcome: 'failed', reason: 'Declined.', final: true } }).step({ outcome: 'done', line: 'Read', answers: { who: 'QA' } });
    expect(p.under).toBe('any');
    expect(closingAnswers(p.run)).toMatchObject({ 'this.result': 'failed', 'this.key': visitKey(p.run, 'build'), 'build.who': 'QA', 'this.who': 'QA' });
    expect(closingAnswers(p.run)['build.key']).toBeUndefined();
    expect(p.run.answers.build).toMatchObject({ key: 'PLAT-123' });
  });

  it('a gate stopped or skipped before it was answered again has no answers', () => {
    const gate = { does: { gate: true }, prompt: 'Ship it?', form: [{ id: 'note', label: 'Note', kind: 'text' }], retries: undefined, timeoutMinutes: undefined };
    const loop = (): Run => runOf({ name: 'Release', limits: { stages: 10, minutes: 60 }, stages: {
      build: build([note('any', 'always')], { ...gate, to: [{ stage: 'more', when: 'Again' }, { stage: 'end', when: 'Ship' }] }),
      more: { name: 'More', does: { command: 'more' }, to: [{ stage: 'build' }] },
    } });
    const again = () => {
      const p = new Play(loop()).go({ type: 'answer', stage: 'build', to: 'more', answers: { note: 'Not yet' } });
      expect(thisAnswers(p.run)['this.note']).toBe('Not yet');
      return p.step().go({ type: 'exit', stage: 'more', code: 0, output: '' });
    };
    for (const p of [again().stop(), again().go({ type: 'skip', to: 'end' } as RunEvent)]) {
      expect(p.under).toBe('any');
      expect([thisAnswers(p.run)['this.note'], closingAnswers(p.run)['build.note']]).toEqual([undefined, undefined]);
    }
  });

  it('a session that ends without a report has no outcome from the try before', () => {
    const p = new Play(stopsOnFail([note('any', 'always')], { does: { role: 'build' }, prompt: 'Do.' }))
      .go({ type: 'report', stage: 'build', report: { outcome: 'done', to: 'end', summary: 'ok', evidence: [] } });
    expect(thisAnswers(p.run)['this.outcome']).toBe('done');
    p.stop().step().go({ type: 'retry' }).stop();
    expect([p.under, thisAnswers(p.run)['this.outcome']]).toEqual(['any', undefined]);
  });
});

describe('a name every object has', () => {
  it.each(['constructor', 'toString'])('%s, as an output or what a step reads, is there only when it was given', (id) => {
    const given = { field: `this.${id}`, answered: true };
    const missing = { field: `this.${id}`, answered: false };
    const steps = [{ action: 'store', collection: 'c', id: 'one', stepId: 'look', read: [id], retries: 0 }, note('there', 'pass', { if: given }), note('gone', 'pass', { if: missing })];
    const read = (answers: Record<string, string>): Play => new Play(made(steps)).exit(0).step({ outcome: 'done', line: 'Read', answers });
    const none = read({});
    expect(`this.${id}` in thisAnswers(none.run)).toBe(false);
    expect(none.steps).toMatchObject({ there: expect.stringContaining('is not answered'), gone: 'running' });
    const some = read({ [id]: 'x' });
    expect(thisAnswers(some.run)[`this.${id}`]).toBe('x');
    expect(closingAnswers(some.run)[`build.${id}`]).toBe('x');
    expect(some.under).toBe('there');
    const output = (values: Record<string, string>): Play => new Play(made([note('there', 'pass', { if: given }), note('gone', 'pass', { if: missing })], { outputs: [{ id, label: 'It', kind: 'text' }] })).exit(0, { values });
    expect(output({}).under).toBe('gone');
    expect(output({ [id]: 'x' }).under).toBe('there');
  });

  it('an option called so is said to be unanswered where a step is left out by it', () => {
    const p = new Play(made([note('there', 'pass', { if: { field: 'constructor', answered: true } })], {}, { options: [{ id: 'constructor', label: 'Builder', kind: 'text' }] })).exit(0);
    expect(p.steps.there).toContain('Builder is not answered');
  });
});

describe('how the work came out', () => {
  it('passed: the pass and always steps, one after another, then on', () => {
    const p = new Play(made(three)).exit(0);
    expect(p.act).toEqual({ type: 'run-step', stage: 'build', step: 'good' });
    expect([p.run.state, p.run.at, waitsOn(p.run)]).toEqual(['running', 'build', 'steps']);
    expect(p.steps).toEqual({ good: 'running', bad: 'Left out · the stage passed', any: 'waiting' });
    p.step();
    expect(p.under).toBe('any');
    p.step();
    expect(p.act.type).toBe('end');
    expect([p.run.state, p.run.endedAs, p.run.closing]).toEqual(['ended', 'done', undefined]);
    expect(p.run.history).toHaveLength(1);
    expect(p.run.history[0]!.after).toEqual([
      { id: 'good', state: 'done', line: 'Sent', tries: 1, at: 2 * SEC },
      { id: 'bad', state: 'left out', line: 'Left out · the stage passed' },
      { id: 'any', state: 'done', line: 'Sent', tries: 1, at: 3 * SEC },
    ]);
  });

  it('failed for good: the fail and always steps, then the failure way', () => {
    const p = new Play(made(three)).exit(2);
    expect(p.steps).toEqual({ good: 'Left out · the stage failed', bad: 'running', any: 'waiting' });
    expect(p.run.closing).toMatchObject({ result: 'failed', exit: 2, to: 'repair' });
    p.step().step();
    expect([p.run.state, p.run.at]).toEqual(['running', 'repair']);
    expect(p.act).toMatchObject({ type: 'run-command', stage: 'repair' });
  });

  it('with no failure way, runs nothing between tries, and the steps before it stops', () => {
    const p = new Play(stopsOnFail(three, { retries: 1 })).exit(1);
    expect(p.act.type).toBe('run-command');
    expect(p.run.closing).toBeUndefined();
    p.exit(1);
    expect(p.under).toBe('bad');
    expect(isStopping(p.run)).toBe(true);
    expect(thisAnswers(p.run)).toMatchObject({ 'this.exit': 1, 'this.tries': 2, 'this.to': '' });
    p.step().step();
    expect([p.run.state, p.run.at, p.run.endedAs]).toEqual(['stopped', 'build', 'failed']);
    expect(p.run.reason).toContain('had no tries left (2 in all)');
    expect(p.act.type).toBe('stop');
  });

  it('timed out: read as such by its steps, which run although its time is up', () => {
    const p = new Play(stopsOnFail(three)).go({ type: 'timeout' }, 10 * MIN);
    expect(p.under).toBe('bad');
    expect(thisAnswers(p.run)['this.result']).toBe('timed out');
    expect(p.act).toMatchObject({ type: 'run-step', halt: expect.stringContaining('passed its time limit') });
    p.step().step();
    expect(p.run.state).toBe('stopped');
  });

  it('a command that ends the run early passed its stage', () => {
    const p = new Play(made(three, { endSuccessfullyOn: [10] })).exit(10);
    expect(p.under).toBe('good');
    expect(thisAnswers(p.run)).toMatchObject({ 'this.result': 'passed', 'this.exit': 10, 'this.to': 'end' });
    p.step().step();
    expect(p.run.state).toBe('ended');
  });

  it('an agent that is blocked, a gate that was answered and an action that failed close too', () => {
    const agent = new Play(stopsOnFail(three, { does: { role: 'build' }, prompt: 'Do.' })).go({ type: 'report', stage: 'build', report: { outcome: 'blocked', to: null, summary: 'No access.', evidence: [] } });
    expect([agent.under, thisAnswers(agent.run)['this.error']]).toEqual(['bad', 'No access.']);
    const gate = new Play(made(three, { does: { gate: true }, prompt: 'Go?', to: [{ stage: 'end', when: 'Yes' }, { stage: 'repair', when: 'No' }] })).go({ type: 'answer', stage: 'build', to: 'repair' });
    expect([gate.under, gate.run.closing!.to]).toEqual(['good', 'repair']);
    const action = new Play(made(three, { does: { action: 'store', collection: 'c', id: 'x', read: ['v'] } })).go({ type: 'action', stage: 'build', result: { outcome: 'failed', reason: 'No store.' } });
    expect([action.under, thisAnswers(action.run)['this.error']]).toEqual(['bad', 'No store.']);
  });

  it('nothing to run closes at once, saying why each was left out', () => {
    const p = new Play(made([note('bad', 'fail')])).exit(0);
    expect([p.run.state, p.steps.bad]).toEqual(['ended', 'Left out · the stage passed']);
  });

  it('a stage left out by its own condition runs none', () => {
    const p = new Play(made(three, { only: { field: 'live', on: true } }, { options: [{ id: 'live', label: 'Live', kind: 'toggle' }] }));
    expect([p.run.state, p.run.history[0]!.outcome, p.run.history[0]!.after]).toEqual(['ended', 'left out', undefined]);
  });
});

describe('a step that fails', () => {
  it('noted: tried again by its own tries, told once, and the run goes on as it would have', () => {
    const p = new Play(made(three)).exit(0).step(failed());
    expect([p.under, stepUnderWay(p.run)!.try, p.run.stages.build!.tries]).toEqual(['good', 2, 1]);
    p.step(failed()).step();
    expect([p.run.state, p.run.endedAs, p.steps.good]).toEqual(['ended', 'done', 'failed']);
    expect(p.commands('build')).toBe(1);
    expect(runTold(p.run).map((t) => t.body)).toEqual(['"good" after "Build" failed: Slack did not answer in time. The run went on.']);
  });

  it('is told in a quiet workflow too', () => {
    const p = new Play(made([note('good', 'pass', { retries: 0 })], {}, { quiet: true })).exit(0).step(failed());
    expect(p.run.state).toBe('ended');
    expect(runTold(p.run)).toHaveLength(1);
  });

  it('required: the pass becomes a failure for good, by the failure way, and the work never runs again', () => {
    const steps = [note('bad', 'fail'), note('must', 'pass', { required: true, retries: 0 }), note('good', 'pass'), note('any', 'always')];
    const p = new Play(made(steps, { retries: 3, outputs: [{ id: 'v', label: 'V', kind: 'text' }] })).exit(0, { values: { v: '1' } });
    expect(p.run.answers.build).toEqual({ v: '1' });
    p.step(failed('No channel.'));
    // The failure step written before it runs now, in its place among what is left.
    expect(p.steps).toEqual({ bad: 'running', must: 'failed', good: 'Left out · the stage failed', any: 'waiting' });
    expect(thisAnswers(p.run)).toMatchObject({ 'this.result': 'failed', 'this.error': '"must" failed: No channel.', 'this.to': 'repair', 'this.must': 'failed' });
    expect(p.run.answers.build).toBeUndefined();
    p.step().step();
    expect([p.run.at, p.run.failedVisits]).toEqual(['repair', ['build']]);
    expect(p.run.history[0]).toMatchObject({ outcome: 'failed', to: 'repair' });
    expect(p.commands('build')).toBe(1);
    expect(p.run.told).toBeUndefined();
  });

  it('required with no failure way: the run stops with the step\'s words, and an agent stage reads as failed', () => {
    const p = new Play(stopsOnFail([note('must', 'pass', { required: true, retries: 0 })], { does: { role: 'build' }, prompt: 'Do.' }))
      .go({ type: 'report', stage: 'build', report: { outcome: 'done', to: 'end', summary: 'ok', evidence: [] } }).step(failed('No channel.'));
    expect([p.run.state, p.run.endedAs, p.run.answers.build!.outcome]).toEqual(['stopped', 'failed', 'failed']);
    expect(p.run.reason).toBe('"must" failed after "Build": No channel. The stage needs it and has no way for a failure, so the run stopped.');
  });

  it('a try that hangs is given up on after its time, and one that lands later puts the line right', () => {
    const p = new Play(made([note('good', 'pass', { retries: 0 }), note('any', 'always')])).exit(0);
    expect(nextTimeout(p.run)).toBe(p.t + 5 * MIN);
    const late = stepUnderWay(p.run)!;
    p.go({ type: 'timeout' }, 5 * MIN);
    expect([p.steps.good, p.under]).toEqual(['failed', 'any']);
    p.go({ type: 'step', stage: 'build', attempt: late.attempt, step: 'good', try: 1, result: { outcome: 'done', line: 'Sent', landed: { [`${late.attempt}#good`]: 'Sent' } } });
    expect([p.steps.good, p.under]).toEqual(['done', 'any']);
    expect(p.run.data.landed).toEqual({ [`${late.attempt}#good`]: 'Sent' });
  });

  it.each([0, 1])('a result heard after its time and before the timer counts as after the timer, with %i more tries', (retries) => {
    for (const result of [{ outcome: 'done', line: 'Sent', landed: { x: 'Sent' } }, failed('No answer.'), { outcome: 'waiting', line: 'Not there.' }] as AfterResult[]) {
      const began = () => new Play(made([note('must', 'pass', { required: true, retries }), note('good', 'pass'), note('any', 'always')])).exit(0);
      const step = (p: Play, after: number) => p.go({ type: 'step', stage: 'build', attempt: p.run.closing!.attempt, step: 'must', try: 1, result }, after);
      const timer = began().go({ type: 'timeout' }, 5 * MIN);
      step(timer, 0);
      const first = step(began(), 5 * MIN);
      expect(first.run, result.outcome).toEqual(timer.run);
      expect(first.acts.at(-1)!.type).toBe('run-step');
      expect([first.steps.must, first.under]).toEqual(retries === 0 ? [result.outcome === 'done' ? 'done' : 'failed', 'any'] : result.outcome === 'done' ? ['done', 'good'] : ['running', 'must']);
      if (retries === 0) expect(first.run.closing).toMatchObject({ result: 'failed', to: 'repair' });
    }
  });

  it('a result in its time stands, and one heard while the run is paused is not late for the time it is paused', () => {
    const steps = [note('must', 'pass', { required: true, retries: 0 })];
    expect(new Play(made(steps)).exit(0).step(undefined, 5 * MIN - 1).run.state).toBe('ended');
    const paused = new Play(made(steps)).exit(0).go({ type: 'pause' });
    paused.go({ type: 'step', stage: 'build', attempt: paused.run.closing!.attempt, step: 'must', try: 1, result: { outcome: 'done', line: 'Sent' } }, 10 * MIN);
    expect(paused.steps.must).toBe('done');
  });

  it('an earlier try that failed late does not fail the one under way, and one that was done has done it', () => {
    const p = new Play(made(three)).exit(0);
    const first = stepUnderWay(p.run)!;
    p.go({ type: 'timeout' }, 5 * MIN);
    expect(stepUnderWay(p.run)!.try).toBe(2);
    const event = (result: AfterResult): RunEvent => ({ type: 'step', stage: 'build', attempt: first.attempt, step: 'good', try: 1, result });
    p.go(event(failed()));
    expect([p.under, stepUnderWay(p.run)!.try]).toEqual(['good', 2]);
    p.go(event({ outcome: 'done', line: 'Sent' }));
    expect([p.steps.good, p.under]).toEqual(['done', 'any']);
  });

  it('one that waits for a link says so, and names it when its time is up', () => {
    const p = new Play(made([note('good', 'pass', { retries: 0 })])).exit(0).step({ outcome: 'waiting', line: 'The report is not on Kestrel Connect yet.' });
    expect([p.run.closing!.wait, p.run.state]).toEqual(['The report is not on Kestrel Connect yet.', 'running']);
    p.go({ type: 'timeout' }, 5 * MIN);
    expect(p.run.history[0]!.after![0]!.line).toBe('The report is not on Kestrel Connect yet. It was not done in 5 minutes.');
  });
});

describe('conditions and what a step reads', () => {
  it('leaves one out by its condition with the reason, and reads how an earlier one came out', () => {
    const steps = [note('page', 'fail', { retries: 0 }), note('noted', 'fail', { if: { field: 'this.page', equals: 'passed' } }), note('fallback', 'fail', { if: { field: 'this.page', equals: 'failed' } })];
    const p = new Play(made(steps)).exit(1).step(failed());
    expect(p.steps).toEqual({ page: 'failed', noted: 'Left out · page is failed. This step requires passed.', fallback: 'running' });
  });

  it('keeps what a store step read under the stage, for later stages', () => {
    const p = new Play(made([{ action: 'store', collection: 'c', id: 'one', read: ['told'], stepId: 'look', on: 'always' }, note('good', 'always', { if: { field: 'this.told', equals: 'no' } })]))
      .exit(1).step({ outcome: 'done', line: 'Read', answers: { told: 'no' } });
    expect([p.under, p.run.answers.build]).toEqual(['good', { told: 'no' }]);
    expect(thisAnswers(p.run)['this.told']).toBe('no');
    p.step();
    expect([p.run.at, p.run.answers.build]).toEqual(['repair', { told: 'no' }]);
  });

  it('gives times without the steps\' own, and a key that fits a record id at its longest', () => {
    const p = new Play(made(three)).exit(0, {}, 90 * SEC).step(undefined, MIN);
    expect(thisAnswers(p.run)).toMatchObject({
      'this.seconds': 90, 'this.workSeconds': 90, 'this.startedAt': '1970-01-01T00:00:00.000Z', 'this.endedAt': '1970-01-01T00:01:30.000Z',
      'this.visit': 1, 'this.good': 'passed', 'this.bad': 'left out',
    });
    p.step(undefined, MIN);
    expect([p.run.stages.build!.tally!.workMs, p.run.activeMs]).toEqual([90 * SEC, 210 * SEC]);
    const id = `a${'b'.repeat(39)}`;
    const visits = { [id]: { session: null, runs: 200, tries: 1, report: null } };
    expect(visitKey({ id: 'run-1', stages: visits }, id)).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(visitKey({ id: 'run-2', stages: visits }, id)).not.toBe(visitKey({ id: 'run-1', stages: visits }, id));
  });
});

describe('Stop', () => {
  it('at the work: the work is ended, only the always steps run, and the run is under way until they are done', () => {
    const p = new Play(made(three)).stop();
    expect(p.act).toEqual({ type: 'run-step', stage: 'build', step: 'any', halt: 'Stopped by you.' });
    expect([p.run.state, isStopping(p.run)]).toEqual(['running', true]);
    expect(p.run.history[0]).toMatchObject({ outcome: 'stopped', to: null });
    expect(p.steps).toEqual({ good: 'Left out · the run was stopped', bad: 'Left out · the run was stopped', any: 'running' });
    expect(thisAnswers(p.run)).toMatchObject({ 'this.result': 'stopped', 'this.error': 'Stopped by you.' });
    for (const type of ['retry', 'skip'] as const) {
      p.go({ type });
      expect(p.act).toEqual({ type: 'tell', words: 'The run is finishing its steps (1 of 1). Wait, or stop it again to leave the rest out.' });
    }
    // What the work still says after it was ended changes nothing.
    p.exit(0);
    expect(p.under).toBe('any');
    p.step();
    expect([p.run.state, p.run.at, p.run.endedAs, p.run.reason]).toEqual(['stopped', 'build', 'stopped', 'Stopped by you.']);
  });

  it('at the work with no always step stops at once, as before, with what was left out', () => {
    const p = new Play(made([note('good', 'pass')])).stop();
    expect([p.act.type, p.run.state, p.run.endedAs, p.steps.good]).toEqual(['stop', 'stopped', 'stopped', 'Left out · the run was stopped']);
  });

  it('at a step after a pass: that step finishes, only always ones follow, and the stage still passed', () => {
    const p = new Play(made([note('one', 'pass'), note('two', 'pass'), note('any', 'always')])).exit(0).stop();
    expect([p.under, p.act.type]).toEqual(['one', 'none']);
    expect(thisAnswers(p.run)['this.result']).toBe('passed');
    p.step();
    expect(p.steps).toEqual({ one: 'done', two: 'Left out · the run was stopped', any: 'running' });
    p.step();
    expect([p.run.state, p.run.endedAs, p.run.history[0]!.outcome]).toEqual(['stopped', 'stopped', 'passed']);
  });

  it('does not try again a step that was not to run any more', () => {
    const p = new Play(made(three)).exit(0).stop().step(failed());
    expect([p.steps.good, p.under]).toEqual(['failed', 'any']);
  });

  it('again, or Stop now: the rest is not run, the one under way is cut short, and it is said once', () => {
    const p = new Play(made(three)).exit(0).stop().stop();
    expect([p.act.type, p.run.state]).toEqual(['stop', 'stopped']);
    expect(p.steps).toEqual({ good: 'not run', bad: 'Left out · the stage passed', any: 'not run' });
    expect(p.run.history[0]!.after!.map((s) => s.line)).toEqual(['Cut short · stopped again. It may still have been done.', 'Left out · the stage passed', 'Not run · stopped again']);
    expect(p.run.reason).toBe('Stopped by you. It was stopped again before "good", "any" were done.');
    expect(p.run.told).toBeUndefined();
    p.go({ type: 'step', stage: 'build', attempt: attemptOf(p.run, 'build'), step: 'good', try: 1, result: { outcome: 'done', line: 'Sent' } });
    expect([p.steps.good, p.run.state]).toEqual(['done', 'stopped']);
  });

  it('on a run already stopping for a failure: first all but always are left out, Stop now leaves out all; it failed all the same', () => {
    const ending = () => new Play(stopsOnFail([note('bad', 'fail'), note('bad2', 'fail'), note('any', 'always')])).exit(1);
    const first = ending().stop();
    expect([first.under, first.steps.bad2]).toEqual(['bad', 'Left out · the run was stopped']);
    first.step().step();
    expect([first.run.state, first.run.endedAs]).toEqual(['stopped', 'failed']);
    const now = ending().stop({ now: true });
    expect([now.run.state, now.run.endedAs, now.steps.any]).toEqual(['stopped', 'failed', 'not run']);
  });

  it('now, on a run that is not stopping, is a first Stop: a clean-up is never lost to a late press', () => {
    expect(new Play(made(three)).stop({ now: true }).under).toBe('any');
    expect(new Play(made(three)).exit(0).stop({ now: true }).under).toBe('good');
  });

  it('by Kestrel, because the stage could not start: it failed, and says so to its steps', () => {
    const p = new Play(made(three)).stop({ internal: true, reason: 'No worktree.' });
    expect([p.under, thisAnswers(p.run)['this.result'], p.run.closing!.stop!.by]).toEqual(['bad', 'failed', 'failure']);
  });

  it('at the work of an action that turns out done: the run is then stopped past it, as before', () => {
    const p = new Play(made(three, { does: { action: 'store', collection: 'c', id: 'x', write: { a: '1' } } })).stop();
    p.go({ type: 'action', stage: 'build', attempt: attemptOf(p.run, 'build'), result: { outcome: 'done', summary: 'Wrote' } });
    expect(p.under).toBe('any');
    p.step();
    expect([p.run.state, p.run.at]).toEqual(['stopped', null]);
  });

  it('out of minutes: at the work and at a step, the always steps still run, each in its own time', () => {
    const work = new Play(made(three, { timeoutMinutes: 100 })).go({ type: 'timeout' }, 61 * MIN);
    expect([work.under, thisAnswers(work.run)['this.result']]).toEqual(['any', 'stopped']);
    expect(nextTimeout(work.run)).toBe(work.t + 5 * MIN);
    work.go({ type: 'timeout' }, MIN);
    expect(work.under).toBe('any');
    work.step();
    expect([work.run.state, work.run.endedAs, work.run.reason]).toEqual(['stopped', 'failed', 'It ran past its limit of 60 minutes.']);
    const step = new Play(made([note('a', 'pass'), note('b', 'pass'), note('any', 'always')], { timeoutMinutes: 100 })).exit(0, {}, 59 * MIN);
    step.go({ type: 'timeout' }, 2 * MIN);
    expect([step.under, step.steps.b]).toEqual(['a', 'Left out · the run was stopped']);
    step.step().step();
    expect(step.run.state).toBe('stopped');
  });

  it('out of minutes on a run already stopping for a failure: no failure step begins, whichever is heard first, and its reason stays', () => {
    const failing = () => new Play(stopsOnFail([note('first', 'always'), note('bad', 'fail'), note('clean', 'always')], { timeoutMinutes: 100 })).exit(1, {}, 59 * MIN);
    const reason = failing().run.closing!.stop!.reason;
    for (const p of [failing().step(undefined, 2 * MIN), failing().go({ type: 'timeout' }, 2 * MIN).step()]) {
      expect(p.steps).toEqual({ first: 'done', bad: 'Left out · the run was stopped', clean: 'running' });
      p.step();
      expect([p.run.state, p.run.endedAs, p.run.reason]).toEqual(['stopped', 'failed', reason]);
    }
  });

  it('out of minutes, said first by a step that was done: it stands, the always steps still run, and the run goes no further', () => {
    const last = new Play(made([note('a', 'pass')], { timeoutMinutes: 100 })).exit(0, {}, 59 * MIN).step(undefined, 2 * MIN);
    expect(last.steps).toEqual({ a: 'done' });
    expect([last.run.state, last.run.endedAs, last.run.reason]).toEqual(['stopped', 'failed', 'It ran past its limit of 60 minutes.']);
    const more = new Play(made(three, { timeoutMinutes: 100 }, { stages: {
      build: build([note('a', 'pass'), note('b', 'pass'), note('any', 'always')], { timeoutMinutes: 100, to: [{ stage: 'next' }] }), next: { name: 'Next', does: { command: 'next' }, to: [{ stage: 'end' }] },
    } })).exit(0, {}, 59 * MIN).step(undefined, 2 * MIN);
    expect([more.under, more.steps.b]).toEqual(['any', 'Left out · the run was stopped']);
    more.step();
    expect([more.run.state, more.commands('next')]).toEqual(['stopped', 0]);
    // The same when the step was recorded while paused, or a restart takes the run up.
    const paused = new Play(made(three, { timeoutMinutes: 100 })).exit(0, {}, 59 * MIN).go({ type: 'pause' }, 2 * MIN).step().go({ type: 'resume' });
    expect([paused.under, paused.run.closing!.stopping]).toEqual(['any', true]);
  });
});

describe('Pause', () => {
  it('at the work: what it came to is held, and the steps begin on Resume', () => {
    const p = new Play(made(three)).go({ type: 'pause' }).exit(0);
    expect([p.run.state, p.run.closing]).toEqual(['paused', undefined]);
    p.go({ type: 'resume' });
    expect(p.under).toBe('good');
  });

  it('at a step: that one finishes and is recorded, none starts, and Resume goes on from the next', () => {
    const p = new Play(made(three)).exit(0).go({ type: 'pause' }).step();
    expect([p.run.state, p.steps.good, p.under, p.act.type]).toEqual(['paused', 'done', null, 'none']);
    expect(nextTimeout(p.run)).toBeNull();
    p.go({ type: 'resume' }, 60 * MIN);
    expect([p.run.state, p.under, p.act.type]).toEqual(['running', 'any', 'run-step']);
    p.step();
    expect(p.run.state).toBe('ended');
  });

  it('a step under way keeps its time, a failed one is tried again only on Resume, and Stop works while paused', () => {
    const p = new Play(made(three)).exit(0).go({ type: 'pause' }).go({ type: 'resume' }, 60 * MIN);
    expect(p.run.deadline).toBe(p.t + 5 * MIN - SEC);
    p.go({ type: 'pause' }).step(failed());
    expect([p.under, p.steps.good]).toEqual([null, 'waiting']);
    p.stop();
    expect([p.run.state, p.run.paused, p.under]).toEqual(['running', null, 'any']);
    const atWork = new Play(made(three)).go({ type: 'pause' }).stop();
    expect([atWork.run.state, atWork.under]).toEqual(['running', 'any']);
  });
});

describe('Skip stage, Retry stage and a loop', () => {
  it('skips at the work: the always steps only, then on as before; and is refused at a step', () => {
    const p = new Play(made(three)).go({ type: 'skip', to: 'end' });
    expect(p.act).toMatchObject({ type: 'run-step', step: 'any', halt: 'Skipped by the user.' });
    expect(p.steps.good).toBe('Left out · the stage was skipped');
    expect(thisAnswers(p.run)).toMatchObject({ 'this.result': 'skipped', 'this.error': '', 'this.summary': '', 'this.to': 'end' });
    p.go({ type: 'skip' });
    expect(p.act).toEqual({ type: 'tell', words: 'The run is finishing its steps (1 of 1). Wait, or stop it to leave the rest out.' });
    p.step();
    expect(p.run.state).toBe('ended');
  });

  it('skips a run already stopped there without running its steps twice', () => {
    const p = new Play(made(three)).stop().step().go({ type: 'skip', to: 'end' });
    expect([p.run.state, p.acts.filter((a) => a.type === 'run-step').length]).toEqual(['ended', 1]);
  });

  it('retries at the work without closing, and after the visit closed opens it again with its steps', () => {
    const p = new Play(stopsOnFail(three)).go({ type: 'retry' });
    expect([p.act.type, p.run.closing]).toEqual(['run-command', undefined]);
    p.exit(1);
    const attempt = p.run.closing!.attempt;
    p.step().step();
    expect(p.run.state).toBe('stopped');
    p.go({ type: 'retry' }, 60 * MIN).exit(0, {}, 10 * SEC);
    expect(p.under).toBe('good');
    expect(p.run.closing!.attempt).not.toBe(attempt);
    // The visit opened again: its times are this one's, and its key is still the visit's.
    expect(thisAnswers(p.run)).toMatchObject({ 'this.seconds': 10, 'this.workSeconds': 10, 'this.visit': 1, 'this.tries': 1 });
    p.step().step();
    expect(p.run.state).toBe('ended');
    expect(p.run.history.filter((h) => h.after)).toHaveLength(2);
  });

  it('a loop is a new visit with its steps again', () => {
    const loop = runOf({ name: 'Loop', start: 'build', limits: { stages: 10, minutes: 60 }, stages: {
      build: build(three, { to: [{ stage: 'end', when: 'ok', on: 'pass' }, { stage: 'repair', when: 'no', on: 'fail' }] }),
      repair: { name: 'Repair', does: { command: 'fix' }, retries: 0, to: [{ stage: 'build' }] },
    } });
    const p = new Play(loop).exit(1);
    const key = thisAnswers(p.run)['this.key'];
    p.step().step().go({ type: 'exit', stage: 'repair', code: 0, output: '' }).exit(0, {}, 5 * SEC);
    expect([p.under, thisAnswers(p.run)['this.visit'], thisAnswers(p.run)['this.seconds']]).toEqual(['good', 2, 5]);
    expect(thisAnswers(p.run)['this.key']).not.toBe(key);
  });
});

describe('Kestrel starts again', () => {
  it('gives the step under way its whole time and carries it out again; anything else is left alone', () => {
    const p = new Play(made(three)).exit(0).go({ type: 'steps-again' }, 60 * SEC);
    expect([p.act, p.run.deadline]).toEqual([{ type: 'run-step', stage: 'build', step: 'good' }, p.t + 5 * MIN]);
    const work = new Play(made(three));
    expect(workflowStep(work.run, { type: 'steps-again' }, 9).run).toBe(work.run);
  });
});

it('a stage with no steps leaves nothing new on its run', () => {
  const p = new Play(made([])).exit(0);
  expect(JSON.stringify(runJson(p.run))).not.toMatch(/closing|enteredAt|closed|answered|workedBefore|"after"/);
  expect(closingSteps(p.run)).toEqual([]);
  const stopped = new Play(made([])).stop();
  expect([stopped.run.state, stopped.run.history]).toEqual(['stopped', []]);
});
