// A role or agent stage's "Runs on" in the stage editor (the user's decision, 2026-12-20): the agent's own runner (or
// the role's) first, then the account's presets from Who does what; a choice is saved as the stage's `preset` through
// the editor's kept draft text, and choosing the first again leaves no field. Only role and agent stages have it.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseWorkflow, STORED, workflowText, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/shared/workflow';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import type { WorkflowSummary } from '@kestrel/server/workflows';
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

const { stagePresetChoices, withStagePreset, RUNS_ON_LABEL } = await import('../src/factories/stagePreset.ts');
const vite = await createServer({
  configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, css: { postcss: { plugins: [] } },
});
after(() => vite.close());
const { WorkflowStageEditor } = await vite.ssrLoadModule('/src/factories/WorkflowStageEditor.tsx');

const who = { presets: [{ id: 'p-fast', name: 'Fast Sonnet', agent: 'claude', model: 'claude-sonnet-5-5', effort: '', fast: false }, { id: 'p-codex', name: 'Codex high', agent: 'codex', model: '', effort: 'high', fast: false }], roles: { design: null, build: null, review: null }, instruction: '' } as WhoDoesWhat;
const build: WorkflowStage = { name: 'Build', does: { role: 'build' }, same: null, retries: 1, timeoutMinutes: 60, prompt: 'Build it.', to: [{ when: '', stage: 'tests' }] };
const tests: WorkflowStage = { name: 'Tests', does: { command: 'pnpm test' }, same: null, retries: 0, timeoutMinutes: 10, prompt: '', to: [{ when: '', stage: 'end' }] };
const def = (first: WorkflowStage): Workflow => ({ name: 'Ship', project: 'all', on: [], start: 'build', stages: { build: first, tests }, limits: { stages: 20, minutes: 60 } });
const workflow = { id: 'w1', version: 1, factory: 'f1', builtIn: false, def: def(build) } as unknown as WorkflowSummary;

test('offers the role\'s own (or the agent\'s), then every preset, and keeps a preset that is gone', () => {
  assert.deepEqual(stagePresetChoices(who, build), [['', 'The role’s'], ['p-fast', 'Fast Sonnet'], ['p-codex', 'Codex high']]);
  assert.deepEqual(stagePresetChoices(who, { ...build, does: { agent: 'a1' } })[0], ['', 'The agent’s own']);
  assert.deepEqual(stagePresetChoices(who, { ...build, preset: 'p-gone' })[0], ['p-gone', 'p-gone (no longer in Who does what)']);
});

test('a choice is saved as the stage\'s preset through the draft text, and the first choice leaves no field', () => {
  const chosen = withStagePreset(build, 'p-codex');
  const parsed = parseWorkflow(workflowText(def(chosen)), STORED);
  assert.ok(parsed.ok);
  assert.equal(parsed.workflow.stages.build!.preset, 'p-codex');
  const cleared = withStagePreset(chosen, '');
  assert.equal('preset' in cleared, false);
  assert.doesNotMatch(workflowText(def(cleared)), /"preset"/);
});

test('the stage panel shows Runs on for a role or agent stage, and not for a command', () => {
  const role = renderToStaticMarkup(createElement(WorkflowStageEditor, { workflow, def: def(withStagePreset(build, 'p-fast')), id: 'build', update: () => {}, remove: () => {} }));
  assert.match(role, new RegExp(`${RUNS_ON_LABEL}<select data-workflow-field="preset"`));
  assert.match(role, /<option value="">The role’s<\/option>/);
  const command = renderToStaticMarkup(createElement(WorkflowStageEditor, { workflow, def: def(build), id: 'tests', update: () => {}, remove: () => {} }));
  assert.doesNotMatch(command, /data-workflow-field="preset"/);
});
