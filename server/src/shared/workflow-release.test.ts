// Release lines in workflows (release-lines-plan.md, B.5): open-request and open-draft take a base; backport and
// cut-release are action stages. Read by the one parser, refused with the field named, and written back the same.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow, workflowText, type WorkflowKnown } from '@kestrel/agent-contract/workflows';
import { leavesComputer } from '@kestrel/agent-contract/workflows';
import { leadBaseOf, resolveRequestBase, RELEASE_ACTION_WORDS } from '@kestrel/agent-contract/workflows';

const known: WorkflowKnown = { roles: BUILT_IN_ROLES, agents: [] };

/** build → open → (merge) → the stage under test → end. */
const flow = (does: Record<string, unknown>, merge = true) => ({
  name: 'Release',
  start: 'build',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'open' }] },
    // The run's own open stage names the same base as an open stage under test, as every open stage must.
    open: { does: { action: 'open-request', ...(typeof does.base === 'string' ? { base: does.base } : {}) }, to: [{ stage: merge ? 'merge' : 'step' }] },
    ...(merge ? { merge: { does: { action: 'wait-for-merge' }, to: [{ stage: 'step' }] } } : {}),
    step: { does, to: [{ stage: 'end' }] },
  },
});
const problemOf = (raw: unknown): string | null => {
  const parsed = parseWorkflow(raw, known);
  return parsed.ok ? null : parsed.problem;
};

describe('the release parameters in a definition', () => {
  it('reads each form and writes it back the same', () => {
    for (const does of [
      { action: 'open-request', base: 'develop' },
      { action: 'open-draft', base: 'line:newest' },
      { action: 'open-request', base: 'line:{{options.line}}' },
      { action: 'open-request', base: 'stable-2-1' },
      { action: 'backport', to: 'newest' },
      { action: 'backport', to: 'all-supported', bump: 'patch' },
      { action: 'backport', to: 'stable-2-1', bump: 'none' },
      { action: 'cut-release', line: 'newest', bump: 'patch' },
      { action: 'cut-release', line: 'develop', bump: 'prerelease' },
      { action: 'cut-release', line: 'stable-2-1', bump: 'minor' },
    ]) {
      const parsed = parseWorkflow(flow(does), known);
      expect(parsed.ok, JSON.stringify(does) + (parsed.ok ? '' : parsed.problem)).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.workflow.stages.step!.does).toEqual(does);
      const again = parseWorkflow(workflowText(parsed.workflow), known);
      expect(again.ok && again.workflow.stages.step!.does).toEqual(does);
    }
  });

  it('refuses a base, target, line or bump it cannot use, naming the field', () => {
    expect(problemOf(flow({ action: 'open-request', base: 'line:' }))).toMatch(/stages\.(open|step)\.does\.base/);
    expect(problemOf(flow({ action: 'open-request', base: 'bad name' }))).toMatch(/stages\.(open|step)\.does\.base/);
    expect(problemOf(flow({ action: 'open-request', base: 'line:{{run.id}}' }))).toMatch(/stages\.(open|step)\.does\.base.*options/);
    expect(problemOf(flow({ action: 'backport', to: 'oldest' }))).toBeNull();
    expect(problemOf(flow({ action: 'backport', to: 'bad name' }))).toMatch(/stages\.step\.does\.to/);
    expect(problemOf(flow({ action: 'backport', to: 'newest', bump: 'minor' }))).toMatch(/stages\.step\.does\.bump/);
    expect(problemOf(flow({ action: 'cut-release', line: 'newest', bump: 'major' }))).toMatch(/stages\.step\.does\.bump/);
    expect(problemOf(flow({ action: 'cut-release', bump: 'patch' }))).toMatch(/stages\.step\.does\.line/);
    expect(problemOf(flow({ action: 'backport' }))).toMatch(/stages\.step\.does\.to/);
    expect(problemOf(flow({ action: 'open-request', base: 'develop', extra: 1 }))).toMatch(/stages\.step\.does\.extra/);
  });

  it('refuses a backport no merge stage comes before, at save', () => {
    expect(problemOf(flow({ action: 'backport', to: 'newest' }, false))).toMatch(/stages\.step.*wait-for-merge or merge-when-green/);
  });

  it('counts both new actions as leaving the computer', () => {
    expect(leavesComputer({ does: { action: 'backport', to: 'newest' } as never })).toBe(true);
    expect(leavesComputer({ does: { action: 'cut-release', line: 'newest', bump: 'patch' } as never })).toBe(true);
  });

  it('tells an agent the new forms', () => {
    expect(RELEASE_ACTION_WORDS).toMatch(/line:newest/);
    expect(RELEASE_ACTION_WORDS).toMatch(/backport/);
    expect(RELEASE_ACTION_WORDS).toMatch(/cut-release/);
  });
});

describe('resolveRequestBase', () => {
  const lines = { develop: 'trunk', lines: ['stable-2-1', 'stable-2-0'], isLine: (b: string) => /^stable-\d+-\d+$/.test(b) };

  it('resolves each form against the project\'s lines and the run\'s answers', () => {
    expect(resolveRequestBase('develop', lines, {})).toEqual({ ok: true, value: 'trunk' });
    expect(resolveRequestBase('line:newest', lines, {})).toEqual({ ok: true, value: 'stable-2-1' });
    expect(resolveRequestBase('line:{{options.line}}', lines, { line: 'stable-2-0' })).toEqual({ ok: true, value: 'stable-2-0' });
    expect(resolveRequestBase('stable-2-0', lines, {})).toEqual({ ok: true, value: 'stable-2-0' });
    expect(resolveRequestBase('trunk', lines, {})).toEqual({ ok: true, value: 'trunk' });
  });

  it('refuses a base that is neither a line nor the develop branch, or a line the project lacks, at run', () => {
    expect(resolveRequestBase('feature/x', lines, {})).toMatchObject({ ok: false, reason: expect.stringMatching(/feature\/x.*not a release line/) });
    expect(resolveRequestBase('line:{{options.line}}', lines, { line: 'stable-9-9' })).toMatchObject({ ok: false, reason: expect.stringMatching(/stable-9-9/) });
    expect(resolveRequestBase('line:newest', { ...lines, lines: [] }, {})).toMatchObject({ ok: false, reason: expect.stringMatching(/no release line/) });
  });
});

describe('leadBaseOf', () => {
  it('is the base of the first open stage the run reaches, else none', () => {
    const parsed = parseWorkflow(flow({ action: 'cut-release', line: 'newest', bump: 'patch' }), known);
    expect(parsed.ok && leadBaseOf(parsed.workflow)).toBeNull();
    const withBase = { ...flow({ action: 'backport', to: 'newest' }), stages: { ...flow({ action: 'backport', to: 'newest' }).stages, open: { does: { action: 'open-draft', base: 'line:newest' }, to: [{ stage: 'merge' }] } } };
    const read = parseWorkflow(withBase, known);
    expect(read.ok && leadBaseOf(read.workflow)).toBe('line:newest');
  });
});

describe('open stages that disagree on a base (review round 1, finding 6)', () => {
  const twoWays = (draftBase: string | undefined) => ({
    name: 'Ways',
    start: 'build',
    stages: {
      build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'open', on: 'pass', when: 'It is built.' }, { stage: 'draft', on: 'fail', when: 'It could not be built.' }] },
      open: { does: { action: 'open-request', base: 'line:newest' }, to: [{ stage: 'end' }] },
      draft: { does: { action: 'open-draft', ...(draftBase ? { base: draftBase } : {}) }, to: [{ stage: 'end' }] },
    },
  });

  it('refuses at save when another way opens against another base, or none, naming the stage', () => {
    expect(problemOf(twoWays('develop'))).toMatch(/stages\.draft\.does\.base: every open-request and open-draft stage must name the same base/);
    expect(problemOf(twoWays(undefined))).toMatch(/stages\.draft\.does\.base/);
  });

  it('takes ways that agree', () => {
    expect(problemOf(twoWays('line:newest'))).toBeNull();
  });
});
