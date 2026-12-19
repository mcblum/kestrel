// Start a workflow as Design drew it (design/workflow-start; RouteForm.tsx, RunStartParts.tsx, firstStage.ts): the strip
// says what the first stage does, read from the definition and the answers so far; a run starts with no prompt; and the
// folded Initial prompt row stays as the user left it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act } from 'react';
import type { Workflow } from '@kestrel/agent-contract/shared/workflow';
import { nextStageOf } from '@kestrel/server/workflow-gates';
import { actionLabel } from '@kestrel/server/request-actions';
import { withDesktopDOM } from './desktop-dom.ts';

const g = globalThis as Record<string, unknown>;
// The module reads the store, which wants a page; a quiet one with no server to dial is enough.
g.window ??= { location: { hash: '' }, addEventListener() {}, removeEventListener() {} };

const { firstStageOf } = await import('../src/factories/firstStage.ts');

const ctx = {
  roles: [{ id: 'build', name: 'Build', kind: 'build' }] as never,
  agents: [{ id: 'a1', def: { name: 'Kestrel Orchestrator' } }] as never,
  workflows: [{ id: 'triage', def: { name: 'Triage' } }],
  factories: [{ id: 'infra', name: 'Infrastructure' }],
  computers: [{ id: 'm1', name: 'Mac Mini' }, { id: 'm2', name: 'Studio desktop' }],
  here: 'm2',
};

function def(stages: Record<string, unknown>, over: Partial<Workflow> = {}): Workflow {
  const filled = Object.fromEntries(Object.entries(stages).map(([id, s]) => [id, { name: id, prompt: '', to: [], ...(s as object) }]));
  return { name: 'W', project: 'all', on: [], start: Object.keys(stages)[0]!, stages: filled, limits: { stages: 20, minutes: 60 }, ...over } as unknown as Workflow;
}

test('a command says it runs a shell command, and on which computer', () => {
  assert.deepEqual(firstStageOf(def({ check: { does: { command: 'pnpm test' } } }, { on: ['m1'] }), 'check', ctx), { icon: 'command', name: 'check', line: 'Run a shell command on Mac Mini' });
  assert.equal(firstStageOf(def({ check: { does: { command: 'x' } } }), 'check', ctx).line, 'Run a shell command on Studio desktop');
  assert.equal(firstStageOf(def({ check: { does: { command: 'x' } } }), 'check', { ...ctx, computers: [] }).line, 'Run a shell command on this computer');
});

test('a gate waits for your answer', () => {
  assert.deepEqual(firstStageOf(def({ scope: { name: 'Confirm release scope', does: { gate: true } } }), 'scope', ctx), { icon: 'gate', name: 'Confirm release scope', line: 'Wait for your answer' });
});

test('a session says which agent it starts', () => {
  assert.deepEqual(firstStageOf(def({ repro: { name: 'Reproduce the issue', does: { role: 'build' } } }), 'repro', ctx), { icon: 'agent', name: 'Reproduce the issue', line: 'Start a session with the Build agent' });
  assert.equal(firstStageOf(def({ s: { does: { agent: 'a1' } } }), 's', ctx).line, 'Start a session with Kestrel Orchestrator');
});

test('pre-made steps say what Kestrel does', () => {
  const line = (does: unknown) => firstStageOf(def({ s: { does } }), 's', ctx).line;
  assert.equal(line({ action: 'notify', channel: 'Releases' }), 'Send a notification through Releases');
  assert.equal(line({ action: 'notify' }), 'Send a notification through Kestrel');
  assert.equal(line({ action: 'wait', minutes: 30 }), 'Wait 30 minutes');
  assert.equal(line({ action: 'wait', until: '09:00', zone: 'America/Chicago' }), 'Wait until 09:00 (America/Chicago)');
  assert.equal(line({ action: 'propose-ticket-move', to: 'in-review' }), "Propose moving the run's ticket to In review");
  assert.equal(line({ action: 'request-label', label: 'needs-qa' }), "Label the run's pull request “needs-qa”");
  assert.equal(line({ action: 'store', collection: 'seen', write: { at: '{{now}}' } }), "Write to the store's seen collection");
  assert.equal(line({ action: 'open-draft' }), `Pull request step: ${actionLabel('open-draft')}`);
  assert.equal(line({ workflow: 'triage', waits: false }), 'Hand over to Triage');
  assert.equal(line({ factory: 'infra', waits: true }), 'Ask Infrastructure and wait for the outcome');
});

test('a stage this copy does not know keeps its name with a neutral line', () => {
  assert.deepEqual(firstStageOf(def({ s: { name: 'Mystery', does: { teleport: true } } }), 's', ctx).line, 'Kestrel carries out this stage.');
  assert.deepEqual(firstStageOf(def({ s: { does: { gate: true } } }), 'gone', ctx), { icon: 'action', name: 'gone', line: 'Kestrel carries out this stage.' });
});

test('an option that leaves the start stage out moves the first stage with it', () => {
  const d = def({
    brief: { name: 'Write a brief', does: { role: 'build' }, only: { field: 'brief', on: true }, to: [{ stage: 'check', when: '' }] },
    check: { does: { command: 'pnpm test' } },
  }, { options: [{ id: 'brief', label: 'Write a brief', kind: 'toggle' }] });
  const first = (answers: Record<string, boolean>) => firstStageOf(d, nextStageOf({ def: d, options: {}, answers: {}, route: null, startWait: null }, { options: true, stage: '' }, answers)!, ctx);
  assert.equal(first({ brief: true }).line, 'Start a session with the Build agent');
  assert.equal(first({ brief: false }).name, 'check');
});

// ---- the parts, drawn ----------------------------------------------------------------------------------------------------

test('Start run waits on nothing typed, and a missing choice is said in place of the stage', async () => {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({ configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { FirstStageStrip } = await vite.ssrLoadModule('/src/factories/RunStartParts.tsx');
    const noop = () => {};
    const ready = renderToStaticMarkup(createElement(FirstStageStrip, { stage: { icon: 'command', name: 'check', line: 'Run a shell command on Mac Mini' }, missing: null, disabled: false, onStart: noop }));
    assert.match(ready, /First stage<\/span> <strong>check<\/strong><small>Run a shell command on Mac Mini<\/small>/);
    assert.match(ready, /<button type="button" class="primary-button"><svg[^]*?<\/svg>Start run<\/button>/);
    const missing = renderToStaticMarkup(createElement(FirstStageStrip, { stage: null, missing: 'Choose a release channel to continue', disabled: true, onStart: noop }));
    assert.match(missing, /Choose a release channel to continue/);
    assert.doesNotMatch(missing, /First stage/);
    assert.match(missing, /disabled="">.*Start run<\/button>/);
  } finally {
    await vite.close();
  }
});

test('RouteForm starts a run whatever the prompt says: Start run is held only by the project, workflow and options', async () => {
  const { readFileSync } = await import('node:fs');
  const routes = readFileSync(new URL('../src/factories/RouteForm.tsx', import.meta.url), 'utf8');
  const strip = routes.slice(routes.indexOf('<FirstStageStrip'), routes.indexOf('/>', routes.indexOf('<FirstStageStrip')));
  assert.match(strip, /disabled=\{!p \|\| !w \|\| blocked\}/);
  assert.doesNotMatch(strip, /text/);
});

test('the Initial prompt row stays open or folded as the user left it, and opens by itself with text in it', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { createElement } = await import('react');
    const { InitialPrompt } = await vite.ssrLoadModule('/src/factories/RunStartParts.tsx');
    const draw = (formKey: string, text: string) => act(() => root.render(createElement(InitialPrompt, { formKey, text, setText: () => {} })));
    const details = () => document.querySelector('details.run-start-prompt')!;

    await draw('start.f1', '');
    assert.equal(details().hasAttribute('open'), false);
    assert.match(details().querySelector('summary')!.textContent!, /Initial prompt\s*Optional/);
    await act(() => (details().querySelector('summary') as unknown as HTMLElement).click());
    assert.equal(details().hasAttribute('open'), true);
    assert.ok(document.querySelector('textarea[aria-label="Initial prompt"]'));

    await act(() => root.render(createElement('div')));
    await draw('start.f1', '');
    assert.equal(details().hasAttribute('open'), true, 'opened, it comes back open');

    await act(() => (details().querySelector('summary') as unknown as HTMLElement).click());
    await act(() => root.render(createElement('div')));
    await draw('start.f1', 'Reproduce the failure');
    assert.equal(details().hasAttribute('open'), false, 'folded by the user, it stays folded even with text');
    assert.match(details().querySelector('summary')!.textContent!, /Reproduce the failure/);

    await act(() => root.render(createElement('div')));
    await draw('start.f2', 'Reproduce the failure');
    assert.equal(details().hasAttribute('open'), true, 'a form holding text with no choice made opens with it');
  });
});
