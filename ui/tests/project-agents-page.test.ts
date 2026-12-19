import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, PROJECT_TABS, viewPath } from '@kestrel/server/routes';

const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

test('project agent pages keep their project tab, selected agent and add role in history', () => {
  assert.deepEqual(PROJECT_TABS.slice(-4), ['files', 'artifacts', 'agents', 'settings']);
  for (const path of ['#/project/wren/agents', '#/project/wren/agents/abc', '#/project/wren/agents/new/design', '#/project/wren/agents/describe', '#/project/wren/agents/choose']) {
    const view = parseViewPath(path);
    assert.equal(view.kind, 'project');
    assert.equal(viewPath(view), path);
  }
});

test('project agents use the account assignment function and the shared editor and selection', () => {
  const page = source('pages/ProjectAgentsTab.tsx');
  assert.match(page, /projectRoleAssignments\(roles/);
  assert.match(page, /<AgentEditor/);
  assert.match(page, /<ListingCheckbox/);
  assert.match(page, /No project agents yet/);
  assert.match(page, /<ListingControls selection=\{selection\}>/);
  assert.match(page, /<ListingActionButton label="Open"/);
  assert.match(page, /View sessions/);
  assert.doesNotMatch(page, /Copy assignments|project-agent-roster/);
  assert.match(page, /kept on this computer because the project has no repository remote/);
  assert.match(page, /actions\.createSession\(/);
  assert.match(page, /agent_propose/);
  assert.match(source('pages/ListPage.tsx'), /<ProjectPanel projectId=\{project.id\} tab="agents" shown><ProjectAgentsTab/);
});

test('the roster has one way in to creating an agent, which offers both methods', () => {
  const page = source('pages/ProjectAgentsTab.tsx');
  assert.equal(page.match(/Add an agent<\/span>/g)?.length, 1);
  assert.match(source('pages/ListPage.tsx'), /newLabel=\{agentsLanding \? 'New agent'/);
  assert.doesNotMatch(page, /go\('describe'\)\}>Describe an agent/);
  assert.doesNotMatch(page, /go\('new', role\.id\)/);
  assert.match(page, /onClick=\{\(\) => go\('new'\)\}/);
  assert.match(page, /onClick=\{\(\) => go\('describe'\)\}/);
  assert.match(page, /Creation methods/);
  assert.match(page, /createAgent\(/);
});
