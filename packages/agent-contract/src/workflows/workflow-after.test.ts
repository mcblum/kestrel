// The format of the steps after a stage (workflow-after.ts): what is read, what is refused and in which words, and what
// `this` names at each place.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { parseWorkflow, STORED, WORKFLOW_FORMAT_WORDS, workflowText, type Workflow, type WorkflowKnown } from './workflow.ts';
import { AFTER_STEPS_MAX, stepIdOf, stepName, stepNamed } from './workflow-after.ts';

const known: WorkflowKnown = { roles: BUILT_IN_ROLES, agents: [], channels: [{ name: '#ops', kind: 'slack' }, { name: 'On call', kind: 'pagerduty' }] };
type Raw = Record<string, unknown>;
const tell = (more: Raw = {}): Raw => ({ action: 'notify', channel: '#ops', text: 'Hello', ...more });
const store = (more: Raw = {}): Raw => ({ action: 'store', collection: 'told', id: 'one', write: { x: '1' }, ...more });
const build = (after: unknown, stage: Raw = {}, more: Raw = {}): Raw => ({
  name: 'Release', stages: { build: { does: { command: 'make' }, after, to: [{ stage: 'end', when: 'ok', on: 'pass' }, { stage: 'fix', when: 'no', on: 'fail' }], ...stage }, fix: { does: { command: 'fix' }, to: [{ stage: 'end' }] } }, ...more,
});
const read = (raw: unknown, k = known): Workflow => {
  const parsed = parseWorkflow(raw, k);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const problem = (raw: unknown, k = known): string => {
  const parsed = parseWorkflow(raw, k);
  return parsed.ok ? '' : parsed.problem;
};
const refused = (after: unknown, stage?: Raw, more?: Raw): string => problem(build(after, stage, more));

describe('reading steps', () => {
  it('reads each kind of step, writes only what is not the default, and reads its own text back the same', () => {
    const raw = build([
      tell({ on: 'fail', text: '{{this.name}} failed: {{this.error}}' }),
      store({ id: '{{this.key}}', stepId: 'told', name: 'Note it', on: 'always', retries: 2, write: { stage: '{{this.name}}', seconds: '{{this.seconds}}' } }),
      tell({ id: 'say', required: true, retries: 1, on: 'pass', if: { field: 'this.told', equals: 'passed' }, text: 'Noted.' }),
      { action: 'followup', key: 'open', title: 'Open', collection: 'told' },
    ]);
    const f = read(raw);
    expect(f.stages.build!.after).toEqual([
      { action: 'notify', channel: '#ops', on: 'fail', text: '{{this.name}} failed: {{this.error}}' },
      { action: 'store', collection: 'told', id: '{{this.key}}', stepId: 'told', name: 'Note it', on: 'always', retries: 2, write: { stage: '{{this.name}}', seconds: '{{this.seconds}}' } },
      { action: 'notify', channel: '#ops', id: 'say', required: true, if: { field: 'this.told', equals: 'passed' }, text: 'Noted.' },
      { action: 'followup', key: 'open', title: 'Open', collection: 'told' },
    ]);
    const text = workflowText(f);
    expect(JSON.parse(text).start).toEqual({ stage: 'build', format: 3 });
    expect(workflowText(read(text, STORED))).toBe(text);
    expect(workflowText(read(f))).toBe(text);
    const steps = f.stages.build!.after!;
    expect(steps.map(stepIdOf)).toEqual(['after-1', 'told', 'say', 'after-4']);
    expect(steps.map(stepName)).toEqual(['Notify #ops', 'Note it', 'Notify #ops', 'Update followup Open']);
    expect(stepNamed(f.stages.build, 'say')?.index).toBe(2);
  });

  it('writes nothing for a stage with no steps, an empty list included', () => {
    expect(workflowText(read(build([])))).toBe(workflowText(read(build(undefined))));
    expect(JSON.parse(workflowText(read(build([])))).start).toBe('build');
  });

  it('says in the format when a step is right and when a stage is', () => {
    expect(WORKFLOW_FORMAT_WORDS).toMatch(/Write a step for a delivery/);
    expect(WORKFLOW_FORMAT_WORDS).toMatch(/Write a stage when the run must wait/);
  });
});

describe('what is refused, by its name', () => {
  const at = 'stages.build.after[0]';
  it.each<[string, Raw, string]>([
    ['a wait', { action: 'wait', minutes: 5 }, `${at}.action: "wait" is a stage of its own`],
    ['a ticket', { action: 'ticket-comment' }, `${at}.action: "ticket-comment" is not a step yet`],
    ['a request note', { action: 'request-label', label: 'x' }, `${at}.action: "request-label" is not a step yet`],
    ['a review', { action: 'review' }, `${at}.action: "review" is not a step`],
    ['a command', { command: 'x' }, `${at}.command: a step cannot run a command yet`],
    ['a check', { check: 'x' }, `${at}.check: a step cannot check the work yet`],
    ['a named step', { use: 'x' }, `${at}.use: named steps are not there yet`],
    ['an agent', { role: 'build' }, `${at}.role: an agent's work is a stage of its own`],
    ['a gate', { gate: true }, `${at}.gate: a question to a person is a stage of its own`],
    ['minutes', tell({ minutes: 3 }), `${at}.minutes: only a command takes it`],
    ['skipOn', tell({ skipOn: [1] }), `${at}.skipOn: only a command takes it`],
    ['nothing', {}, `${at}.action: say what the step does`],
    ['no text', { action: 'notify', channel: '#ops' }, `${at}.text: it is missing`],
    ['a prompt', tell({ prompt: 'x' }), `${at}.prompt: a step's message is its "text"`],
    ['a text on a store step', store({ text: 'x' }), `${at}.text: only a notify step sends a text`],
    ['an unknown time', tell({ on: 'later' }), `${at}.on: write "pass", "fail" or "always"`],
    ['too many retries', tell({ retries: 3 }), `${at}.retries: a whole number from 0 to 2`],
    ['required on a failure', tell({ on: 'fail', required: true }), `${at}.required: only a step that runs when the stage passed can fail it`],
    ['required always', tell({ on: 'always', required: true }), `${at}.required: only a step that runs when`],
    ['a severity on Slack', tell({ severity: 'critical' }), `${at}.severity: "severity" goes only with a PagerDuty channel`],
    ['a filled-in channel', tell({ channel: '{{this.name}}' }), `${at}.channel: a channel is named as it is`],
    ['stepId on a notify', tell({ stepId: 'x' }), `${at}.stepId: write the step's short name as "id"`],
    ['a key', tell({ text: `token ghp_${'a1B2'.repeat(9)}` }), `${at}.text: it looks like it holds a secret`],
    ['a parameter of another action', tell({ collection: 'x' }), `${at}.collection: "notify" takes`],
  ])('%s', (_name, step, words) => expect(refused([step])).toContain(words));

  it('the later parts, on a stage and on the workflow', () => {
    expect(refused(undefined, { before: [tell()] })).toContain('stages.build.before: steps before a stage are not there yet');
    expect(refused(undefined, { without: ['x'] })).toContain('stages.build.without');
    for (const key of ['steps', 'beforeEachStage', 'afterEachStage', 'beforeEachRun', 'afterEachRun']) expect(refused(undefined, {}, { [key]: [] })).toMatch(new RegExp(`^${key}: `));
  });

  it('more steps than a stage or a workflow holds', () => {
    expect(refused(Array.from({ length: AFTER_STEPS_MAX + 1 }, () => tell()))).toContain('at most 8 steps after one stage');
    const stages = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`s${i}`, { does: { command: 'x' }, after: Array.from({ length: 8 }, () => tell()), to: [{ stage: i === 15 ? 'end' : `s${i + 1}` }] }]));
    expect(problem({ name: 'Many', stages })).toContain('at most 120 steps in one workflow (it has 128)');
  });

  it('a store step in The Nest', () => {
    expect(problem(build([store()]), { ...known, home: { id: 'nest', name: 'The Nest' } })).toMatch(/after\[0\].*The Nest has no store/);
  });

  it('a step that goes by a failure step a required one could still bring in', () => {
    const bad = tell({ id: 'bad', on: 'fail' });
    const must = tell({ id: 'must', required: true });
    const left = { field: 'this.bad', equals: 'left out' };
    const order = 'stages.build.after[1]: it goes by step 1, which runs only on a failure, and a required step (step 3) can still fail the stage';
    expect(refused([bad, tell({ on: 'always', if: left }), must])).toContain(order);
    expect(refused([bad, tell({ on: 'always', text: 'Told: {{this.bad}}' }), must])).toContain(order);
    expect(refused([store({ on: 'fail', read: ['who'] }), tell({ on: 'always', text: '{{build.who}}' }), must])).toContain(order);
    expect(refused([bad, { ...must, if: left }])).toContain('stages.build.after[1]: it goes by step 1');
    // Decided after the required step, on a failure itself, or with nothing required, it cannot be contradicted.
    for (const fine of [[bad, must, tell({ on: 'always', if: left })], [bad, tell({ on: 'fail', if: { not: left } }), must], [bad, tell({ on: 'always', if: left })], [bad, tell({ on: 'always' }), must]]) expect(refused(fine)).toBe('');
  });

  it.each(['id', 'workflow'])('a step or what it reads called %s, on a stage called run, whose texts would read the run\'s own', (name) => {
    const on = (id: string, after: Raw[]): string => problem({ name: 'X', stages: { first: { does: { command: 'x' }, to: [{ stage: id }] }, [id]: { does: { command: 'y' }, after, to: [{ stage: 'end' }] } } });
    const why = `"run.${name}" is already the run's own in every text`;
    expect(on('run', [tell(), tell({ id: name })])).toContain(`stages.run.after[1].id: ${why}`);
    expect(on('run', [store({ stepId: name })])).toContain(`stages.run.after[0].stepId: ${why}`);
    expect(on('run', [store({ read: ['state', name] })])).toContain(`stages.run.after[0].read[1]: ${why}`);
    // Any other name there, and "workflow" on any other stage.
    expect(on('run', [store({ stepId: 'told', read: ['version'] }), tell({ text: '{{run.version}} {{run.id}} {{run.workflow}}' })])).toBe('');
    if (name === 'workflow') expect(on('ship', [store({ read: [name] })])).toBe('');
  });

  it('names that stand for two things, and a stage called this', () => {
    expect(refused([tell({ id: 'a' }), tell({ id: 'a' })])).toContain('stages.build.after[1].id: "a" is already something this stage has');
    expect(refused([tell({ id: 'after-2' }), tell()])).toContain('"after-2" is already something');
    expect(refused([store({ read: ['ok'] })], { outputs: [{ id: 'ok', label: 'OK', kind: 'toggle' }] })).toContain('stages.build.after[0].read[0]: "ok" is already');
    expect(refused([tell()], { outputs: [{ id: 'error', label: 'E', kind: 'text' }] })).toContain('stages.build.outputs[0].id: "this.error" already means something');
    expect(refused([tell({ id: 'result' })])).toContain('"this.result" already means something');
    const other = { name: 'X', start: 'this', stages: { this: { does: { command: 'x' }, to: [{ stage: 'b' }] }, b: { does: { command: 'y' }, to: [{ stage: 'end' }] } } };
    expect(problem(other)).toBe('');
    expect(problem({ ...other, stages: { ...other.stages, b: { ...other.stages.b, after: [tell()] } } })).toContain('stages.this: "this" is what a step calls the stage it belongs to');
  });
});

describe('what a step may name', () => {
  const say = (text: string, stage?: Raw): string => refused([tell({ text })], stage);
  it('takes everything `this` is, and the outputs of its stage', () => {
    for (const ref of ['id', 'name', 'visit', 'key', 'startedAt', 'endedAt', 'result', 'error', 'summary', 'headline', 'to', 'seconds', 'workSeconds', 'tries', 'exit', 'artifactUrl']) expect(say(`{{this.${ref}}}`)).toBe('');
    expect(say('{{this.issue}} {{build.issue}} {{fix.summary}} {{run.id}}', { outputs: [{ id: 'issue', label: 'Issue', kind: 'number', min: 1, max: 9 }] })).toBe('');
  });
  it('refuses the rest with its reason', () => {
    expect(say('{{this.issue}}')).toContain('there is nothing called "this.issue" here. A step may name this.result');
    expect(say('{{this}}')).toContain('name what of it');
    expect(say('{{run.reason}}')).toContain('how the run ended, and the run is still going');
    expect(say('{{this.exit}}', { does: { role: 'build' }, prompt: 'x' })).toContain('"build" runs no command');
    expect(say('{{this.artifactUrl}}', { does: { gate: true }, prompt: 'x', to: [{ stage: 'end', when: 'a' }, { stage: 'fix', when: 'b' }] })).toContain('cannot save one');
    expect(refused([tell({ text: '{{this.b}}' }), tell({ id: 'b' })])).toContain('"this.b" comes from step 2, which runs after this one');
    expect(refused([tell({ id: 'a', text: '{{this.a}}' })])).toContain('is this step\'s own');
    expect(refused([tell({ text: '{{this.told}}' }), store({ read: ['told'] })])).toContain('comes from step 2');
    expect(problem({ name: 'X', stages: { a: { does: { action: 'notify', channel: '#ops' }, prompt: '{{this.name}}', to: [{ stage: 'end' }] } } })).toContain('only a step after a stage may use it');
  });
  it('reads conditions over the same names, by their kinds', () => {
    const when = (condition: Raw, before: Raw[] = []): string => refused([...before, tell({ if: condition })]);
    expect(when({ field: 'this.result', equals: 'timed out' })).toBe('');
    expect(when({ field: 'this.result', equals: 'late' })).toContain('stages.build.after[0].if.equals');
    expect(when({ any: [{ field: 'this.tries', equals: 2 }, { field: 'this.a', equals: 'left out' }] }, [tell({ id: 'a' })])).toBe('');
    expect(when({ not: { field: 'this.later', equals: 'passed' } })).toContain('there is nothing called "this.later"');
    expect(when({ field: 'run.result', equals: 'x' })).toContain('how the run ended');
  });
});

describe('what a step read, for the stages after', () => {
  const later = (condition: Raw): Raw => ({ name: 'X', start: 'a', stages: {
    a: { does: { command: 'x' }, after: [store({ read: ['state'] })], to: [{ stage: 'b' }] },
    b: { does: { command: 'y' }, to: [{ stage: 'end', when: 'x', if: condition }, { stage: 'end', when: 'no', on: 'fail' }] },
  } });
  it('is a field of the stage, that a later condition must allow to be missing', () => {
    expect(problem(later({ field: 'a.state', equals: 'x' }))).toContain('none of its ways is open');
    expect(problem(later({ any: [{ field: 'a.state', answered: true }, { field: 'a.state', answered: false }] }))).toBe('');
  });
  it('gets no loop out that only a step which never runs there could end', () => {
    const loop = (step: Raw, a: Raw = {}): Raw => ({ name: 'X', start: 'a', stages: {
      a: { does: { command: 'x' }, after: [store({ read: ['state'], ...step })], to: [{ stage: 'b' }], ...a },
      b: { does: { command: 'y' }, to: [{ stage: 'end', when: 'x', on: 'pass', if: { field: 'a.state', equals: 'x' } }, { stage: 'a', when: 'no', on: 'pass' }] },
    } });
    expect(problem(loop({}))).toBe('');
    expect(problem(loop({ on: 'always', if: { field: 'this.result', equals: 'passed' } }))).toBe('');
    // The stage goes on to b only by passing, when none of these reads anything.
    expect(problem(loop({ on: 'fail' }))).toContain('no way from this stage to the end');
    expect(problem(loop({ on: 'always', if: { field: 'this.result', equals: 'failed' } }))).toContain('no way from this stage to the end');
    // By a failure way it does.
    expect(problem(loop({ on: 'fail' }, { to: [{ stage: 'b', when: 'ok', on: 'pass' }, { stage: 'b', when: 'no', on: 'fail' }] }))).toBe('');
  });
  it('is a field of the steps too where no step can ever read it, so a gate that was not reached is not taken as answered', () => {
    const def = (last: Raw): Raw => ({ name: 'X', start: 'a', options: [{ id: 'ask', label: 'Ask', kind: 'toggle' }], stages: {
      a: { does: { command: 'x' }, after: [store({ read: ['state'], on: 'fail', if: { field: 'this.result', equals: 'passed' } })], to: [{ stage: 'g', when: 'ask', on: 'pass', if: { field: 'ask', on: true } }, { stage: 'b', when: 'go', on: 'pass' }] },
      b: { does: { command: 'y' }, to: [{ stage: 'end', when: 'x', if: { field: 'a.state', equals: 'x' } }, last] },
      c: { does: { command: 'z' }, to: [{ stage: 'end' }] },
      g: { does: { gate: true }, prompt: 'Who?', form: [{ id: 'who', label: 'Who', kind: 'choice', values: ['x', 'y'], required: true }], to: [{ stage: 'b', when: 'go' }] },
    } });
    expect(problem(def({ stage: 'c', when: 'asked', if: { field: 'g.who', answered: true } }))).toContain('"g: Who" not answered, none of its ways is open');
    expect(problem(def({ stage: 'c', when: 'else' }))).toBe('');
  });
  it('is not there yet when the stage itself picks its way', () => {
    expect(refused([store({ read: ['state'] })], { to: [{ stage: 'fix', when: 'x', on: 'pass', if: { field: 'build.state', equals: 'x' } }, { stage: 'end', when: 'y' }] })).toContain('its way is already picked');
  });
});
