// Context & inputs and its Edit input page (design/factory-context, approved by Matt 2026-12-19).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, viewPath } from '@kestrel/navigation';
import { INPUTS_OFF } from '@kestrel/agent-contract/workflows';
import { inputDestination, inputMatches, inputSource, mainSwitchAction, switchWords, workflowChoice } from '../src/factories/inputWords.ts';
import { inputProblem, routeOf, type InputForm } from '../src/factories/inputForm.ts';

const source = (file: string) => readFileSync(new URL(`../src/factories/${file}`, import.meta.url), 'utf8');
const names: Record<string, string> = { 'k-repo': 'Kestrel', 'ios-repo': 'Kestrel iOS' };
const projectName = (key: string) => names[key] ?? key;
const schedule = { rule: 'FREQ=HOURLY', zone: 'America/Chicago', from: '2026-12-18T00:00' };
const workflow = (id: string, name: string, project: string, version = 1, start = 'check', stage = 'Check installed providers') =>
  ({ id, version, factory: 'f', def: { name, project, start, stages: { [start]: { name: stage } } } }) as never;
const workflows = [workflow('compat', 'Kestrel provider compatibility', 'k-repo', 10), workflow('compat-ios', 'Kestrel provider compatibility', 'ios-repo', 4, 'mobile', 'Check mobile sessions'), workflow('review', 'Review a pull request', 'all', 2, 'read', 'Read the diff')];
const input = (over: object) => ({ id: 'i', name: 'Kestrel provider checks', kind: 'schedule', on: true, pin: null, words: '', spec: { kind: 'schedule', schedule, text: '' }, ...over }) as never;
const form = (over: Partial<InputForm>): InputForm => ({ name: 'Checks', kind: 'schedule', schedule, text: '', source: '', assigned: true, label: '', route: 'foreman', workflow: '', project: '', collection: '', ...over });

test('a row says the kind and its details, then where the input goes and what kind of destination that is', () => {
  assert.equal(inputSource(input({})), 'Schedule · Every hour at :00 past the hour · America/Chicago');
  assert.equal(inputSource(input({ kind: 'ticket', spec: { kind: 'ticket', source: 'jira', label: 'regression', assigned: true } })), 'Ticket · Jira · regression · Assigned to you');
  assert.equal(inputSource(input({ kind: 'pull-request', spec: { kind: 'pull-request', on: 'review-request', label: null } })), 'Pull request · Review requested');
  assert.equal(inputSource(input({ kind: 'hook', spec: undefined, collect: 'errors' }), { collected: { count: 12, lastAt: null }, dropped: { duplicate: 2 } } as never), 'Webhook · 12 collected · 2 dropped');
  assert.equal(inputSource(input({ kind: 'hook', spec: undefined }), { collected: null, dropped: {} } as never), 'Webhook · Waiting for store sync');
  assert.deepEqual(inputDestination(input({ pin: { workflow: 'compat', project: null } }), workflows, projectName), { name: 'Kestrel provider compatibility', kind: 'Workflow · Kestrel' });
  assert.deepEqual(inputDestination(input({ kind: 'pull-request', pin: { workflow: 'review', project: null } }), workflows, projectName), { name: 'Review a pull request', kind: 'Workflow · From pull request' });
  assert.deepEqual(inputDestination(input({ pin: { workflow: 'review', project: 'ios-repo' } }), workflows, projectName), { name: 'Review a pull request', kind: 'Workflow · Kestrel iOS' });
  assert.deepEqual(inputDestination(input({}), workflows, projectName), { name: 'Foreman', kind: 'Chooses a workflow' });
  assert.deepEqual(inputDestination(input({ collect: 'errors' }), workflows, projectName), { name: 'errors', kind: 'Store collection' });
  assert.equal(inputDestination(input({ pin: { workflow: 'gone', project: null } }), workflows, projectName).name, 'Missing workflow');
});

test('a row says when none of the computers its workflow runs on is in the account, once the account was read', () => {
  const away = [{ ...(workflows[0] as object), def: { ...(workflows[0] as { def: object }).def, on: ['Attic'] } }] as never;
  const at = (state: 'read' | 'unread', name: string) => inputDestination(input({ pin: { workflow: 'compat', project: null } }), away, projectName, { state, here: 'a', computers: [{ id: 'a', name }] }).kind;
  assert.equal(at('read', 'Studio'), 'Workflow · Its computers are not in your account');
  assert.equal(at('unread', 'Studio'), 'Workflow · Kestrel');
  assert.equal(at('read', 'attic'), 'Workflow · Kestrel');
});

test('the switch says Off, On, or On with Off in Settings when its kind is switched off', () => {
  const on = { ...INPUTS_OFF, schedule: true };
  assert.deepEqual(switchWords(input({}), on), { on: true, state: 'On', note: null });
  assert.deepEqual(switchWords(input({ kind: 'ticket' }), on), { on: true, state: 'On', note: 'Off in Settings' });
  assert.deepEqual(switchWords(input({ on: false, kind: 'ticket' }), on), { on: false, state: 'Off', note: null });
});

test('the split action turns off while any checked input is on, and searching matches every word of a row', () => {
  assert.equal(mainSwitchAction([]), 'Turn off');
  assert.equal(mainSwitchAction([{ on: false }, { on: true }]), 'Turn off');
  assert.equal(mainSwitchAction([{ on: false }]), 'Turn on');
  assert.ok(inputMatches(['Regression triage', 'Ticket · Jira', 'Foreman', 'Chooses a workflow'], ' jira '));
  assert.ok(!inputMatches(['Regression triage'], 'webhook'));
  assert.ok(inputMatches(['Anything'], ''));
});

test('workflows with similar names are told apart by project, version and first stage', () => {
  assert.deepEqual(workflowChoice(workflows[0], projectName), { name: 'Kestrel provider compatibility', detail: 'Kestrel · v10 · Check installed providers' });
  assert.deepEqual(workflowChoice(workflows[1], projectName), { name: 'Kestrel provider compatibility', detail: 'Kestrel iOS · v4 · Check mobile sessions' });
  assert.equal(workflowChoice(workflows[2], projectName).detail, 'Multiple projects · v2 · Read the diff');
});

test('only the active destination is saved, and a pinned workflow keeps its answers while it stays', () => {
  const pinned = input({ pin: { workflow: 'compat', project: null, options: { depth: 'full' } } });
  assert.deepEqual(routeOf(form({ route: 'workflow', workflow: 'compat', collection: 'left over' }), pinned), { name: 'Checks', pin: { workflow: 'compat', project: null, options: { depth: 'full' } }, collect: null });
  assert.deepEqual(routeOf(form({ route: 'workflow', workflow: 'review', project: 'k-repo' }), pinned).pin, { workflow: 'review', project: 'k-repo' });
  assert.deepEqual(routeOf(form({ route: 'collect', collection: ' errors ', workflow: 'compat' }), pinned), { name: 'Checks', pin: null, collect: 'errors' });
  assert.deepEqual(routeOf(form({ route: 'foreman', workflow: 'compat' }), pinned), { name: 'Checks', pin: null, collect: null });
});

test('a direct start needs a workflow, and a project when the workflow runs in several, unless a pull request brings its own', () => {
  assert.equal(inputProblem(form({ name: ' ' }), [], workflows), 'Name the input.');
  assert.equal(inputProblem(form({ name: 'checks' }), [{ name: 'Checks' }], workflows), 'This input name is already in use.');
  assert.equal(inputProblem(form({ route: 'collect' }), [], workflows), 'Name the collection.');
  assert.equal(inputProblem(form({ route: 'workflow' }), [], workflows), 'Choose a workflow.');
  assert.equal(inputProblem(form({ route: 'workflow', workflow: 'gone' }), [], workflows), 'That workflow was deleted. Choose another.');
  assert.equal(inputProblem(form({ route: 'workflow', workflow: 'review' }), [], workflows), 'Choose a project for this workflow.');
  assert.equal(inputProblem(form({ route: 'workflow', workflow: 'review', kind: 'pull-request' }), [], workflows), null);
  assert.equal(inputProblem(form({ route: 'workflow', workflow: 'compat' }), [], workflows), null);
});

test('Edit input is its own address under Context & inputs, and Add input is the same page', () => {
  for (const path of ['#/factories/x/f1/address', '#/factories/x/f1/address/in%201']) assert.equal(viewPath(parseViewPath(path)), path);
  const pages = source('FactoryPages.tsx');
  assert.match(pages, /<InputPage key=\{`\$\{f\.id\}:\$\{view\.item \?\? ''\}`\} f=\{f\} id=\{view\.item \?\? null\} \/>/);
  assert.match(pages, /'Edit input'/);
  assert.match(pages, />Back to inputs</);
  assert.match(source('Floor.tsx'), /address: 'context'/);
  // The old trip to Change factory's input form is gone: adding and editing happen in one place.
  assert.doesNotMatch(source('FactoryContext.tsx'), /Edit inputs/);
  assert.doesNotMatch(source('ChangeFactory.tsx'), /InputsEditor|AddInputPage/);
  assert.doesNotMatch(source('changeSections.ts'), /inputs:/);
});

test('the list is a Listing with selection, search in the bar and a split action; the destination is Kestrel’s own picker', () => {
  const context = source('FactoryContext.tsx');
  assert.match(context, /<Listing layout="list">/);
  assert.match(context, /<ListingControls selection=\{selection\}[^>]*search=\{\{ label: 'Search inputs'/);
  assert.match(context, /useListingSelection\(ids, selectionKey\(`context\.\$\{f\.id\}\.inputs`\)\)/);
  assert.match(context, /useRemembered\(`context\.\$\{f\.id\}\.search`/);
  assert.match(context, /<ListingActionButton label=\{main\}/);
  assert.match(context, /items: \(\['Turn on', 'Turn off', 'Remove'\] as const\)/);
  assert.match(context, /Direct requests from Overview always go to the foreman\./);
  const destination = source('InputDestination.tsx');
  assert.match(destination, /<TwoLineMenu /);
  assert.doesNotMatch(destination, /<select|<optgroup/);
  for (const name of ['Let the foreman decide', 'Collect into a store collection', 'A specific workflow']) assert.match(destination, new RegExp(name));
  const page = source('InputPage.tsx');
  assert.match(page, /<JobScheduleFields /);
  assert.match(page, /What should happen each time\?/);
  assert.match(page, />Remove input</);
});

test('no bold as running or row text on these pages', () => {
  for (const file of ['FactoryContext.tsx', 'InputPage.tsx', 'InputDestination.tsx', 'HookOptions.tsx']) assert.doesNotMatch(source(file), /<b>|<b |<strong/, file);
  assert.doesNotMatch(source('factory-context.css'), /font-weight:\s*(?:[5-9]00|bold)/);
});

test('input rows keep the shared listing inset on both edges', () => {
  const css = source('factory-context.css');
  // The rows are shared inbox rows, whose inline padding comes from --inbox-row-start/end; those are only defined by
  // .inbox-page, so the inputs listing must define them from --listing-inset rather than set a number of its own.
  assert.match(css, /\.directory\s*\{[^}]*--inbox-row-start:\s*var\(--listing-inset\);[^}]*--inbox-row-end:\s*var\(--listing-inset\);/);
  // No rule on a row may set padding that drops the inline inset: only padding-block is allowed.
  for (const [, body] of css.matchAll(/\.entry(?::[\w-]+(?:\([^)]*\))?)*\s*\{([^}]*)\}/g)) {
    assert.doesNotMatch(body, /(?:^|[;\s])padding(?:-inline(?:-start|-end)?|-left|-right)?\s*:/, `row rule sets inline padding: ${body}`);
  }
});

test('each input row turns on and off with the app’s own switch', () => {
  const page = source('FactoryContext.tsx');
  assert.match(page, /<label className="tag-rule-switch">\s*<input type="checkbox" role="switch"/);
  assert.doesNotMatch(page, /className="track"/);
  assert.doesNotMatch(source('factory-context.css'), /\.track\b|\.entry \.switch\b/);
});
