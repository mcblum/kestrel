import { describe, expect, it } from 'vitest';
import { asFields } from '@kestrel/agent-contract/shared/arrangement';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { workflowStep, newRun, type Run } from '@kestrel/agent-contract/shared/workflow-run';
import { arrivingRuns, keptRuns, travellingRuns, runKey, runsAsFields, runsOfFields } from './account-runs.ts';

const parsed = parseWorkflow({ name: 'Fix', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
if (!parsed.ok) throw new Error(parsed.problem);
const def: Workflow = parsed.workflow;

const runOf = (id: string, machine: string, project: string | null, at = 1): Run =>
  newRun({ id, workflow: { id: 'f1', version: 1, name: 'Fix' }, def, machine, lead: 'lead', project, input: { kind: 'session', text: 'Broken.', session: 'lead' } }, at);

/** A run whose stage reported, with evidence: the deepest a run nests. */
const reported = (): Run => {
  let run = workflowStep(runOf('w1', 'm1', 'p1'), { type: 'started' }, 1).run;
  run = workflowStep(run, { type: 'session', stage: 'build', session: 's1' }, 2).run;
  return workflowStep(run, { type: 'report', stage: 'build', report: { outcome: 'done', to: 'end', summary: 'Done.', evidence: ['pnpm test passed'] } }, 3).run;
};

describe('runs across the account', () => {
  it('a run with a report survives the field rules, read back whole', () => {
    const w = reported();
    const fields = runsAsFields([w]);
    // As the service hands it back: only what passes the field rules is read.
    const read = asFields(JSON.parse(JSON.stringify(fields)));
    const back = runsOfFields(read);
    expect(back).toHaveLength(1);
    expect(back[0]!.stages.build?.report?.evidence).toEqual(['pnpm test passed']);
    expect(back[0]!.state).toBe('ended');
  });

  it('sends only this computer\'s own, never one of a project kept off, named by this computer', () => {
    const fields = runsAsFields([runOf('a', 'local', 'p1'), runOf('b', 'm2', 'p1'), runOf('c', 'm1', 'secret'), runOf('d', 'm1', null)]);
    const out = travellingRuns(fields, { me: 'm1', keptOff: ['secret', 'none'] });
    expect(Object.keys(out)).toEqual([runKey('a')]);
    expect(runsOfFields(out)[0]!.machine).toBe('m1');
  });

  it('drops what cannot be read, coming and kept', () => {
    const fields = { ...runsAsFields([runOf('a', 'm2', 'p1')]), [runKey('x')]: [1, 'not json'] as [number, string], 'xr|y': [1, { id: 'y' }] as [number, { id: string }] };
    expect(Object.keys(arrivingRuns(fields))).toEqual([runKey('a')]);
    expect(Object.keys(keptRuns(fields))).toEqual([runKey('a')]);
  });
});
