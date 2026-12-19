import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { gateChoices, parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { workflowStep, newRun, type Run, type RunEvent } from '@kestrel/agent-contract/shared/workflow-run';
import { workflowLately, factoryWork, flowStatus, LATELY_DAYS, troubleSpots } from './run-live.ts';
import { versionChange } from './workflow-changes.ts';

const DAY = 24 * 60 * 60_000;
const NOW = 100 * DAY;
const define = (raw: Record<string, unknown>): Workflow => {
  const parsed = parseWorkflow(raw, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const base = () => ({
  name: 'Ship',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Build it.', retries: 2, to: [{ stage: 'decide' }] },
    decide: { does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'end', when: 'Approve shipping.' }, { stage: 'build', when: 'Request changes.' }] },
  },
});
const F = define(base());

function run(id: string, events: RunEvent[], at: number, workflowId = 'f1'): Run {
  let w = newRun({ id, workflow: { id: workflowId, version: 1, name: F.name }, def: F, machine: 'm', lead: 'lead', project: null, input: { kind: 'session', text: '', session: 'lead' } }, at);
  for (const e of events) w = workflowStep(w, e, at).run;
  return w;
}
const report = (to: string) => ({ type: 'report' as const, stage: 'build', report: { outcome: 'done' as const, to, summary: 'ok', evidence: [] } });
const failed = { type: 'report' as const, stage: 'build', report: { outcome: 'failed' as const, to: null, summary: 'no', evidence: [] } };

describe('flowStatus', () => {
  it('words each state, and a running stage on its second try as retrying', () => {
    expect(flowStatus(run('a', [{ type: 'started' }], NOW))).toBe('running');
    expect(flowStatus(run('a', [{ type: 'started' }, failed], NOW))).toBe('retrying');
    expect(flowStatus(run('a', [{ type: 'started' }, report('decide')], NOW))).toBe('waiting');
    expect(flowStatus(run('a', [{ type: 'started' }, { type: 'stop', reason: 'x' }], NOW))).toBe('stopped');
    expect(flowStatus(run('a', [{ type: 'started' }, { type: 'pause' }], NOW))).toBe('paused');
    expect(flowStatus(run('a', [{ type: 'started' }, report('decide'), { type: 'answer', stage: 'decide', to: 'end' }], NOW))).toBe('finished');
  });
});

describe('factoryWork', () => {
  it('counts the open runs of one workflow, those waiting and stopped, and who is at which stage', () => {
    const list = [
      run('a', [{ type: 'started' }], NOW),
      run('b', [{ type: 'started' }, report('decide')], NOW + 1),
      run('c', [{ type: 'started' }, { type: 'stop', reason: 'x' }], NOW + 2),
      run('d', [{ type: 'started' }, report('decide'), { type: 'answer', stage: 'decide', to: 'end' }], NOW),
      run('e', [{ type: 'started' }], NOW, 'other'),
    ];
    const work = factoryWork(list, 'f1');
    expect(work.counts).toEqual({ open: 3, waiting: 1, stopped: 1 });
    expect(work.byStage.build!.map((w) => w.id)).toEqual(['c', 'a']);
    expect(work.byStage.decide!.map((w) => w.id)).toEqual(['b']);
  });
});

describe('workflowLately and troubleSpots', () => {
  it('counts waits at gates and failed attempts over the last 30 days, and names the most of each', () => {
    const list = [
      run('a', [{ type: 'started' }, failed, failed, report('decide'), { type: 'answer', stage: 'decide', to: 'build' }], NOW - DAY),
      run('b', [{ type: 'started' }, report('decide')], NOW - 2 * DAY),
      run('old', [{ type: 'started' }, failed, report('decide'), { type: 'answer', stage: 'decide', to: 'end' }], NOW - (LATELY_DAYS + 1) * DAY),
    ];
    const lately = workflowLately(list, 'f1', NOW);
    expect(lately).toEqual({ waits: { decide: 2 }, failures: { build: 2 } });
    expect(troubleSpots(lately, Object.keys(F.stages))).toEqual({ waits: { stage: 'decide', count: 2 }, failures: { stage: 'build', count: 2 } });
    expect(troubleSpots({ waits: {}, failures: {} }, ['build'])).toEqual({ waits: null, failures: null });
  });
});

describe('gateChoices', () => {
  it('words each choice by its when, else Finish or the stage, the first the primary', () => {
    expect(gateChoices([{ stage: 'ship', when: 'Approve shipping.' }, { stage: 'end', when: '' }, { stage: 'build', when: '' }])).toEqual([
      { stage: 'ship', label: 'Approve shipping.', primary: true },
      { stage: 'end', label: 'Finish', primary: false },
      { stage: 'build', label: 'build', primary: false },
    ]);
  });
});

describe('versionChange', () => {
  it('names what changed: a way added or removed, retries, then how many more', () => {
    expect(versionChange(null, F)).toBe('First version');
    expect(versionChange(F, F)).toBe('No change');
    const b = base();
    (b.stages.build as { retries: number }).retries = 3;
    expect(versionChange(F, define(b))).toBe('build retries 2 → 3');
    const c = base();
    Object.assign(c.stages, { review: { name: 'Review', does: { role: 'review' }, prompt: 'Look.', to: [{ stage: 'decide' }] } });
    c.stages.build = { ...c.stages.build, prompt: 'Build it well.', to: [{ stage: 'review' }] };
    expect(versionChange(F, define(c))).toBe('Adds build → Review · Removes build → decide · and 2 more');
  });
});
