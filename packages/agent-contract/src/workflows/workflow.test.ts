import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { exitTo, WORKFLOW_ACTIONS, WORKFLOW_STAGES_MAX, workflowProblem, workflowText, parseWorkflow, type Workflow, type WorkflowKnown } from './workflow.ts';

const known: WorkflowKnown = { roles: [...BUILT_IN_ROLES, { id: 'r-qa', name: 'QA', kind: 'verify', about: '' }], agents: [{ id: 'ag1', name: 'Coastal QA' }] };
// Token-shaped strings are built in two pieces so the file itself holds none.
const TOKEN = `glpat-${'ABCDEFGHIJK'.repeat(2)}`;

/** Build, test, review, with review able to send it back to build: the loop the brief asks for. */
const doc = (): Record<string, any> => ({
  name: 'Fix a bug',
  project: 'example.com/team/app',
  on: ['Mac mini'],
  inputs: [{ kind: 'session' }],
  start: 'build',
  stages: {
    build: { does: { role: 'Build' }, prompt: 'Fix it.', to: [{ stage: 'tests', when: '' }] },
    tests: { does: { command: 'pnpm test' }, to: [{ stage: 'review', when: 'Tests pass', on: 'pass' }, { stage: 'build', when: 'Tests fail', on: 'fail' }] },
    review: {
      does: { role: 'review' },
      prompt: 'Review it.',
      to: [
        { stage: 'build', when: 'There is something to fix.' },
        { stage: 'ship', when: 'It is good.' },
      ],
    },
    ship: { does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'end', when: 'Yes' }, { stage: 'build', when: 'Not yet' }] },
  },
  limits: { stages: 12, minutes: 120 },
});

const problem = (mutate: (d: Record<string, any>) => void): string | null => {
  const d = doc();
  mutate(d);
  return workflowProblem(d, known);
};

describe('parseWorkflow', () => {
  it('reads a definition with a loop, a command, a gate and a role by name, into its canonical shape', () => {
    const parsed = parseWorkflow(doc(), known);
    expect(parsed.ok).toBe(true);
    const f = (parsed as { workflow: Workflow }).workflow;
    expect(f.stages.build!.does).toEqual({ role: 'build' });
    expect(f.stages.review!.does).toEqual({ role: 'review' });
    expect(f.stages.build!).toMatchObject({ name: 'build', same: null, retries: 1, timeoutMinutes: 60 });
    expect(f.stages.tests!.timeoutMinutes).toBe(10);
    expect(f.stages.ship!.retries).toBe(0);
    expect(f.limits).toEqual({ stages: 12, minutes: 120 });
    expect((parsed as { legacyInputs: unknown }).legacyInputs).toEqual([]);
  });

  it('reads the JSON text of a definition too, and fills the defaults', () => {
    const parsed = parseWorkflow(JSON.stringify({ name: 'One', stages: { a: { does: { role: 'build' }, prompt: 'Do it.', to: [{ stage: 'end' }] } } }), known);
    expect(parsed).toMatchObject({ ok: true, workflow: { project: 'all', on: [], start: 'a', limits: { stages: 20, minutes: 480 } } });
  });

  it('takes an agent by name and keeps its id, and a role the user added', () => {
    const parsed = parseWorkflow({ name: 'Q', stages: { a: { does: { agent: 'coastal qa' }, prompt: 'Try it.', to: [{ stage: 'b' }] }, b: { does: { role: 'QA' }, prompt: 'Again.', to: [{ stage: 'end' }] } } }, known);
    expect(parsed.ok && parsed.workflow.stages.a!.does).toEqual({ agent: 'ag1' });
    expect(parsed.ok && parsed.workflow.stages.b!.does).toEqual({ role: 'r-qa' });
  });

  it('accepts every action in the closed list', () => {
    // The pre-made steps take their parameters, and those that send their prompt need one (workflow-steps.test.ts).
    const params: Record<string, Record<string, unknown>> = { notify: { channel: 'Kestrel' }, 'propose-ticket-move': { to: 'in-review' }, 'create-ticket': { source: 'jira', in: 'P', title: 'T' }, 'request-label': { label: 'qa' }, wait: { minutes: 5 }, store: { collection: 'c', id: 'i', read: ['n'] }, followup: { key: 'k', title: 'T', collection: 'c' }, backport: { to: 'newest' }, 'cut-release': { line: 'newest', bump: 'patch' } };
    for (const action of WORKFLOW_ACTIONS) {
      // A backport ships a merged request, so a merge stage comes first (shared/workflow-release.ts).
      const merge = action === 'backport' ? { m: { does: { action: 'wait-for-merge' }, to: [{ stage: 'a' }] } } : {};
      expect(workflowProblem({ name: 'A', ...(action === 'backport' ? { start: 'm' } : {}), stages: { ...merge, a: { does: { action, ...params[action] }, prompt: 'Text.', to: [{ stage: 'end' }] } } }, known), action).toBeNull();
    }
  });

  it('keeps which stage a stage is drawn as part of, and refuses one that names no stage', () => {
    const def = (partOf: string) => ({ name: 'P', stages: { a: { does: { action: 'watch-ci' }, to: [{ stage: 'b' }] }, b: { does: { action: 'merge-when-green' }, partOf, to: [{ stage: 'end' }] } } });
    const parsed = parseWorkflow(def('a'), known);
    expect(parsed.ok && parsed.workflow.stages.b!.partOf).toBe('a');
    expect(parsed.ok && workflowText(parsed.workflow)).toContain('"partOf": "a"');
    expect(workflowProblem(def('x'), known)).toBe('stages.b.partOf: there is no stage "x".');
    expect(workflowProblem(def('b'), known)).toBe('stages.b.partOf: a stage cannot be part of itself.');
  });

  it('allows a stage to carry on in an earlier session stage', () => {
    expect(problem((d) => (d.stages.review.same = 'build'))).toBeNull();
  });
});

describe('workflowProblem names the place it is about', () => {
  it.each([
    ['a to that names no stage', (d: any) => (d.stages.build.to = [{ stage: 'nowhere' }]), 'stages.build.to[0].stage: there is no stage "nowhere"'],
    ['an unreachable stage', (d: any) => (d.stages.extra = { does: { role: 'build' }, prompt: 'x', to: [{ stage: 'end' }] }), 'stages.extra: no stage leads here'],
    ['a stage with no way to the end', (d: any) => (d.stages.ship.to = [{ stage: 'build', when: 'Again' }]), 'there is no way from this stage to the end'],
    ['a gate with no choices', (d: any) => (d.stages.ship.to = []), 'stages.ship.to: a gate needs at least one choice'],
    ['an unknown action', (d: any) => (d.stages.tests.does = { action: 'deploy' }), 'stages.tests.does.action: there is no action "deploy"'],
    ['an unknown role', (d: any) => (d.stages.build.does = { role: 'Painter' }), 'stages.build.does.role: there is no role "Painter"'],
    ['an unknown agent', (d: any) => (d.stages.build.does = { agent: 'Nobody' }), 'stages.build.does.agent: there is no agent "Nobody"'],
    ['text with a key shape', (d: any) => (d.stages.tests.does = { command: `curl -H "PRIVATE-TOKEN: ${TOKEN}" x` }), 'stages.tests.does.command: it looks like it holds a secret'],
    ['an input, which is the factory\'s now', (d: any) => (d.inputs = [{ kind: 'email' }]), 'inputs[0]: what starts work belongs to the factory now'],
    ['two things done at once', (d: any) => (d.stages.build.does = { role: 'build', command: 'x' }), 'stages.build.does: a stage does exactly one'],
    ['a missing prompt on a session stage', (d: any) => delete d.stages.build.prompt, 'stages.build.prompt: it is missing'],
    ['a missing when among several choices', (d: any) => (d.stages.review.to[1].when = ''), 'stages.review.to[1].when: it is missing'],
    ['on for a gate', (d: any) => (d.stages.ship.to[0].on = 'pass'), 'stages.ship.to[0].on: a gate is answered'],
    ['same on a command', (d: any) => (d.stages.tests.same = 'build'), 'stages.tests.same: only a role or agent stage'],
    ['same naming a gate', (d: any) => (d.stages.review.same = 'ship'), '"ship" is not a role or agent stage'],
    ['same naming itself', (d: any) => (d.stages.review.same = 'review'), 'cannot carry on in its own session'],
    ['retries out of range', (d: any) => (d.stages.build.retries = 9), 'stages.build.retries: a whole number from 0 to 5'],
    ['a start that is no stage', (d: any) => (d.start = 'deploy'), 'start: there is no stage "deploy"'],
    ['a stage id that is "end"', (d: any) => (d.stages.end = { does: { gate: true }, prompt: 'x', to: [{ stage: 'end', when: 'ok' }] }), 'stages.end: a stage\'s id'],
    ['limits out of range', (d: any) => (d.limits.stages = 0), 'limits.stages: a whole number'],
    ['no name', (d: any) => delete d.name, 'name: it is missing'],
    ['a computer named twice', (d: any) => (d.on = ['A', 'A']), 'on: a computer is named twice'],
    ['secrets on a session stage', (d: any) => (d.stages.build.secrets = { API_KEY: 'Groq' }), 'stages.build.secrets: only a command stage'],
    ['a secret into a variable the shell uses', (d: any) => (d.stages.tests.secrets = { PATH: 'Groq' }), 'stages.tests.secrets.PATH: "PATH" is used by'],
    ['a secret into one of Kestrel\'s variables', (d: any) => (d.stages.tests.secrets = { KESTREL_RUN_ID: 'Groq' }), 'is used by the command\'s shell or by Kestrel'],
    ['a secret into a name that is no variable', (d: any) => (d.stages.tests.secrets = { 'api-key': 'Groq' }), 'is not an environment variable name'],
    ['a secret\'s value where its key goes', (d: any) => (d.stages.tests.secrets = { API_KEY: TOKEN }), 'looks like a key or token itself'],
    ['a secret key that is no text', (d: any) => (d.stages.tests.secrets = { API_KEY: 3 }), 'name the Vault secret key as text'],
  ])('refuses %s', (_what, mutate, words) => {
    expect(problem(mutate)).toContain(words);
  });

  it('refuses JSON it cannot read', () => {
    expect(workflowProblem('{ name: ', known)).toMatch(/^the definition: it is not JSON/);
  });

  it(`refuses more than ${WORKFLOW_STAGES_MAX} stages`, () => {
    const stages = Object.fromEntries(Array.from({ length: WORKFLOW_STAGES_MAX + 1 }, (_, i) => [`s${i}`, { does: { role: 'build' }, prompt: 'x', to: [{ stage: i === WORKFLOW_STAGES_MAX ? 'end' : `s${i + 1}` }] }]));
    expect(workflowProblem({ name: 'Long', stages }, known)).toContain(`stages: at most ${WORKFLOW_STAGES_MAX} stages`);
  });
});

describe('Vault secrets on a command stage', () => {
  it('keeps the names it is given, in the canonical text, and never a value', () => {
    const d = doc();
    d.stages.tests.secrets = { PROVIDER_GROQ_KEY: 'Groq API key', SECOND: 'Other' };
    const parsed = parseWorkflow(d, known);
    expect(parsed.ok && parsed.workflow.stages.tests!.secrets).toEqual({ PROVIDER_GROQ_KEY: 'Groq API key', SECOND: 'Other' });
    const text = parsed.ok ? workflowText(parsed.workflow) : '';
    expect(text).toContain('"PROVIDER_GROQ_KEY": "Groq API key"');
    const again = parseWorkflow(text, known);
    expect(again.ok && workflowText(again.workflow)).toBe(text);
  });

  it('leaves an empty set out', () => {
    const d = doc();
    d.stages.tests.secrets = {};
    const parsed = parseWorkflow(d, known);
    expect(parsed.ok && 'secrets' in parsed.workflow.stages.tests!).toBe(false);
  });
});

describe('workflowText', () => {
  it('is the same text for the same workflow however it was written, and reads back to itself', () => {
    const a = parseWorkflow(doc(), known);
    const shuffled = doc();
    shuffled.stages = { ship: shuffled.stages.ship, review: shuffled.stages.review, tests: shuffled.stages.tests, build: shuffled.stages.build };
    const b = parseWorkflow(shuffled, known);
    if (!a.ok || !b.ok) throw new Error('expected both to parse');
    expect(workflowText(a.workflow)).toBe(workflowText(b.workflow));
    expect(Object.keys(a.workflow.stages)).toEqual(['build', 'tests', 'review', 'ship']);
    const again = parseWorkflow(workflowText(a.workflow), known);
    expect(again.ok && workflowText(again.workflow)).toBe(workflowText(a.workflow));
  });
});

describe('exitTo', () => {
  it('takes the marked way for a pass or a failure, an unmarked one for a pass, and none for an unmarked failure', () => {
    expect(exitTo({ to: [{ stage: 'a', when: '', on: 'fail' }, { stage: 'b', when: '' }] }, true)?.stage).toBe('b');
    expect(exitTo({ to: [{ stage: 'a', when: '', on: 'fail' }, { stage: 'b', when: '' }] }, false)?.stage).toBe('a');
    expect(exitTo({ to: [{ stage: 'b', when: '' }] }, false)).toBeNull();
  });
});

it('reports the path independently of the message when a way names a missing stage', () => {
  const input = doc();
  delete input.inputs;
  input.stages.tests.to[0].stage = 'missing';
  const result = parseWorkflow(input, known);
  expect(result).toMatchObject({ ok: false, path: 'stages.tests.to[0].stage' });
  expect(workflowProblem(input, known)).toContain('there is no stage "missing"');
});
