// Which Vault secrets an MCP server's value may name (data/vault.ts, `mcpVaultChoices`): a binding is resolved on the
// computer that runs the session, so a secret shared only with a worker node is offered here too, marked as not held
// by this computer, and the project scope still decides what applies.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VaultItem } from '@kestrel/agent-contract/connect';
import { mcpVaultChoices, type VaultInventory } from '../src/data/vault-choices.ts';

const item = (id: string, access: string[], projects: string[] = []) => ({ id, name: id.toUpperCase(), access, projects }) as unknown as VaultItem;
const inventory = (items: VaultItem[]): VaultInventory => ({
  local: 'laptop',
  computers: [{ id: 'laptop', name: 'Laptop' }, { id: 'node', name: 'Worker' }],
  items,
  projects: [{ id: 'acct-infra', name: 'Infra', localId: 'infra' }, { id: 'acct-web', name: 'Web', localId: 'web' }],
});

test('a secret is offered whether or not the computers have it, and names the ones to share it with', () => {
  const choices = mcpVaultChoices(inventory([item('node-only', ['node'], ['acct-infra']), item('both', ['node', 'laptop'])]), ['infra'], ['laptop', 'node']);
  assert.deepEqual(choices.map(({ item, missing }) => [item.id, missing]), [['node-only', ['Laptop']], ['both', []]]);
});

test('the project scope decides which secrets apply: each of several projects must be covered', () => {
  const items = [item('infra', ['node'], ['acct-infra']), item('web', ['node'], ['acct-web']), item('two', ['node'], ['acct-web', 'acct-infra']), item('app-wide', ['node'])];
  const ids = (projects: 'all' | string[]) => mcpVaultChoices(inventory(items), projects, []).map(({ item }) => item.id);
  assert.deepEqual(ids(['infra']), ['infra', 'two', 'app-wide']);
  assert.deepEqual(ids(['infra', 'web']), ['two', 'app-wide']);
  // A server for every project starts in all of them, and a project's secret resolves only in that project.
  assert.deepEqual(ids('all'), ['app-wide']);
  // A project of another computer is listed under its account id.
  assert.deepEqual(ids(['acct-infra']), ['infra', 'two', 'app-wide']);
});

test('a project unknown to the account offers only app-wide secrets, and nothing is offered before the Vault is read', () => {
  const items = [item('scoped', ['node'], ['acct-infra']), item('app-wide', ['node'])];
  assert.deepEqual(mcpVaultChoices(inventory(items), ['gone'], []).map(({ item }) => item.id), ['app-wide']);
  assert.deepEqual(mcpVaultChoices(null, ['infra'], []), []);
});
