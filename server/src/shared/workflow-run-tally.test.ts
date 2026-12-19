// What a run records for Results (shared/factory-results.ts): each stage's working and waiting time, retries, the times it
// needed the user, send-backs and verify claims, and when and how the run ended.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { asRun, newRun, workflowStep, type Run, type RunEvent, type StageReport } from '@kestrel/agent-contract/shared/workflow-run';

const MIN = 60_000;
const define = (raw: Record<string, unknown>): Workflow => {
  const parsed = parseWorkflow(raw, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const def = define({
  name: 'Fix',
  start: 'build',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Build it.', retries: 2, timeoutMinutes: 30, to: [{ stage: 'ship' }] },
    ship: { does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'end', when: 'Yes' }] },
  },
  limits: { stages: 10, minutes: 120 },
});
const done = (to: string): StageReport => ({ outcome: 'done', to, summary: 'ok', evidence: [] });
const start = (): Run => newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Fix' }, def, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'x', session: 'lead' } }, 0);

function play(run: Run, events: [RunEvent, number][]): Run {
  for (const [event, at] of events) run = workflowStep(run, event, at).run;
  return run;
}

describe('the tally a run keeps', () => {
  it('counts working and waiting time, retries, asks and claims per stage, and the ending', () => {
    const run = play(start(), [
      [{ type: 'started' }, 0],
      [{ type: 'session', stage: 'build', session: 's1' }, 0],
      [{ type: 'turn-ended', stage: 'build' }, 5 * MIN], // a retry
      [{ type: 'asking', stage: 'build', line: 'Which?', kind: 'question' }, 8 * MIN],
      [{ type: 'replied', stage: 'build' }, 10 * MIN],
      [{ type: 'report', stage: 'build', report: done('ship'), claims: { tried: 4, failed: 1 } }, 12 * MIN],
      [{ type: 'answer', stage: 'ship', to: 'end' }, 15 * MIN],
    ]);
    expect(run.tallied).toBe(true);
    expect(run.stages.build!.tally).toEqual({ workMs: 10 * MIN, waitMs: 2 * MIN, retries: 1, asked: 1, sentBack: 0, claimsTried: 4, claimsFailed: 1 });
    expect(run.stages.ship!.tally).toMatchObject({ workMs: 0, waitMs: 3 * MIN, asked: 1 });
    expect(run.endedAt).toBe(15 * MIN);
    expect(run.endedAs).toBe('done');
  });

  it('says a person stopped it, or that it failed', () => {
    const begun = play(start(), [[{ type: 'started' }, 0]]);
    expect(play(begun, [[{ type: 'stop', reason: 'No.' }, MIN]]).endedAs).toBe('stopped');
    const failed = play(begun, [[{ type: 'report', stage: 'build', report: { outcome: 'blocked', to: null, summary: 'x', evidence: [] } }, MIN]]);
    expect(failed.endedAs).toBe('failed');
    expect(failed.endedAt).toBe(MIN);
  });

  it('counts a design card sent back as a request for changes', () => {
    const run = play(start(), [
      [{ type: 'started' }, 0],
      [{ type: 'asking', stage: 'build', line: 'Look', kind: 'design' }, MIN],
      [{ type: 'replied', stage: 'build' }, 2 * MIN],
      [{ type: 'asking', stage: 'build', line: 'Look', kind: 'design' }, 3 * MIN],
      [{ type: 'replied', stage: 'build' }, 4 * MIN],
      [{ type: 'report', stage: 'build', report: done('ship') }, 5 * MIN],
    ]);
    expect(run.stages.build!.tally).toMatchObject({ asked: 2, sentBack: 1 });
  });

  it('keeps no tally on a run from before tallies, and reads the new fields back', () => {
    const { tallied: _, ...older } = start();
    const run = play(older as Run, [[{ type: 'started' }, 0], [{ type: 'report', stage: 'build', report: done('ship') }, MIN]]);
    expect(run.stages.build!.tally).toBeUndefined();
    const kept = play(start(), [[{ type: 'started' }, 0], [{ type: 'stop', reason: 'x' }, MIN]]);
    const back = asRun(JSON.parse(JSON.stringify(kept)))!;
    expect(back.tallied).toBe(true);
    expect(back.endedAs).toBe('stopped');
    expect(back.endedAt).toBe(MIN);
    expect(back.stages.build!.tally?.workMs).toBe(MIN);
  });
});
