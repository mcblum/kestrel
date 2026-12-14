import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, PROJECT_TABS, viewPath } from '@kestrel/server/routes';

const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

test('project agent pages keep their project tab, selected agent and add role in history', () => {
  assert.deepEqual(PROJECT_TABS.slice(-3), ['files', 'agents', 'settings']);
  for (const path of ['#/project/wren/agents', '#/project/wren/agents/abc', '#/project/wren/agents/new/design', '#/project/wren/agents/describe']) {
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
  assert.match(page, /<SelectAll/);
  assert.match(page, /No project agents yet/);
  assert.match(page, /kept on this computer because the project has no repository remote/);
  assert.match(page, /openTeach\([^]*agent_propose/);
});
