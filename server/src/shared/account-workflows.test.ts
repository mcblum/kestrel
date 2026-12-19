import { describe, expect, it } from 'vitest';
import { NO_FIELDS } from '@kestrel/agent-contract/shared/arrangement';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { arrivingWorkflows, bookWithWorkflow, bookWithoutWorkflow, workflowsOf, workflowOf, WORKFLOW_VERSIONS_KEPT, keptWorkflows, travellingWorkflows } from './account-workflows.ts';

const TOKEN = `glpat-${'ABCDEFGHIJK'.repeat(2)}`;
const make = (prompt: string, project = 'all'): Workflow => {
  const parsed = parseWorkflow({ name: 'Fix', project, stages: { a: { does: { role: 'build' }, prompt, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const head = { at: 1, by: 'm1' };

describe('the workflows book', () => {
  it('saves version 1, then the next version with the one before kept, and nothing for the same text', () => {
    const one = bookWithWorkflow(NO_FIELDS, 'f1', head, make('Do it.'), 10);
    expect(workflowOf(one, 'f1')).toMatchObject({ version: 1, versions: [] });
    expect(bookWithWorkflow(one, 'f1', head, make('Do it.'), 11)).toBe(one);
    const two = bookWithWorkflow(one, 'f1', head, make('Do it well.'), 12);
    const f = workflowOf(two, 'f1')!;
    expect(f.version).toBe(2);
    expect(f.def.stages.a!.prompt).toBe('Do it well.');
    expect(f.versions.map((v) => [v.version, v.workflow.stages.a!.prompt])).toEqual([[1, 'Do it.']]);
  });

  it(`keeps the last ${WORKFLOW_VERSIONS_KEPT} earlier versions`, () => {
    let book = NO_FIELDS;
    for (let i = 1; i <= WORKFLOW_VERSIONS_KEPT + 5; i++) book = bookWithWorkflow(book, 'f1', head, make(`Step ${i}.`), i);
    const f = workflowOf(book, 'f1')!;
    expect(f.version).toBe(WORKFLOW_VERSIONS_KEPT + 5);
    expect(f.versions).toHaveLength(WORKFLOW_VERSIONS_KEPT);
    expect(f.versions[0]!.version).toBe(WORKFLOW_VERSIONS_KEPT + 4);
    expect(Object.keys(book).filter((k) => k.includes('|v|'))).toHaveLength(WORKFLOW_VERSIONS_KEPT);
  });

  it('deletes to a tombstone, which keptWorkflows keeps', () => {
    const book = bookWithoutWorkflow(bookWithWorkflow(NO_FIELDS, 'f1', head, make('Do it.'), 1), 'f1', 2);
    expect(workflowsOf(book)).toEqual([]);
    expect(keptWorkflows(book)).toEqual({ 'xh|f1': [2, null] });
  });

  it('keeps one for a project kept off on this computer, marked withdrawn, and never reads one with a key shape', () => {
    const privacy = { keptOff: ['example.com/private'], me: 'm1' };
    let book = bookWithWorkflow(NO_FIELDS, 'open', head, make('Do it.'), 1);
    book = bookWithWorkflow(book, 'off', head, make('Do it.', 'example.com/private'), 1);
    // A key shape cannot be saved (parseWorkflow refuses it); one written some other way is never read, so never sent.
    book = { ...book, 'xh|key': [1, { at: 1, by: 'm1' }], 'x|key|def': [1, { version: 1, text: JSON.stringify({ name: `Use ${TOKEN}`, stages: { a: { does: { gate: true }, prompt: 'x', to: [{ stage: 'end', when: 'ok' }] } } }) }] };
    const kept = keptWorkflows(book, privacy, 5);
    expect(kept['xw|off']?.[1]).toBe('m1');
    expect(kept['x|key|def']).toBeUndefined();
    const out = travellingWorkflows(kept, privacy);
    expect(workflowsOf(out).map((f) => f.id)).toEqual(['open']);
    expect(out['xw|off']?.[1]).toBe('m1');
    // Another computer drops what this one withdrew.
    expect(workflowsOf(keptWorkflows(kept, { keptOff: [], me: 'm2' })).map((f) => f.id).sort()).toEqual(['open']);
    expect(workflowsOf(arrivingWorkflows(out, { keptOff: [], me: 'm2' })).map((f) => f.id)).toEqual(['open']);
  });

  it('adopts one made before there was an account as this computer\'s', () => {
    const book = bookWithWorkflow(NO_FIELDS, 'f1', { at: 1, by: 'local' }, make('Do it.'), 1);
    expect(workflowOf(keptWorkflows(book, { keptOff: [], me: 'm9' }, 3), 'f1')!.head.by).toBe('m9');
  });
});
