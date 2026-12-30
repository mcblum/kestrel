// What a stage hands over, a command's environment and a failure way's condition in the workflow's screens: shown as
// text wherever a stage's parts are listed, and kept by every control of the stage editor, whatever it is used for.
// Losing one on an unrelated edit would be data loss, so each control the editor draws is operated here.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { draftOf, parseWorkflow, STORED, workflowText, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';
import type { WorkflowSummary } from '@kestrel/factories';
import { insertStage, removeStage } from '../src/factories/workflowEdits.ts';
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});
const vite = await createServer({
  configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, css: { postcss: { plugins: [] } },
});
after(() => vite.close());
const { WorkflowStageEditor } = await vite.ssrLoadModule('/src/factories/WorkflowStageEditor.tsx');
const { FlowTab } = await vite.ssrLoadModule('/src/factories/FlowTab.tsx');
const { StagePage } = await vite.ssrLoadModule('/src/factories/StagePage.tsx');

const parsed = parseWorkflow({
  name: 'Release', project: 'all', start: 'check', stages: {
    check: {
      name: 'Check the build', does: { role: 'build' }, prompt: 'Check it.', outputs: [{ id: 'blocked', label: 'Blocked', kind: 'toggle' }, { id: 'version', label: 'Version', kind: 'text' }],
      to: [{ stage: 'tell', when: 'Blocked', if: { field: 'check.blocked', on: true } }, { stage: 'ship', when: 'Clear' }],
    },
    ship: {
      name: 'Ship it', does: { command: './release "$VERSION"' }, env: { VERSION: '{{check.version}}' }, outputs: [{ id: 'busy', label: 'Store busy', kind: 'toggle' }],
      to: [{ stage: 'end', on: 'pass', when: 'Shipped' }, { stage: 'tell', on: 'fail', when: 'Was blocked', if: { field: 'check.blocked', on: true } }, { stage: 'check', on: 'fail', when: 'Look again' }],
    },
    tell: { name: 'Tell the testers', does: { role: 'build' }, prompt: 'Tell them.', to: [{ stage: 'end' }] },
  },
}, { roles: BUILT_IN_ROLES, agents: [] });
assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
const def = parsed.workflow;
const workflow = { id: 'w1', factory: 'f1', version: 1, def, lately: { waits: {}, failures: {} } } as unknown as WorkflowSummary;

interface Control { label: string; value: unknown; set: (value: unknown) => void }
/** The controls the editor draws for a stage, with what each hands back; `update` gets what a use of one makes. */
function controlsOf(id: string, update: (stage: WorkflowStage) => void): { controls: Control[]; html: string } {
  const controls: Control[] = [];
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement(node)) return;
    const props = node.props as { label?: string; value?: unknown; set?: Control['set']; children?: ReactNode; onClick?: () => void };
    if (props.set) controls.push({ label: props.label ?? 'fields', value: props.value, set: props.set });
    else if (props.onClick && typeof props.children === 'string' && !/^Remove/.test(props.children)) controls.push({ label: props.children, value: undefined, set: props.onClick });
    walk(props.children);
  };
  const Probe = () => {
    const tree = WorkflowStageEditor({ workflow, def, id, update, remove: () => {} }) as ReactNode;
    walk(tree);
    return tree;
  };
  return { html: renderToStaticMarkup(createElement(Probe)), controls };
}

for (const id of ['check', 'ship']) {
  test(`every control of the editor keeps what ${id} hands over, its env and its failure ways' conditions`, () => {
    const before = def.stages[id]!;
    const updates: WorkflowStage[] = [];
    const { controls } = controlsOf(id, stage => updates.push(stage));
    assert.ok(controls.length >= 10, `found ${controls.map(control => control.label).join(', ')}`);
    for (const control of controls) {
      // A condition's own editor changes that condition; every other control is used with the value it shows.
      if (/condition/i.test(control.label)) continue;
      const count = updates.length;
      control.set(control.value);
      assert.equal(updates.length, count + 1, control.label);
      const next = updates.at(-1)!;
      assert.deepEqual(next.outputs, before.outputs, control.label);
      assert.deepEqual(next.env, before.env, control.label);
      assert.deepEqual(next.to.slice(0, before.to.length).map(way => way.if), before.to.map(way => way.if), control.label);
    }
    const name = controls.find(control => control.label === 'Stage name')!;
    name.set('Renamed');
    const saved = parseWorkflow(workflowText({ ...def, stages: { ...def.stages, [id]: updates.at(-1)! } }), { roles: BUILT_IN_ROLES, agents: [] });
    assert.ok(saved.ok, saved.ok ? '' : saved.problem);
    assert.deepEqual(saved.workflow.stages[id], { ...before, name: 'Renamed' });
  });
}

test('adding and removing another stage keeps them, and so does sending a conditioned failure way elsewhere', () => {
  const inserted = insertStage(def, 'ship', 1, 'wait', { ...def.stages.tell!, name: 'Wait' });
  assert.deepEqual(inserted.stages.ship, { ...def.stages.ship, to: def.stages.ship!.to.map((way, i) => i === 1 ? { ...way, stage: 'wait' } : way) });
  assert.deepEqual(removeStage(inserted, 'tell').stages.ship, inserted.stages.ship);
  const updates: WorkflowStage[] = [];
  controlsOf('ship', stage => updates.push(stage)).controls.filter(control => control.label === 'Go to')[1]!.set('check');
  assert.deepEqual(updates[0]!.to[1], { ...def.stages.ship!.to[1], stage: 'check' });
});

test('an unfinished visual draft of a format 2 workflow keeps its first stage', () => {
  const text = workflowText({ ...def, stages: { ...def.stages, tell: { ...def.stages.tell!, name: '' } } });
  assert.equal(parseWorkflow(text, STORED).ok, false);
  const draft: Workflow = draftOf(JSON.parse(text));
  assert.equal(draft.start, 'check');
  assert.deepEqual(draft.stages.ship!.env, def.stages.ship!.env);
  assert.equal(workflowText(draft), text);
});

const shown = (html: string, words: string[]) => { for (const word of words) assert.ok(html.includes(word), `${word} is not shown`); };

test('the editor, the Stage flow and a stage\'s page say them as text', () => {
  const ship = ['ship.busy', 'Store busy: true or false', 'VERSION', '{{check.version}}', 'Only if &quot;Check the build: Blocked&quot; is on'];
  shown(controlsOf('ship', () => {}).html, ['Values to hand over · 1', 'ship.busy', 'value="Store busy"', 'VERSION', '{{check.version}}', 'If &quot;Check the build: Blocked&quot; is on · Conditional', '<strong>Otherwise</strong> · All other failures go to Check the build.']);
  shown(renderToStaticMarkup(createElement(StagePage, { workflow, stageId: 'ship' })), ship);
  shown(renderToStaticMarkup(createElement(StagePage, { workflow, stageId: 'check' })), ['check.version', 'Only if &quot;Check the build: Blocked&quot; is on']);
  (g.window as Record<string, unknown>).localStorage = { getItem: (key: string) => key.includes('workflow.w1.expanded') ? '["ship"]' : null, setItem() {}, removeItem() {} };
  const flow = renderToStaticMarkup(createElement(FlowTab, { workflow, def, set: () => {}, opened: '', toggle: () => {}, locked: true }));
  shown(flow, ship);
});

test('a way chosen by the stage\'s own value offers that value, and nothing else of the stage itself', () => {
  const html = controlsOf('check', () => {}).html;
  assert.match(html, /<option value="check\.blocked"[^>]*selected/);
  assert.doesNotMatch(html, /value="check\.outcome"/);
});
