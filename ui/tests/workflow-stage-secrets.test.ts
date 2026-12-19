// A command stage's Vault secrets in the stage editor and its ways out (design/workflow-editor/secrets.*): rows kept
// as typed until they can be saved, an empty set saved as no field, names checked by the parser's own rule, at most 16,
// a key the Vault no longer has kept and marked, read only on the built-in workflow, and each way's route condition on a
// line of its own.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { envNameProblem } from '@kestrel/agent-contract/shared/command-secrets';
import { parseWorkflow, STORED, workflowText, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/shared/workflow';
import type { WorkflowSummary } from '@kestrel/server/workflows';
// The editor reads the store, which wants a page: a quiet one is enough to draw markup.
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

const { NO_ENV, NO_KEY, SAME_ENV, SECRETS_FULL, COMMAND_SECRETS_MAX, secretIssuesOf, secretKeyChoices, secretRowsOf, withSecretRows } = await import('../src/factories/stageSecrets.ts');
// The components are .tsx: drawn through Vite's SSR loader, as gate-card.test.ts draws its cards.
const vite = await createServer({
  configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, css: { postcss: { plugins: [] } },
});
after(() => vite.close());
const { StageSecrets } = await vite.ssrLoadModule('/src/factories/StageSecrets.tsx');
const { WorkflowStageEditor, routeHelp } = await vite.ssrLoadModule('/src/factories/WorkflowStageEditor.tsx');

const command: WorkflowStage = { name: 'Check model providers', does: { command: 'pnpm test:providers' }, same: null, retries: 0, timeoutMinutes: 10, prompt: '', to: [{ when: 'Checks pass', stage: 'report', on: 'pass' }] };
const report: WorkflowStage = { name: 'Report results', does: { role: 'build' }, same: null, retries: 0, timeoutMinutes: 10, prompt: 'Report', to: [{ when: 'Done', stage: 'end' }] };
const def = (stage: WorkflowStage): Workflow => ({ name: 'Provider checks', project: 'all', on: [], start: 'check', stages: { check: stage, report }, limits: { stages: 20, minutes: 60 } } as Workflow);
const ready = (names: string[]) => ({ state: 'ready' as const, value: { items: names.map(name => ({ name, displayName: undefined })) } });
const draw = (rows: [string, string][], inventory = ready(['Groq API key', 'OpenRouter API key']), refusal?: { problem: string; path: string }) =>
  renderToStaticMarkup(createElement(StageSecrets, { rows, set: () => {}, inventory, refusal }));

test('secrets are added, edited and removed as rows, and saved as the definition\'s record', () => {
  let stage = withSecretRows(command, [['PROVIDER_GROQ_KEY', 'Groq API key']]);
  assert.deepEqual(stage.secrets, { PROVIDER_GROQ_KEY: 'Groq API key' });
  stage = withSecretRows(stage, [...secretRowsOf(stage), ['PROVIDER_OPENROUTER_KEY', 'OpenRouter API key']]);
  stage = withSecretRows(stage, secretRowsOf(stage).map(([env, key]) => env === 'PROVIDER_GROQ_KEY' ? ['GROQ_KEY', key] : [env, key]));
  assert.deepEqual(secretRowsOf(stage), [['GROQ_KEY', 'Groq API key'], ['PROVIDER_OPENROUTER_KEY', 'OpenRouter API key']]);
  stage = withSecretRows(stage, secretRowsOf(stage).slice(1));
  const parsed = parseWorkflow(workflowText(def(stage)), STORED);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.workflow.stages.check!.secrets, { PROVIDER_OPENROUTER_KEY: 'OpenRouter API key' });
});

test('every Vault name the picker offers is one the parser takes, braces and all', () => {
  const names = ['Groq {prod} key', 'Line one'];
  const offered = secretKeyChoices(ready(names), '').map(([value]) => value).filter(Boolean);
  assert.deepEqual(offered.sort(), [...names].sort());
  const stage = withSecretRows(command, offered.map((key, i): [string, string] => [`KEY_${i}`, key]));
  const parsed = parseWorkflow(workflowText(def(stage)), STORED);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
  assert.deepEqual(Object.values(parsed.workflow.stages.check!.secrets!).sort(), [...names].sort());
});

test('a Vault name that looks like a credential is offered marked, and choosing it names the reason beside the row', () => {
  const keyShaped = ['ghp', '_', 'a'.repeat(30)].join('');
  const offered = secretKeyChoices(ready([keyShaped, 'Groq API key']), '');
  assert.match(offered.find(([value]) => value === keyShaped)![1], /cannot be used in a workflow/);
  const issues = secretIssuesOf([['GROQ_KEY', 'Groq API key'], ['OTHER_KEY', keyShaped]]);
  assert.equal(issues[0], undefined);
  assert.equal(issues[1]?.control, 'key');
  assert.match(issues[1]!.problem, /Rename the secret in Settings/);
});

test('an empty set is saved as no secrets field', () => {
  const stage = withSecretRows(withSecretRows(command, [['A_KEY', 'k']]), []);
  assert.equal('secrets' in stage, false);
  assert.doesNotMatch(workflowText(def(stage)), /secrets/);
});

test('an unfinished row is kept in the draft as typed, and the parser refuses it at secrets until it is fixed', () => {
  const rows: [string, string][] = [['', ''], ['DUP', 'a'], ['DUP', 'b']];
  const stage = withSecretRows(command, rows);
  const text = workflowText(def(stage));
  assert.deepEqual(secretRowsOf((JSON.parse(text) as Workflow).stages.check!), rows);
  const parsed = parseWorkflow(text, STORED);
  assert.equal(parsed.ok, false);
  assert.equal(!parsed.ok && parsed.path, 'stages.check.secrets');
});

test('reserved, malformed and duplicate names and a missing key are named beside their row, in the parser\'s words', () => {
  const issues = secretIssuesOf([['PATH', 'a'], ['lower', 'b'], ['', 'c'], ['OK', 'd'], ['OK', 'e'], ['NOKEY', '']]);
  assert.deepEqual(issues.map(issue => issue?.problem), [envNameProblem('PATH'), envNameProblem('lower'), NO_ENV, undefined, SAME_ENV, NO_KEY]);
  assert.equal(issues[5]?.control, 'key');
  const html = draw([['PATH', 'Groq API key'], ['PROVIDER_OPENROUTER_KEY', 'OpenRouter API key']]);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, new RegExp(`role="alert" class="wf-error">${envNameProblem('PATH')!.replace(/"/g, '&quot;').replace(/'/g, '&#x27;')}<`));
  // The first row that cannot be saved takes the section's path, so a refused save lands on it.
  assert.match(html, /data-workflow-field="secrets"[^>]*value="PATH"/);
  assert.match(html, /data-workflow-field="secrets.PROVIDER_OPENROUTER_KEY"/);
});

test('a refusal from the server lands beside the row it names', () => {
  const html = draw([['PROVIDER_GROQ_KEY', 'Groq API key']], undefined, { problem: 'it looks like a secret itself.', path: 'secrets.PROVIDER_GROQ_KEY' });
  assert.match(html, /role="alert" class="wf-error">it looks like a secret itself\.</);
  const section = draw([], undefined, { problem: 'only a command stage is given Vault secrets.', path: 'secrets' });
  assert.match(section, /data-workflow-field="secrets"[^>]*>Vault secrets</);
  assert.match(section, /only a command stage is given Vault secrets\./);
});

test('Add secret is offered until the stage has 16, then explained', () => {
  assert.equal(COMMAND_SECRETS_MAX, 16);
  const rows = Array.from({ length: 15 }, (_, i): [string, string] => [`KEY_${i}`, 'Groq API key']);
  assert.doesNotMatch(draw(rows), /disabled=""[^>]*>Add secret|This stage has the maximum/);
  const full = draw([...rows, ['KEY_15', 'Groq API key']]);
  assert.match(full, /disabled=""[^>]*>Add secret</);
  assert.ok(full.includes(SECRETS_FULL));
});

test('the keys are the Vault\'s, and a key it no longer has stays chosen, marked missing', () => {
  assert.deepEqual(secretKeyChoices(ready(['b', 'a']), 'gone'), [['', 'Choose…'], ['a', 'a'], ['b', 'b'], ['gone', 'gone · missing from Vault']]);
  assert.deepEqual(secretKeyChoices({ state: 'loading' }, 'kept'), [['', 'Choose…'], ['kept', 'kept']]);
  assert.match(secretKeyChoices({ state: 'ready', value: { items: [{ name: 'k', displayName: 'Groq' }] } }, '')[1]![1], /k · Groq/);
  const html = draw([['OLD_KEY', 'Retired key']]);
  assert.match(html, /<option value="Retired key" selected="">Retired key · missing from Vault<\/option>/);
  assert.match(draw([], ready([])), /Settings → Workspace → Vault/);
});

test('the editor never reads a value and the inventory is the store\'s one copy', () => {
  const editor = readFileSync(new URL('../src/factories/WorkflowStageEditor.tsx', import.meta.url), 'utf8');
  assert.match(editor, /useVaultInventory\(\)\.value/);
  for (const file of ['StageSecrets.tsx', 'stageSecrets.ts']) {
    const src = readFileSync(new URL(`../src/factories/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /useState|fetch\(|useResource|item\.value/);
  }
});

test('the built-in workflow shows a stage\'s secrets read only', () => {
  const flow = readFileSync(new URL('../src/factories/FlowTab.tsx', import.meta.url), 'utf8');
  assert.match(flow, /\{!locked && id === opened && <WorkflowStageEditor/);
  assert.match(flow, /'command' in stage\.does && secretRowsOf\(stage\)\.length > 0 && <div className="wf-routes"><strong>Vault secrets<\/strong>/);
});

test('the save bar asks to check Vault secrets while one cannot be saved', () => {
  const page = readFileSync(new URL('../src/factories/WorkflowPage.tsx', import.meta.url), 'utf8');
  assert.match(page, /secrets\(\\\.\|\$\)\/\.test\(draft\.error\?\.path \?\? ''\) \? SECRETS_CHECK/);
  const draft = readFileSync(new URL('../src/factories/useWorkflowDraft.ts', import.meta.url), 'utf8');
  assert.match(draft, /controls\.find\(control => control\.dataset\.workflowField === relative\) \?\?/);
});

test('a command stage draws Vault secrets between Shell command and Prompt, and each way\'s route condition on its own line', () => {
  const workflow = { id: 'w1', factory: 'f1', version: 4, def: def(command) } as unknown as WorkflowSummary;
  const html = renderToStaticMarkup(createElement(WorkflowStageEditor, { workflow, def: def(withSecretRows(command, [['PROVIDER_GROQ_KEY', 'Groq API key']])), id: 'check', update: () => {}, remove: () => {} }));
  const at = (text: string) => html.indexOf(text);
  assert.ok(at('Shell command') < at('Vault secrets') && at('Vault secrets') < at('Prompt'));
  assert.match(html, /value="PROVIDER_GROQ_KEY"/);
  const way = html.slice(at('wf-way-row'));
  assert.match(way, /^wf-way-row"><label>Outcome.*<label>When.*<label>Go to.*>Remove way<\/button><div class="wf-way-rule"><details><summary data-workflow-field="to\[0\]\.if">Route condition \(optional\)<\/summary>/);
  assert.match(way, /<p class="settings-help">When the stage passes, it goes to Report results\./);
  assert.equal(routeHelp({ when: 'x', stage: 'r' }, 'Finish', true, true), 'When someone makes this choice, the workflow can go to Finish only if this condition is met.');
  // A failure way has no route condition, as before.
  const fail = renderToStaticMarkup(createElement(WorkflowStageEditor, { workflow, def: def({ ...command, to: [{ when: 'Broke', stage: 'end', on: 'fail' }] }), id: 'check', update: () => {}, remove: () => {} }));
  assert.doesNotMatch(fail, /wf-way-rule/);
});
