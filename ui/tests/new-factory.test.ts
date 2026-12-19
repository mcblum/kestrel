// New factory and Change factory (design/new-factory): the two ways and their addresses, every project listed with the
// one wording for a project with no remote, the starting descriptions from the one shared list, the drafting session's
// page watching the store's live copy, the proposal's review with room for every stage number, the change editors under
// the one Save bar, the links back to a draft, and the echo proposal cards gone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, viewPath } from '@kestrel/server/routes';
import { FACTORY_STARTERS, starterFill } from '@kestrel/server/factory-starters';
import { NO_REPOSITORY_WORDS, factoryProjectChoice } from '@kestrel/agent-contract/shared/account-factories';
import { draftPhase } from '@kestrel/agent-contract/shared/factory-draft';

const source = (file: string) => readFileSync(new URL(`../src/factories/${file}`, import.meta.url), 'utf8');

test('the ways, a draft and its proposal, and a change section are addresses that survive a reload', () => {
  for (const path of ['#/factories/new', '#/factories/new/manual', '#/factories/new/describe', '#/factories/drafts/s1', '#/factories/drafts/s1/review', '#/factories/x/f1/change/agents', '#/factories/x/f1/change/describe']) {
    assert.equal(viewPath(parseViewPath(path)), path);
  }
  assert.deepEqual(parseViewPath('#/factories/drafts/s1/review'), { kind: 'factories', draft: 's1', review: true });
  const route = source('FactoriesRoute.tsx');
  assert.match(route, /<DraftPage key=\{view\.draft\} session=\{view\.draft\} review=\{view\.review === true\} \/>/);
  assert.match(route, /<NewFactory way=\{view\.way\} \/>/);
});

test('New factory offers two equal ways, and Create factory makes the factory at once and opens it', () => {
  const page = source('NewFactory.tsx');
  assert.match(page, /Build it by hand/);
  assert.match(page, /Describe it to an agent/);
  assert.match(page, /const made = await createFactory\(\{ name: name\.trim\(\), purpose: purpose\.trim\(\), projects \}\);[\s\S]*openView\(\{ kind: 'factories', factory: made\.id \}\)/);
  for (const key of ['name', 'purpose', 'projects']) assert.match(page, new RegExp(`useRemembered\\(\`\\$\\{DRAFT\\}\\.${key}\``));
  assert.match(source('FactoryHome.tsx'), /Define the steps yourself or describe the work and have an agent draft them for you\./);
});

test('no echo proposal card is left: New factory and Change factory save directly, and RouteForm keeps start and move only', () => {
  for (const file of ['NewFactory.tsx', 'ChangeFactory.tsx', 'RouteForm.tsx']) assert.doesNotMatch(source(file), /Factory proposal|Draft proposal|Approve factory|Approve change/, file);
  const routes = source('RouteForm.tsx');
  assert.match(routes, /export function RouteForm/);
  assert.doesNotMatch(routes, /export function ChangeFactory/);
});

test('every registered project is listed; one with no remote is disabled with the one wording', () => {
  assert.deepEqual(factoryProjectChoice([]), { key: null, reason: NO_REPOSITORY_WORDS });
  const list = source('ProjectChecklist.tsx');
  assert.match(list, /factoryProjectChoice\(p\.keys\)/);
  assert.match(list, /disabled=\{!r\.key\}/);
  assert.match(list, /Also in/);
  assert.doesNotMatch(list, /No Git remote/);
});

test('the starting descriptions come from the one list; one fills an empty box and waits over other text', () => {
  const describe = source('DescribeFactory.tsx');
  assert.match(describe, /FACTORY_STARTERS\.map/);
  assert.match(describe, /starterFill\(text, s\)/);
  assert.match(describe, /Replace your description\?/);
  assert.match(describe, /Keep my text/);
  assert.equal(starterFill('', FACTORY_STARTERS[0]!).kind, 'fill');
  assert.equal(starterFill('Mine', FACTORY_STARTERS[0]!).kind, 'ask');
  assert.match(describe, /useRemembered\(`describe\.\$\{scope\}\.text`/);
});

test("the drafting page watches the session's live copy in the store and says it is starting until the agent speaks", () => {
  const data = source('draftsData.ts');
  assert.match(data, /useEffect\(\(\) => actions\.watch\(session\), \[session\]\)/);
  assert.match(data, /useApp\(\(s\) => s\.live\.get\(session\)\)/);
  assert.match(data, /s\.factories\?\.drafts/);
  const pages = source('DraftPages.tsx');
  assert.match(pages, /Starting session…/);
  assert.match(pages, /Agent working…/);
  assert.match(pages, /<ThinkingMark/);
  assert.match(pages, /Review proposal/);
  assert.match(pages, /Ask again/);
  for (const state of ['drafting', 'ready', 'revising', 'applied', 'discarded'] as const) {
    assert.ok(['working', 'ready', 'no-draft', 'ended'].includes(draftPhase({ state, draft: null, working: false, note: null })));
  }
});

test('the proposal reads as a factory, keeps the note under it, and gives every stage number room', () => {
  const pages = source('DraftPages.tsx');
  assert.match(pages, /Approve and create/);
  assert.match(pages, /Approve and apply/);
  assert.match(pages, /Send revision note/);
  assert.match(pages, /useRemembered\(`draft\.\$\{r\.session\}\.note`/);
  assert.match(pages, /className="nf-ordinal"/);
  const css = readFileSync(new URL('../src/factories/new-factory.css', import.meta.url), 'utf8');
  assert.match(css, /\.nf-ordinal \{ min-width: 22px; height: 22px; padding: 0 6px;/);
});

test('each change section has its editor by hand under the one Save bar, beside asking an agent', () => {
  const change = source('ChangeFactory.tsx');
  for (const name of ['ProjectsEditor', 'AgentsEditor', 'WorkflowsEditor', 'ForemanEditor']) assert.match(change, new RegExp(`function ${name}`));
  assert.equal(change.match(/<SaveBar\b/g)?.length, 1);
  assert.match(change, /useSaveDraft\(/);
  assert.match(change, /Ask an agent/);
  assert.match(change, /changeFactory\(f\.id, \{ projects: picked \}\)/);
  assert.match(source('changeSections.ts'), /useRemembered\(`change\.\$\{factory\}\.section`/);
  assert.match(source('changeSections.ts'), /`Manage \$\{CHANGE_SECTIONS\[section\]\.toLowerCase\(\)\}`/);
});

test('the overview and the factory link back to a draft under way or ready', () => {
  assert.match(source('FactoryHome.tsx'), /<DraftLink factory=\{null\} \/>/);
  assert.match(source('FactoryPages.tsx'), /<DraftLink factory=\{f\.id\} \/>/);
});
