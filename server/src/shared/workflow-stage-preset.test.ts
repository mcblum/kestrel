// A role or agent stage's optional "Runs on" preset (Factories design, section 15, "A stage's Runs on preset"; the user's
// decision, 2026-12-20): one of Who does what's presets, by id (or by name where the parser knows them), only on a
// session stage, kept through the canonical text, and taken as written when the presets are not known.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, STORED, workflowText, type Workflow, type WorkflowKnown } from '@kestrel/agent-contract/shared/workflow';
import { draftOfArgs } from '@kestrel/agent-contract/shared/factory-draft';
import { NOBODY } from '@kestrel/agent-contract/shared/who-does-what';
import { draftPlan, standInIds, type DraftWorld } from './factory-draft-check.ts';

const presets = [{ id: 'p-fast', name: 'Fast Sonnet' }, { id: 'p-codex', name: 'Codex high' }];
const known: WorkflowKnown = { roles: [...BUILT_IN_ROLES], agents: [{ id: 'ag1', name: 'Coastal QA' }], presets };

const doc = (build: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Fix a bug',
  start: 'build',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Fix it.', to: [{ stage: 'qa', when: '' }], ...build },
    qa: { does: { agent: 'ag1' }, prompt: 'Try it.', to: [{ stage: 'tests', when: '' }] },
    tests: { does: { command: 'pnpm test' }, to: [{ stage: 'end', when: '' }], ...extra },
  },
});

const read = (raw: unknown, k: WorkflowKnown = known): Workflow => {
  const parsed = parseWorkflow(raw, k);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};

describe('a stage\'s Runs on preset', () => {
  it('is kept on a role stage by id, and on an agent stage by name as its id', () => {
    const f = read({ ...doc({ preset: 'p-codex' }), stages: { ...(doc({ preset: 'p-codex' }).stages as object), qa: { does: { agent: 'ag1' }, prompt: 'Try it.', preset: 'fast sonnet', to: [{ stage: 'tests', when: '' }] } } });
    expect(f.stages.build!.preset).toBe('p-codex');
    expect(f.stages.qa!.preset).toBe('p-fast');
  });

  it('goes through the canonical text and back unchanged, and workflow_read shows it', () => {
    const f = read(doc({ preset: 'p-fast' }));
    const text = workflowText(f);
    expect(JSON.parse(text).stages.build.preset).toBe('p-fast');
    const again = read(text, STORED);
    expect(again.stages.build!.preset).toBe('p-fast');
    expect(workflowText(again)).toBe(text);
  });

  it('leaves a definition without it as it was: no field, and the same text', () => {
    const f = read(doc());
    expect('preset' in f.stages.build!).toBe(false);
    expect(workflowText(f)).not.toMatch(/"preset"/);
  });

  it('is refused on a stage that is not a session, with the reason', () => {
    const parsed = parseWorkflow(doc({}, { preset: 'p-fast' }), known);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.problem).toMatch(/^stages\.tests\.preset: only a role or agent stage/);
    expect(parsed.ok ? '' : parsed.path).toBe('stages.tests.preset');
  });

  it('is refused when it names no preset, listing the presets there are', () => {
    const parsed = parseWorkflow(doc({ preset: 'nobody' }), known);
    expect(parsed.ok ? '' : parsed.problem).toMatch(/^stages\.build\.preset: there is no preset "nobody"\. The presets are: Fast Sonnet, Codex high/);
  });

  it('is refused when it is not text', () => {
    const parsed = parseWorkflow(doc({ preset: 3 }), known);
    expect(parsed.ok ? '' : parsed.problem).toMatch(/^stages\.build\.preset: write it as text/);
  });

  it('is taken as written where the presets are not known (a stored definition, another computer\'s)', () => {
    expect(read(doc({ preset: 'p-from-elsewhere' }), STORED).stages.build!.preset).toBe('p-from-elsewhere');
    expect(read(doc({ preset: 'p-from-elsewhere' }), { roles: [...BUILT_IN_ROLES], agents: [{ id: 'ag1', name: 'Coastal QA' }] }).stages.build!.preset).toBe('p-from-elsewhere');
  });

  it('is still refused on a command stage when read leniently', () => {
    expect(parseWorkflow(doc({}, { preset: 'p-fast' }), STORED).ok).toBe(false);
  });

  it('left empty or null is no preset', () => {
    expect('preset' in read(doc({ preset: '' })).stages.build!).toBe(false);
    expect('preset' in read(doc({ preset: null })).stages.build!).toBe(false);
  });
});

describe('a factory draft\'s workflow with a Runs on preset', () => {
  const world: DraftWorld = { factories: [], roles: BUILT_IN_ROLES, agents: [], workflows: [], builtInNames: [], inputs: [], known: ['example.org/a'], who: { ...NOBODY, presets: [{ id: 'p-fast', name: 'Fast Sonnet', agent: 'claude', model: 'claude-sonnet-5-5', effort: '', fast: false }] } };
  const plan = (preset: string) => {
    const read = draftOfArgs({ title: 'T', name: 'Ops', projects: ['example.org/a'], workflows: [JSON.stringify({ name: 'Builds', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build.', preset, to: [{ stage: 'end' }] } } })] });
    if (!read.ok) throw new Error(read.problem);
    return draftPlan(read.draft, null, world, standInIds(), 1);
  };

  it('keeps it, by id, when it names one of Who does what\'s presets', () => {
    const made = plan('Fast Sonnet');
    expect(made.ok).toBe(true);
    if (made.ok) expect(made.plan.workflows[0]!.def.stages.build!.preset).toBe('p-fast');
  });

  it('refuses one Who does what does not have', () => {
    const made = plan('nobody');
    expect(made.ok ? '' : made.problem).toContain('stages.build.preset: there is no preset "nobody"');
  });
});
