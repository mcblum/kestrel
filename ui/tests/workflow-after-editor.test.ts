// The steps after a stage in the workflow's screens: shown wherever its parts are listed, and edited in the stage
// editor's After section, with the values it hands over and its failure ways beside it. Each control is operated, and what
// it makes is read by the parser that a save goes through.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { fieldScopeOf, parseWorkflow, workflowText, type AfterStep, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';
import { stageFacts, type WorkflowSummary } from '@kestrel/factories';
import { readersOf, reorderedSteps } from '../src/factories/workflowEdits.ts';
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});
g.requestAnimationFrame ??= () => 0;
const vite = await createServer({
  configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, css: { postcss: { plugins: [] } },
});
after(() => vite.close());
const { WorkflowStageEditor, failureHelp } = await vite.ssrLoadModule('/src/factories/WorkflowStageEditor.tsx');
const { AfterEditor, NEW_STEP, withAction, withWhen } = await vite.ssrLoadModule('/src/factories/AfterEditor.tsx');
const { FlowTab } = await vite.ssrLoadModule('/src/factories/FlowTab.tsx');
const { StagePage } = await vite.ssrLoadModule('/src/factories/StagePage.tsx');
const { ProposalFlow } = await vite.ssrLoadModule('/src/factories/ProposalFlow.tsx');

const known = { roles: BUILT_IN_ROLES, agents: [] };
const steps: AfterStep[] = [
  { action: 'notify', channel: '#releases', text: '{{this.summary}}', name: 'Announce progress', if: { field: 'this.news', on: true }, required: true },
  { action: 'notify', channel: '#ops', text: '{{this.name}} failed: {{this.error}}', on: 'fail' },
  { action: 'store', collection: 'stage-times', id: '{{this.key}}', write: { ended: '{{this.endedAt}}' }, on: 'always' },
];
const raw = (ship: Record<string, unknown> = {}) => ({ name: 'Release', project: 'all', start: 'check', stages: {
  check: { name: 'Check the build', does: { role: 'build' }, prompt: 'Check it.', outputs: [{ id: 'news', label: 'News to share', kind: 'toggle' }], to: [{ stage: 'ship' }] },
  ship: { name: 'Ship it', does: { command: './release' }, outputs: [{ id: 'news', label: 'News to share', kind: 'toggle' }], after: steps,
    to: [{ stage: 'end', on: 'pass', when: 'Shipped', if: { field: 'ship.news', on: true } }, { stage: 'tell', on: 'pass', when: 'Quiet' }, { stage: 'tell', on: 'fail', when: 'Broke' }], ...ship },
  tell: { name: 'Tell the testers', does: { role: 'build' }, prompt: 'Tell them about {{check.news}}.', to: [{ stage: 'end' }] },
} });
const parsed = parseWorkflow(raw(), known);
assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
const def = parsed.workflow;
const workflow = { id: 'w1', factory: 'f1', version: 1, def, lately: { waits: {}, failures: {} } } as unknown as WorkflowSummary;
const text = (markup: string): string => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const reads = (stage: WorkflowStage): string => {
  const saved = parseWorkflow(workflowText({ ...def, stages: { ...def.stages, ship: stage } }), known);
  return saved.ok ? '' : saved.problem;
};

type Props = { label?: string; value?: unknown; set?: (value: unknown) => void; children?: ReactNode; onClick?: () => void; 'aria-label'?: string };
/** Every control an element tree draws, by its label, its own components drawn into. */
function controls(node: ReactNode, into: { label: string; props: Props }[] = []): { label: string; props: Props }[] {
  if (Array.isArray(node)) node.forEach((one) => controls(one, into));
  if (!isValidElement(node)) return into;
  const props = node.props as Props;
  if (props.set && props.label) into.push({ label: props.label, props });
  else if (props.onClick) into.push({ label: props['aria-label'] ?? text(renderToStaticMarkup(createElement('i', null, props.children))), props });
  for (const [key, child] of Object.entries(props)) if (key !== 'set' && (key === 'children' || isValidElement(child))) controls(child as ReactNode, into);
  return into;
}
function drawn(render: () => ReactNode): { label: string; props: Props }[] {
  let tree: ReactNode;
  renderToStaticMarkup(createElement(() => (tree = render()) as never));
  return controls(tree);
}
const editor = (stage: WorkflowStage, update: (next: WorkflowStage) => void) => drawn(() => WorkflowStageEditor({ workflow, def: { ...def, stages: { ...def.stages, ship: stage } }, id: 'ship', update, remove: () => {} }));
const section = (stage: WorkflowStage, set: (next: AfterStep[] | undefined) => void) => {
  const all: Workflow = { ...def, stages: { ...def.stages, ship: stage } };
  return drawn(() => AfterEditor({ id: 'ship', stage, facts: stageFacts(all, 'ship').after, scope: fieldScopeOf(all), set }));
};
const use = (list: { label: string; props: Props }[], label: string) => list.find((c) => c.label === label)!.props;

test('a stage\'s steps are listed in its folded row, when it is opened, on its page and in a proposal', () => {
  const words = 'Announce progress · #releases · On success · if "News to share" is on · Required Notify #ops · On failure Store in stage-times · Always';
  const plain = (markup: string) => text(markup).replaceAll('&quot;', '"');
  const flow = (expanded: string) => {
    (g.window as Record<string, unknown>).localStorage = { getItem: (key: string) => key.includes('expanded') ? expanded : null, setItem() {}, removeItem() {} };
    return renderToStaticMarkup(createElement(FlowTab, { workflow, def, set: () => {}, opened: '', toggle: () => {}, locked: true }));
  };
  assert.ok(plain(flow('[]')).includes(`After ${words}`));
  // The whole folded row is one button, its steps inside it.
  assert.match(flow('[]'), /<button type="button" class="wf-row-toggle"(?:(?!<\/button>).)*stage-steps(?:(?!<\/button>).)*<\/button>/);
  assert.match(plain(flow('["ship"]')), /Required \{\{this\.summary\}\} Notify #ops · On failure \{\{this\.name\}\} failed/);
  assert.match(plain(renderToStaticMarkup(createElement(StagePage, { workflow, stageId: 'ship' }))), /After Announce progress · #releases/);
  assert.doesNotMatch(text(renderToStaticMarkup(createElement(StagePage, { workflow, stageId: 'check' }))), /\bAfter\b/);
  assert.match(text(renderToStaticMarkup(createElement(ProposalFlow, { text: workflowText(def), workflowId: null }))), /Ship it After: Announce progress, Notify #ops, Store in stage-times/);
});

test('Add a step makes a message for when the stage fails, which saves as it is; steps move, and the last one removed leaves none', () => {
  const made: (AfterStep[] | undefined)[] = [];
  const bare = { ...def.stages.ship!, after: undefined };
  use(section(bare, (next) => made.push(next)), 'Add a step').onClick!();
  assert.deepEqual(made[0], [NEW_STEP]);
  assert.equal(reads({ ...bare, after: made[0] }), '');
  const list = section(def.stages.ship!, (next) => made.push(next));
  use(list, 'Move Store in stage-times up').onClick!();
  assert.deepEqual(made[1], [steps[0], steps[2], steps[1]]);
  assert.equal(list.filter((c) => c.label === 'Add a step').length, 1);
  assert.equal((use(section({ ...bare, after: Array.from({ length: 8 }, () => NEW_STEP) }, () => {}), 'Add a step') as { disabled?: boolean }).disabled, true);
});

test('a step made to do something else, or to run at another time, keeps what still holds and nothing that does not', () => {
  assert.deepEqual(withWhen(steps[0], 'fail'), { action: 'notify', channel: '#releases', text: '{{this.summary}}', name: 'Announce progress', if: steps[0]!.if, on: 'fail' });
  assert.deepEqual(withWhen(withWhen(steps[0], 'always'), 'pass').text, steps[0]!.text);
  const stored = withAction({ ...steps[1]!, id: 'told', retries: 2 }, 1, 'store');
  assert.deepEqual(stored, { action: 'store', collection: '', id: '{{this.key}}', stepId: 'told', on: 'fail', retries: 2 });
  assert.equal(withAction(stored, 1, 'notify').id, 'told');
  // A store step's record id is never taken for a step's short name.
  assert.equal('id' in withAction(steps[2], 2, 'notify'), false);
});

test('a condition stays when its way is made one for a failure, and what a failed stage lacks is said', () => {
  const made: WorkflowStage[] = [];
  const outcomes = editor(def.stages.ship!, (next) => made.push(next)).filter((c) => c.label === 'Outcome');
  outcomes[0]!.props.set!('fail');
  assert.deepEqual(made[0]!.to[0], { ...def.stages.ship!.to[0], on: 'fail' });
  assert.match(reads(made[0]!), /a stage that failed handed nothing over/);
  const html = renderToStaticMarkup(createElement(WorkflowStageEditor, { workflow, def: { ...def, stages: { ...def.stages, ship: made[0]! } }, id: 'ship', update: () => {}, remove: () => {} }));
  assert.match(text(html), /This condition reads ship\.news, which this stage hands over only when it passes\. Choose an earlier value, or remove the condition\./);
  // Over an earlier value it is kept and good.
  const earlier = { ...def.stages.ship!, to: def.stages.ship!.to.map((way, i) => (i === 0 ? { ...way, if: { field: 'check.news', on: true } } : way)) } as WorkflowStage;
  editor(earlier, (next) => made.push(next)).filter((c) => c.label === 'Outcome')[0]!.props.set!('fail');
  assert.deepEqual(made[1]!.to[0], { ...earlier.to[0], on: 'fail' });
  assert.equal(reads(made[1]!), '');
});

test('several failure ways say which is taken, and only the last is for every other failure', () => {
  const way = { stage: 'tell', when: 'x', on: 'fail' as const };
  const condition = { field: 'check.news', on: true };
  assert.match(failureHelp({ ...way, if: condition }, 'Tell', false, []).text, /first matching failure route/);
  assert.match(failureHelp(way, 'Tell', false, []).text, /Add a condition/);
  assert.deepEqual(failureHelp(way, 'Tell', true, []), { strong: 'Otherwise', text: 'All other failures go to Tell.' });
  assert.match(failureHelp({ ...way, if: condition }, 'Tell', true, []).text, /takes no condition/);
});

test('who reads a value a stage hands over is named before it is changed', () => {
  assert.deepEqual(readersOf(def, 'check', 'news'), ['Tell the testers']);
  assert.deepEqual(readersOf(def, 'ship', 'news'), ['this stage’s ways out', 'this stage’s steps']);
  assert.deepEqual(readersOf(def, 'check', 'new'), []);
});

test('a condition taken away leaves a stage with outputs that still draws, and a store field called "if" is a text', () => {
  const made: WorkflowStage[] = [];
  const ship = def.stages.ship!;
  for (const clear of editor(ship, (next) => made.push(next)).filter((c) => c.label === 'Route condition (optional)' || c.label.startsWith('If '))) clear.props.set!(undefined);
  editor({ ...ship, only: { field: 'check.news', on: true } } as WorkflowStage, (next) => made.push(next)).find((c) => c.label === 'Stage condition')!.props.set!(undefined);
  made.push({ ...ship, after: [{ ...steps[0]!, if: undefined }] } as unknown as WorkflowStage);
  assert.ok(made.length >= 3);
  for (const stage of made) assert.ok(editor(stage, () => {}).length);
  const store = { action: 'store', collection: 'c', id: 'one', write: { if: '{{this.news}}', only: 'x' } } as AfterStep;
  const written = { ...ship, to: [{ stage: 'end', when: 'x' }], after: [store] } as WorkflowStage;
  assert.equal(reads({ ...written, to: ship.to }), '');
  assert.ok(editor(written, () => {}).length);
  assert.deepEqual(readersOf({ ...def, stages: { ...def.stages, ship: written } }, 'ship', 'news'), ['this stage’s steps']);
});

test('a refusal about a step is said in that step, once', () => {
  (g.window as Record<string, unknown>).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const said = (field: string, opened = 'ship') => renderToStaticMarkup(createElement(FlowTab, { workflow, def, set: () => {}, opened, toggle: () => {}, locked: false, problem: 'Say no.', field }));
  const inStep = said('stages.ship.after[1].if');
  assert.equal(inStep.split('Say no.').length, 2);
  assert.match(inStep, /data-step="1">(?:(?!data-step=).)*role="alert"[^>]*>Say no\./);
  // About all of them, or with the stage closed, it is said at the stage.
  for (const markup of [said('stages.ship.after'), said('stages.ship.after[1].if', '')]) {
    assert.equal(markup.split('Say no.').length, 2);
    assert.match(markup, /Say no\.<\/p><\/article>/);
  }
});

test('steps moved or removed are still read as themselves, by conditions and by texts', () => {
  const say = (name: string, more: Partial<AfterStep> = {}): AfterStep => ({ action: 'notify', channel: 'Kestrel', text: name, name, on: 'always', ...more });
  const reader = say('C', { text: 'A {{ this.after-1 }}, B {{this.after-2}}', if: { any: [{ field: 'this.after-1', equals: 'failed' }, { not: { field: 'this.after-2', equals: 'passed' } }] } });
  const bare = { ...def.stages.ship!, outputs: undefined, to: [{ stage: 'tell', when: 'x' }] } as WorkflowStage;
  const press = (after: AfterStep[], label: string): AfterStep[] => {
    let next: AfterStep[] = [];
    use(section({ ...bare, after }, (made) => (next = made ?? [])), label).onClick!();
    return next;
  };
  const swapped = press([say('A'), say('B'), reader], 'Move B up');
  assert.deepEqual(swapped, [say('B', { id: 'b' }), say('A', { id: 'a' }),
    { ...reader, text: 'A {{ this.a }}, B {{this.b}}', if: { any: [{ field: 'this.a', equals: 'failed' }, { not: { field: 'this.b', equals: 'passed' } }] } }]);
  assert.equal(reads({ ...bare, after: swapped }), '');
  // Moved once more they keep their names, and one that nothing reads is given none.
  assert.deepEqual(press(swapped, 'Move A up'), [swapped[1], swapped[0], swapped[2]]);
  assert.deepEqual(press([say('A'), say('B')], 'Move B up'), [say('B'), say('A')]);

  // A store step's name is its stepId, its record's id a text; a name already there is not given twice.
  const kept = { action: 'store', collection: 'c', id: 'one', write: { a: '1' }, on: 'always', name: 'S' } as AfterStep;
  const key = { ...kept, name: 'T', id: 'x-{{this.after-1}}', write: { was: '{{this.after-1}}' } } as AfterStep;
  const stored = press([kept, say('B', { id: 's' }), key], 'Move S down');
  assert.deepEqual(stored, [say('B', { id: 's' }), { ...kept, stepId: 's-2' }, { ...key, id: 'x-{{this.s-2}}', write: { was: '{{this.s-2}}' } }]);
  assert.equal(reads({ ...bare, after: stored }), '');

  // Without A, what read it is refused by name, and B stays B.
  const without = reorderedSteps({ ...bare, after: [say('A'), say('B'), reader] }, [1, 2]);
  assert.equal(without[0]!.id, 'b');
  assert.equal(without[1]!.text, 'A {{ this.removed-a }}, B {{this.b}}');
  assert.match(reads({ ...bare, after: without }), /there is nothing called "this\.removed-a" here/);
  // Also when it was named as a place is.
  const placed = reorderedSteps({ ...bare, after: [say('A', { id: 'after-1' }), say('B'), say('C', { text: '{{this.after-1}}' })] }, [1, 2]);
  assert.match(reads({ ...bare, after: placed }), /nothing called "this\.removed-a"/);
  // The name given is never one `this` has, one a place has, or none at all.
  for (const [name, id] of [['Summary', 'summary-2'], ['Outcome', 'outcome-2'], ['After 3', 'step'], ['通知', 'step'], ['1. Tell #ops about the whole of the release today', 'tell-ops-about-the-whole-of']] as const) {
    const moved = reorderedSteps({ ...bare, after: [say(name), say('B'), say('C', { text: '{{this.after-1}}' })] }, [1, 0, 2]);
    assert.deepEqual([moved[1]!.id, moved[2]!.text], [id, `{{this.${id}}}`]);
    assert.equal(reads({ ...bare, after: moved }), '');
  }
  // Taking out the last one leaves the rest as they were.
  assert.deepEqual(reorderedSteps({ ...bare, after: [say('A'), say('B', { text: '{{this.after-1}}' }), say('D')] }, [0, 1]), [say('A'), say('B', { text: '{{this.after-1}}' })]);
});
