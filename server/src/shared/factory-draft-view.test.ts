// What the review page shows of a draft (shared/factory-draft-view.ts): a workflow's stages in order with who does each,
// a new role named by the draft, and a change's sections added, changed and removed.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { DRAFT_EXAMPLE_WORKFLOW, draftOfArgs, type FactoryDraft } from '@kestrel/agent-contract/shared/factory-draft';
import { draftChanges, draftWorkflowView } from './factory-draft-view.ts';

const draftOf = (args: Record<string, unknown>): FactoryDraft => (draftOfArgs({ title: 'T', ...args }) as { draft: FactoryDraft }).draft;

describe("a draft's review", () => {
  it('lists a workflow\'s stages in order, with who does each and its gate', () => {
    const view = draftWorkflowView(DRAFT_EXAMPLE_WORKFLOW, BUILT_IN_ROLES, draftOf({}));
    expect(view.problem).toBeNull();
    expect(view.stages.map((s) => [s.name, s.who, s.gate])).toEqual([
      ['Reproduce', 'Build', false], ['Fix', 'Build', false], ['Review', 'Review', false], ['Approve pull request', 'You decide', true], ['Open pull request', 'Action', false], ['Watch its checks', 'Action', false],
    ]);
  });

  it("names a role the draft adds, and says why a workflow it cannot read", () => {
    const text = JSON.stringify({ name: 'Try', start: 'qa', stages: { qa: { does: { role: 'QA' }, prompt: 'Try it.', to: [{ stage: 'end' }] } } });
    expect(draftWorkflowView(text, BUILT_IN_ROLES, draftOf({ roles: [{ name: 'QA', kind: 'verify' }] })).stages[0]!.who).toBe('QA');
    const chained = JSON.stringify({
      name: 'Smoke', start: 'try', stages: {
        try: { does: { command: 'npm test' }, to: [{ stage: 'end', when: 'pass', on: 'pass' }, { stage: 'repair', when: 'fail', on: 'fail' }] },
        repair: { does: { workflow: 'Bug fix', waits: false }, to: [{ stage: 'end' }] },
      },
    });
    expect(draftWorkflowView(chained, BUILT_IN_ROLES, draftOf({})).stages).toMatchObject([
      { ways: [{ to: 'Finish', when: 'pass' }, { to: 'repair', when: 'fail' }] },
      { who: 'Workflow: Bug fix' },
    ]);
    const broken = draftWorkflowView(JSON.stringify({ name: 'Broken', start: 'x', stages: {} }), BUILT_IN_ROLES, draftOf({}));
    expect(broken).toMatchObject({ name: 'Broken', stages: [] });
    expect(broken.problem).toBeTruthy();
  });

  it("says what a change adds, changes and removes, section by section", () => {
    const target = { name: 'Shop', purpose: 'Before.', projects: ['example.org/a'], context: '', foremanInstructions: 'Route bugs.', agents: ['Builder'], workflows: ['Bug fix'], inputs: [] };
    const draft = draftOf({ projects: ['example.org/b'], foreman_instructions: 'Route bugs. Ask when unsure.', agents: [{ name: 'Builder', role: 'Build', instructions: 'Tests first.' }, { name: 'Writer', role: 'Build' }], remove_workflows: ['Bug fix'], workflows: [DRAFT_EXAMPLE_WORKFLOW] });
    const changes = draftChanges(draft, target, (k) => (k === 'example.org/b' ? 'Docs' : k));
    expect(changes.map((c) => [c.area, c.op, c.item])).toEqual([
      ['Projects', 'Add', 'Docs'], ['Projects', 'Remove', 'example.org/a'], ['Foreman', 'Change', 'Routing instructions'],
      ['Agents', 'Change', 'Builder'], ['Agents', 'Add', 'Writer'], ['Workflows', 'Change', 'Bug fix'], ['Workflows', 'Remove', 'Bug fix'],
    ]);
    expect(changes[2]).toMatchObject({ current: 'Route bugs.', proposed: 'Route bugs. Ask when unsure.' });
  });
});
