// A stage's outputs, env and conditions in words, where stages are listed (workflow-stage-facts.ts), in a factory
// draft's review, and in the line that names what a version changed.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow, workflowText, type Workflow } from '@kestrel/agent-contract/workflows';
import { draftWorkflowView } from './factory-draft-view.ts';
import { versionChange } from './workflow-changes.ts';
import { stepFacts, stepFactWords } from './workflow-step-views.ts';
import { factLines, stageFacts } from './workflow-stage-facts.ts';

type Raw = Record<string, unknown>;
const stages = (change: Raw = {}): Raw => ({
  check: {
    name: 'Check the build', does: { role: 'build' }, prompt: 'Check it.',
    outputs: [{ id: 'blocked', label: 'Blocked', kind: 'toggle' }, { id: 'track', label: 'Track', kind: 'choice', required: true, values: [{ id: 'beta', label: 'Beta' }, { id: 'stable', label: 'Stable' }] }],
    to: [{ stage: 'ship', on: 'pass' }],
    ...change,
  },
  ship: {
    name: 'Ship it', does: { command: './release "$TRACK"' }, env: { TRACK: '{{check.track}}' },
    to: [{ stage: 'end', on: 'pass', when: 'Shipped' }, { stage: 'tell', on: 'fail', when: 'Beta failed', if: { field: 'check.track', equals: 'beta' } }, { stage: 'check', on: 'fail', when: 'Look again' }],
  },
  tell: { name: 'Tell the testers', does: { role: 'build' }, prompt: 'Tell them.', to: [{ stage: 'end' }] },
});
const define = (raw: Raw): Workflow => {
  const parsed = parseWorkflow({ name: 'Release', project: 'all', start: 'check', stages: raw }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};

describe('stageFacts', () => {
  it('words what a stage hands over, its env as written, and when each way is taken', () => {
    const def = define(stages());
    expect(stageFacts(def, 'check')).toEqual({ ways: [null], env: [], after: [], outputs: [
      { ref: 'check.blocked', takes: 'Blocked: true or false' },
      { ref: 'check.track', takes: 'Track: one of "beta" (Beta), "stable" (Stable), required' },
    ] });
    expect(stageFacts(def, 'ship')).toEqual({ ways: [null, 'Only if "Check the build: Track" is "Beta"', null], outputs: [], after: [], env: [{ name: 'TRACK', text: '{{check.track}}' }] });
  });

  it('words the steps after a stage, in a draft\'s review as well', () => {
    const after = [
      { action: 'notify', channel: '#releases', text: 'Out: {{this.summary}}', name: 'Tell the team', if: { field: 'this.track', equals: 'stable' }, required: true },
      { action: 'store', collection: 'times', id: '{{this.key}}', write: { ended: '{{this.endedAt}}' }, on: 'always' },
      { action: 'notify', channel: '#ops', text: 'It failed.', on: 'fail' },
    ];
    const def = define(stages({ after }));
    expect(stepFacts(def, 'check').map((s) => [s.id, s.name, stepFactWords(s)])).toEqual([
      ['after-1', 'Tell the team', '#releases · On success · if "Track" is "Stable" · Required'],
      ['after-2', 'Store in times', 'Always'],
      ['after-3', 'Notify #ops', 'On failure'],
    ]);
    const view = draftWorkflowView(workflowText(def), BUILT_IN_ROLES, { roles: [], agents: [] });
    expect(view.stages.find((s) => s.id === 'check')!.facts).toContain('After: Notify #ops · On failure · It failed.');
    expect(view.stages.find((s) => s.id === 'check')!.facts).toContain('After: Store in times · Always · ended: {{this.endedAt}}');
  });

  it('is shown in a factory draft\'s review', () => {
    const view = draftWorkflowView(workflowText(define(stages())), BUILT_IN_ROLES, { roles: [], agents: [] });
    expect(view.problem).toBeNull();
    expect(view.stages.find((s) => s.id === 'check')!.facts).toEqual(factLines(stageFacts(define(stages()), 'check')));
    expect(view.stages.find((s) => s.id === 'ship')!.facts).toEqual(['TRACK = {{check.track}}']);
    expect(view.stages.find((s) => s.id === 'ship')!.ways[1]).toEqual({ to: 'Tell the testers', when: 'Beta failed (only if "Check the build: Track" is "Beta")' });
  });
});

describe('versionChange', () => {
  const before = define(stages());
  it('names a step added, changed, removed and moved', () => {
    const ops = { action: 'notify', channel: '#ops', text: 'It failed.', on: 'fail' };
    const times = { action: 'store', collection: 'times', id: '{{this.key}}', write: { ended: '{{this.endedAt}}' }, on: 'always' };
    const one = define(stages({ after: [ops] }));
    const two = define(stages({ after: [ops, times] }));
    expect(versionChange(before, one)).toBe('Adds the step Notify #ops after Check the build');
    expect(versionChange(one, two)).toBe('Adds the step Store in times after Check the build');
    expect(versionChange(two, one)).toBe('Removes the step Store in times after Check the build');
    expect(versionChange(one, define(stages({ after: [{ ...ops, text: 'Broken.' }] })))).toBe('Changes the step Notify #ops after Check the build');
    expect(versionChange(two, define(stages({ after: [times, ops] })))).toBe('Reorders the steps after Check the build');
  });

  it('names a change to what a stage hands over, to a command\'s environment and to when a way is taken', () => {
    const outputs = (before.stages.check!.outputs!).slice(1);
    expect(versionChange(before, define(stages({ outputs })))).toBe('Changes what Check the build hands over');
    const ship = stages().ship as Raw;
    expect(versionChange(before, define({ ...stages(), ship: { ...ship, env: { TRACK: '{{check.track}}', QUIET: '1' } } }))).toBe('Changes the environment of Ship it');
    const to = (ship.to as Raw[]).map((way, i) => (i === 1 ? { ...way, if: { field: 'check.track', equals: 'stable' } } : way));
    expect(versionChange(before, define({ ...stages(), ship: { ...ship, to } }))).toBe('Changes when Ship it → Tell the testers is taken');
  });
});
