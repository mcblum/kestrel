// The factory level's pages (design/factories-studio): what each word on them means, worked out once in floorModel,
// the agent form's notes path, and the shell and controls each page is held to.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { newRun, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { ARRIVALS_PUSHED, type ArrivalSummary } from '@kestrel/agent-contract/sessions';
import { parseViewPath, viewPath } from '@kestrel/navigation';
import { definitionOf, formOf, notesProblem } from '../src/factories/agentForm.ts';
import { ago, arrivalShown, arrivalTitle, arrivalStatus, decisionLine, lessonDestination, mayHaveOlder, mergedArrivals, NO_ARRIVAL_FILTER, routeWorkflows, runProject, runShown, runStatus, runTitle, stagePath, waitingByFactory, waitingCount, waitingItems } from '../src/factories/floorModel.ts';
import { lastTopPage, levelOf, RAIL_MAX, RAIL_MIN, RAIL_WIDTH, railWidth, rememberTopPage, savedScroll, saveScroll } from '../src/factories/floorMemory.ts';

const dir = new URL('../src/factories/', import.meta.url);
const source = (file: string) => readFileSync(new URL(file, dir), 'utf8');

test('routes offer the workflows of the computer that does them, by name or id, and a start by hand every workflow', () => {
  const row = (id: string, on: string[]) => ({ id, factory: 'shop', def: { name: id, project: 'all', on } });
  const workflows = [row('any', []), row('named', ['Studio']), row('by-id', ['dev-a']), row('remote', ['Worker']),
    { ...row('other', []), factory: 'other' }, { ...row('built-in', []), builtIn: true }];
  assert.deepEqual(routeWorkflows(workflows, 'shop', { id: 'dev-a', name: 'studio' }).map(w => w.id), ['any', 'named', 'by-id']);
  assert.deepEqual(routeWorkflows(workflows, 'shop', { id: 'local' }).map(w => w.id), ['any', 'named', 'by-id', 'remote']);
  // Matt, 2026-12-20: a workflow that runs only on another computer is started from here, on one it runs on.
  assert.deepEqual(routeWorkflows(workflows, 'shop').map(w => w.id), ['any', 'named', 'by-id', 'remote']);
});

function shipRun(): Run {
  const parsed = parseWorkflow({
    name: 'Ship',
    stages: {
      triage: { does: { role: 'build' }, prompt: 'Triage.', to: [{ stage: 'build' }] },
      build: { does: { role: 'build' }, prompt: 'Build.', to: [{ stage: 'decide' }] },
      decide: { does: { gate: true }, prompt: 'Ship?', to: [{ stage: 'end', when: 'Yes.' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  return newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Ship' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'you', text: 'Fix the login\nIt fails.', session: 'l' } as never }, 0);
}

const step = (run: Run, events: RunEvent[]): Run => events.reduce((w, e, i) => workflowStep(w, e, i + 1).run, run);
const done = (stage: string, to: string): RunEvent => ({ type: 'report', stage, report: { outcome: 'done', to, summary: 'Done.', evidence: [] } });

const arrival = (over: Partial<ArrivalSummary>): ArrivalSummary => ({
  id: 'a1', factory: 'f1', source: { kind: 'hook', name: 'Support inbox', label: 'Support inbox' }, firstLine: 'Checkout is slow', at: 0, updatedAt: 0,
  decision: 'routed', by: null, reason: null, routes: [{ project: 'shop', workflow: 'w1', workflowName: 'Bug report' }], runs: [], machine: 'm', ...over,
} as ArrivalSummary);

test('scheduled runs and arrivals use the schedule name even with a generic prompt', () => {
  const input = { kind: 'schedule' as const, text: 'What arrives at Example on its schedule.', session: null, sourceName: 'Hourly checks' };
  const run = { ...shipRun(), input };
  assert.equal(runTitle(run), 'Hourly checks');
  assert.equal(runTitle({ ...run, input: { ...input, sourceName: undefined } }), 'Ship');
  assert.equal(runTitle({ ...run, input: { ...input, text: 'Check results', chain: { run: 'parent', stage: 'check', workflowName: 'Parent', depth: 1 } } }), 'Check results');
  assert.equal(arrivalTitle(arrival({ source: { kind: 'schedule', name: input.sourceName, label: 'Every hour' }, firstLine: input.text })), 'Hourly checks');
});

test('a run started for a request is named by its title, else by a short line of its request', () => {
  const long = 'Requested outcome (approved by the owner): the Ubuntu CI runner ci-runner-b (GitLab runner id 11) runs with 16 GiB.';
  const input = { kind: 'you' as const, text: long, session: null, key: 'request:1', from: 'the run', data: {} };
  const run = { ...shipRun(), input };
  assert.equal(runTitle({ ...run, input: { ...input, title: 'Runner 03: 16 GiB' } }), 'Runner 03: 16 GiB');
  assert.equal(runTitle(run), 'The Ubuntu CI runner ci-runner-b (GitLab runner id 11)…');
  assert.equal(arrivalTitle(arrival({ source: { kind: 'factory', name: 'Products', label: 'the run' }, firstLine: 'Runner 03: 16 GiB' })), 'Runner 03: 16 GiB');
});

test('a pull request workflow\'s run is named by its request, never by the workflow\'s name', () => {
  const pr = { input: { kind: 'session' as const, text: '', session: 's1' }, workflow: { id: 'pull-request', version: 1, name: 'Pull request workflow' }, data: { number: 401 }, lead: 's1' };
  assert.equal(runTitle(pr), 'Pull request #401');
  const requests = new Map([['s1', { state: 'ready', value: { pullRequests: [{ number: 401, title: 'Debounce cart recalculation' }] } }]]) as never;
  assert.equal(runTitle(pr, requests), 'Debounce cart recalculation');
  assert.equal(runTitle({ ...pr, input: { ...pr.input, text: 'Cache the pricing lookup' } }), 'Cache the pricing lookup');
  assert.equal(runTitle({ ...pr, data: {} }), 'Pull request not opened yet');
});

test('a run reads as its request, its status and its stage path, with a tick on each stage it got past', () => {
  let run = step(shipRun(), [{ type: 'started' }, { type: 'session', stage: 'triage', session: 's1' }]);
  assert.equal(runTitle(run), 'Fix the login');
  assert.equal(runStatus(run), 'Running');
  assert.deepEqual(stagePath(run).map((s) => [s.name, s.passed, s.current]), [['triage', false, true], ['build', false, false], ['decide', false, false]].map(([n, p, c]) => [run.def.stages[n as string]!.name, p, c]));
  run = step(run, [done('triage', 'build'), { type: 'session', stage: 'build', session: 's2' }, done('build', 'decide')]);
  assert.equal(runStatus(run), 'Gate');
  assert.deepEqual(stagePath(run).map((s) => [s.id, s.passed, s.current]), [['triage', true, false], ['build', true, false], ['decide', false, true]]);
  assert.equal(runShown(run, 'Waiting on you'), true);
  assert.equal(runShown(run, 'Running'), false);
  assert.deepEqual(waitingItems([], [run], [{ id: 'w1', factory: 'f1' }], 'f1').map((i) => [i.kind, i.status]), [['run', 'Gate']]);
  assert.deepEqual(waitingItems([], [run], [{ id: 'w1', factory: 'f1' }], 'f2'), []);
  // The sidebar counts what the overview lists, a paused run in neither.
  const asked = arrival({ decision: 'asked' });
  assert.equal(waitingCount([asked, arrival({})], [run, shipRun()]), 2);
  assert.equal(waitingItems([asked, arrival({})], [run, shipRun()], []).length, 2);
  const paused = step(run, [{ type: 'pause' }]);
  assert.equal(paused.state, 'paused');
  assert.equal(waitingCount([], [paused]), 0);
});

test("an arrival's decision is one word everywhere, and the filter and older pages find it", () => {
  assert.equal(arrivalStatus('asked'), 'Needs a decision');
  const blocked = arrival({ decision: 'asked', reason: 'Approval policy blocked routing.' });
  assert.equal(decisionLine(blocked, k => k), blocked.reason);
  assert.equal(waitingItems([blocked], [], [])[0]?.status, 'Needs a decision');
  assert.equal(arrivalStatus('pending'), 'With the foreman');
  assert.equal(arrivalStatus('routed'), 'Routed');
  const name = (k: string) => (k === 'shop' ? 'Shop API' : k);
  assert.equal(decisionLine(arrival({}), name), 'Shop API → Bug report');
  assert.equal(decisionLine(arrival({ decision: 'asked', routes: [] }), name), 'Review the request and choose how to proceed.');
  assert.equal(arrivalShown(arrival({}), { ...NO_ARRIVAL_FILTER, text: 'shop checkout' }, name), true);
  assert.equal(arrivalShown(arrival({}), { ...NO_ARRIVAL_FILTER, source: 'ticket' }, name), false);
  assert.equal(arrivalShown(arrival({}), { ...NO_ARRIVAL_FILTER, status: 'Declined' }, name), false);
  const merged = mergedArrivals([arrival({ id: 'a2', at: 5 })], [arrival({ id: 'a2', at: 5 }), arrival({ id: 'a1', at: 1 }), arrival({ id: 'x', factory: 'f2' })], 'f1');
  assert.deepEqual(merged.map((a) => a.id), ['a2', 'a1']);
  assert.equal(mayHaveOlder(1), false);
  assert.equal(mayHaveOlder(ARRIVALS_PUSHED), true);
  assert.equal(ago(0, 30_000), 'Now');
  assert.equal(ago(0, 4 * 60_000), '4 min');
  assert.equal(ago(0, 3 * 3_600_000), '3 h');
});

test("a lesson's destination says where it went: the agent's lessons, a project's notes file, or the knowledge base", () => {
  assert.equal(lessonDestination({ state: 'kept' }), 'Agent lessons');
  assert.equal(lessonDestination({ state: 'proposed' }), 'Agent lessons · waiting for you');
  assert.equal(lessonDestination({ state: 'kept', where: { kind: 'notes', project: 'Shop', path: 'agents/design.md' } }), 'Shop / agents/design.md');
  assert.equal(lessonDestination({ state: 'kept', where: { kind: 'knowledge' } }), 'Knowledge base · proposed');
});

test("the agent form keeps the notes path, saves none for the role's default, and refuses one outside the repository", () => {
  const def = { name: 'Shop designer', role: 'design', factory: 'f1', scope: 'all', runner: { preset: 'Quick' }, fallbacks: [], servers: [], done: '', run: null, notes: 'docs/design.md' };
  const form = formOf(def);
  assert.equal(form.notes, 'docs/design.md');
  assert.equal(definitionOf(form, false).notes, 'docs/design.md');
  assert.equal('notes' in definitionOf({ ...form, notes: '  ' }, false), false);
  assert.equal(notesProblem({ notes: '' }), null);
  assert.match(notesProblem({ notes: '../secrets.md' }) ?? '', /leaves the repository/);
});

test('every factory page is drawn in the one shell, and the old overview and its previews are gone', () => {
  for (const file of ['FactoryPages.tsx', 'WorkflowPage.tsx', 'AgentPage.tsx', 'NewAgentPage.tsx', 'AddRolePage.tsx', 'FactoryHome.tsx', 'NewFactory.tsx']) assert.match(source(file), /<Floor\b/, file);
  for (const gone of ['FactoriesPage.tsx', 'AgentsTab.tsx', 'WorkflowDirectory.tsx', 'RunPage.tsx', 'RunsTab.tsx', 'ActivityAside.tsx', 'tabs.ts']) assert.equal(existsSync(new URL(gone, dir)), false, gone);
  assert.equal(existsSync(new URL('../factories-preview.html', import.meta.url)), false);
  assert.equal(existsSync(new URL('../factory-floor.html', import.meta.url)), false);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.tsx'))) assert.doesNotMatch(source(file), /SlideOver/, file);
  assert.match(source('StagePage.tsx'), /const title = useRunTitle\(\)\(run\)/);
  assert.match(source('FlowTab.tsx'), /runTitle\(run\)/);
});

test('an agent page has the Overview tab first, remembered per agent, and New agent chooses its factory', () => {
  const page = source('AgentPage.tsx');
  assert.match(page, /const AGENT_TABS = \['Overview', 'Knowledge', 'Versions', 'Sessions', 'Results', 'Configuration'\]/);
  assert.match(page, /useRemembered\(`agent\.\$\{agent\.id\}\.tab`, 'Overview'/);
  assert.match(page, /line=\{`Agent · \$\{owner\.name\} factory`\} actions=\{teach\} views=\{sections\}/);
  assert.match(source('NewAgentPage.tsx'), /factory: factory\.id/);
  assert.match(source('AgentConfiguration.tsx'), /Notes file in each repository/);
});

test('an arrival waiting on the user is answered on its page, and a stage question on its run\'s page', () => {
  assert.match(source('FactoryArrivals.tsx'), /a\.decision === 'asked' \? <AnswerCard/);
  assert.match(source('FactoryArrivals.tsx'), /answerArrival\(f\.id, a\.id, \{ project: p, workflow: w \}\)/);
  // The stage's question is answered in its split, from the run's page (RunAsk.tsx).
  assert.match(source('RunAsk.tsx'), /actions\.reply\(session, text\.trim\(\)\)/);
});

test('the factory routes survive a round trip', () => {
  for (const path of ['#/factories/new', '#/factories/x/arrivals', '#/factories/x/arrival/a1', '#/factories/x/move/r1']) {
    const view = parseViewPath(path);
    assert.equal(view.kind, 'factories');
  }
  assert.equal(viewPath(parseViewPath('#/factories/x/runs')), '#/factories/x/runs');
});

/** A window with a localStorage of its own, for what the list remembers. */
function withStorage(seed: Record<string, string> = {}): Map<string, string> {
  const held = new Map(Object.entries(seed));
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => void held.set(k, v),
      removeItem: (k: string) => void held.delete(k),
    },
  };
  return held;
}

test('the list is one column at both levels: Overview, All runs and the factories at the top, a factory\'s sections a level down', () => {
  const floor = source('Floor.tsx');
  assert.match(floor, /<Rail level=\{levelOf\(factory\?\.id \?\? null\)\}/);
  assert.match(floor, /\{shown && <>[\s\S]*<Rail[\s\S]*<DragDivider orientation="vertical" label="Resize the list" value=\{width\} min=\{RAIL_MIN\} max=\{RAIL_MAX\}/, 'the list hides and its edge drags, its bounds said to assistive technology');
  assert.match(floor, /useRemembered\(RAIL_SHOWN_KEY, '1'/, 'shown until the person hides it, and remembered');
  assert.match(floor, /factory \? <FactoryList factory=\{factory\} selected=\{selected\} \/> : <TopList page=\{page \?\? null\} \/>/);
  assert.match(floor, />Overview<\/To>[\s\S]*>All runs<\/To>[\s\S]*<span>Factories<\/span>[\s\S]*title="New factory"/);
  assert.match(floor, /\.\.\.factories\.filter\(\(f\) => !f\.builtIn\), \.\.\.factories\.filter\(\(f\) => f\.builtIn\)/, 'own factories first, The Nest last');
  assert.match(floor, /waiting > 0 && <span className="status-dot amber/, 'one dot only while something waits; idle draws nothing');
  assert.doesNotMatch(floor, /slice\(0,/, 'no factory is cut off at a count');
  assert.match(floor, /<To view=\{topView\(\)\}>Factories<\/To>/, 'the path\'s Factories goes back to the top-level page last shown');
  assert.doesNotMatch(floor, /All factories|className="back"/, 'a factory\'s list starts with its name; the path is the way back');
  const css = source('floor.css');
  assert.doesNotMatch(css, /\.wide\b/);
  const layouts = [...css.matchAll(/\.floor \.layout[^{]*\{([^}]*)\}/g)].map((m) => m[1]!).filter((body) => body.includes('grid-template-columns'));
  assert.deepEqual(layouts.map((body) => body.match(/grid-template-columns: ([^;]+);/)![1]), ['182px auto minmax(0, 1fr)', 'minmax(0, 1fr)'], 'one default width for the list, at every window width, or none when hidden');
  for (const file of ['WorkflowPage.tsx', 'AgentPage.tsx']) assert.match(source(file), /<Floor factory=\{owner\} section=/, file);
});

test('the home has no tabs: Overview carries the list of factories, All runs is a page of its own', () => {
  const home = source('FactoryHome.tsx');
  assert.doesNotMatch(home, /book-tabs|HomeTabs|directory'/);
  assert.match(home, /top === 'all' \? <AllRuns \/> : <OverviewDesk \/>/);
  assert.match(home, /<Directory \/>/);
  assert.match(home, /\{first && <CreateFirstFactory \/>\}/);
  assert.match(home, /useEffect\(\(\) => rememberTopPage\(top\), \[top\]\)/);
  assert.equal(existsSync(new URL('../src/factories/factories.css', import.meta.url)) && /fo-row|fd-directory|factories-overview/.test(source('factories.css')), false, 'the old overview\'s rules are gone');
});

test('the old tab addresses open the right page', () => {
  assert.deepEqual(parseViewPath('#/factories/directory'), { kind: 'factories' });
  assert.deepEqual(parseViewPath('#/factories/all'), { kind: 'factories', page: 'all' });
  assert.equal(viewPath({ kind: 'factories', page: 'all' }), '#/factories/all');
});

test("a factory's dot counts its runs waiting on the user and the arrivals its foreman asked about", () => {
  const counts = waitingByFactory([{ id: 'f1', runs: { waiting: 1 } }, { id: 'nest', runs: { waiting: 0 } }], [{ factory: 'f1', decision: 'asked' }, { factory: 'f1', decision: 'routed' }, { factory: 'gone', decision: 'asked' }]);
  assert.deepEqual([...counts], [['f1', 2], ['nest', 0]]);
});

test('the top-level page is remembered, the old page\'s runs tab carried over once, and each level\'s scroll kept', () => {
  const held = withStorage({ 'kestrel.factories.section': 'Runs' });
  assert.equal(lastTopPage(), 'all');
  assert.equal(held.has('kestrel.factories.section'), false, 'carried over once, then forgotten');
  rememberTopPage('overview');
  assert.equal(lastTopPage(), 'overview');
  withStorage({ 'kestrel.factories.section': 'Agents' });
  assert.equal(lastTopPage(), 'overview');
  withStorage();
  assert.equal(lastTopPage(), 'overview');
  assert.equal(savedScroll(levelOf(null)), 0);
  saveScroll(levelOf(null), 240.4);
  saveScroll(levelOf('f1'), 30);
  assert.equal(savedScroll('top'), 240);
  assert.equal(savedScroll('x.f1'), 30);
  delete (globalThis as { window?: unknown }).window;
});

test('run project IDs belong to the computer running the workflow', () => {
  const worker = { id: 'worker', name: 'Worker', projectId: 'there' };
  const project = { id: 'here', name: 'Configuration Management', folders: [], alsoOn: [worker] };
  const away = { ...project, away: true as const, alsoOn: undefined, elsewhere: { machines: [worker], repos: [], folders: [] } };
  const remote = { machine: worker.id, project: worker.projectId };
  assert.equal(runProject([project], remote), project);
  assert.equal(runProject([away], remote), away);
  assert.equal(runProject([project], { ...remote, machine: 'another' }), undefined);
  assert.equal(runProject([project], { ...remote, project: null }), undefined);
  assert.equal(runProject([project], { machine: 'local', project: 'here' }), project);
});

test('the list\'s width is the default until dragged, then the person\'s, within its bounds', () => {
  assert.equal(railWidth(''), RAIL_WIDTH);
  assert.equal(railWidth('nonsense'), RAIL_WIDTH);
  assert.equal(railWidth('240'), 240);
  assert.equal(railWidth('20'), RAIL_MIN);
  assert.equal(railWidth('9000'), RAIL_MAX);
  assert.equal(railWidth('200.6'), 201);
});
