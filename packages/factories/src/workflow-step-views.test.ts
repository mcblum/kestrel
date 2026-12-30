// A visit's steps in words, as they stand in a run (workflow-step-views.ts), walked with the real engine.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { newRun, parseWorkflow, stepUnderWay, workflowStep, type AfterResult, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { flowStatus } from './run-live.ts';
import { closingProgress, failedStepsWords, stepRows, visitStepsWords } from './workflow-step-views.ts';

function started(): Run {
  const parsed = parseWorkflow({ name: 'Release', stages: { ship: {
    name: 'Ship', does: { command: './ship' }, retries: 0, to: [{ stage: 'end' }], after: [
      { action: 'notify', channel: '#releases', text: 'Out.', name: 'Tell the team' },
      { action: 'notify', channel: '#ops', text: 'Failed.', on: 'fail' },
      { action: 'store', collection: 'times', id: '{{this.key}}', write: { ended: '{{this.endedAt}}' }, on: 'always' },
    ] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  return go(newRun({ id: 'r', workflow: { id: 'w', version: 1, name: 'Release' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0), { type: 'started' });
}
const go = (run: Run, event: RunEvent): Run => workflowStep(run, event, run.updatedAt + 1_000).run;
const exit = (run: Run): Run => go(run, { type: 'exit', stage: 'ship', code: 0, output: 'shipped' });
const step = (run: Run, result: AfterResult): Run => {
  const at = stepUnderWay(run)!;
  return go(run, { type: 'step', stage: at.stage, attempt: at.attempt, step: at.id, try: at.try, result });
};
const last = (run: Run) => run.history.at(-1)!;
const rows = (run: Run) => stepRows(run, last(run)).map((r) => [r.name, r.line]);

describe('the steps of a visit', () => {
  it('stand as they are while the run finishes them, and as they came out after', () => {
    let run = exit(started());
    expect(flowStatus(run)).toBe('running');
    expect(rows(run)).toEqual([['Tell the team', 'Under way'], ['Notify #ops', 'Left out · the stage passed'], ['Store in times', 'Waiting its turn']]);
    expect(visitStepsWords(run, last(run))).toEqual({ words: 'Finishing steps', failed: false });
    expect(closingProgress(run)).toEqual({ done: '0 of 2 done', now: 'Tell the team' });
    run = step(run, { outcome: 'failed', reason: 'Slack did not answer.' });
    expect(rows(run)[0]).toEqual(['Tell the team', 'Under way · Try 2']);
    run = step(run, { outcome: 'failed', reason: 'Slack did not answer.' });
    expect(rows(run)[0]).toEqual(['Tell the team', 'Failed · Slack did not answer. (2 tries)']);
    expect(closingProgress(run)).toEqual({ done: '1 of 2 done', now: 'Store in times' });
    run = step(run, { outcome: 'done', line: 'Wrote ended' });
    expect(run.state).toBe('ended');
    expect(rows(run)[2]).toEqual(['Store in times', 'Wrote ended']);
    expect(failedStepsWords(run)).toBe('1 failed step');
    expect(visitStepsWords(run, last(run))).toEqual({ words: '1 failed step', failed: true });
    expect(closingProgress(run)).toBeNull();
  });

  it('counts the steps that ran, and says a stopped run is stopping', () => {
    const fine = step(step(exit(started()), { outcome: 'done', line: 'Sent' }), { outcome: 'done', line: 'Wrote ended' });
    expect(visitStepsWords(fine, last(fine))).toEqual({ words: '2 steps', failed: false });
    expect(failedStepsWords(fine)).toBeNull();
    const stopping = go(started(), { type: 'stop', reason: 'Stopped by you.' });
    expect(flowStatus(stopping)).toBe('stopping');
    expect(closingProgress(stopping)).toEqual({ done: '0 of 1 done', now: 'Store in times' });
  });
});
