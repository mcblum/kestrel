// Which Vault secrets an MCP server's value may name (data/vault.ts, `mcpVaultChoices`): a binding is resolved on the
// computer that runs the session, so a secret shared only with a worker node is offered here too, marked as not held
// by this computer, and the project scope still decides what applies.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VaultItem } from '@kestrel/agent-contract/shared/vault';
import { mcpVaultChoices, type VaultInventory } from '../src/data/vault-choices.ts';

const item = (id: string, access: string[], projects: string[] = []) => ({ id, name: id.toUpperCase(), access, projects }) as unknown as VaultItem;
const inventory = (items: VaultItem[]): VaultInventory => ({
  local: 'laptop',
  computers: [{ id: 'laptop', name: 'Laptop' }, { id: 'node', name: 'Worker' }],
  items,
  projects: [{ id: 'acct-infra', name: 'Infra', localId: 'infra' }, { id: 'acct-web', name: 'Web', localId: 'web' }],
});

test('a secret shared only with another computer is offered, marked as not held here', () => {
  const choices = mcpVaultChoices(inventory([item('node-only', ['node'], ['acct-infra']), item('both', ['node', 'laptop'])]), 'infra');
  assert.deepEqual(choices.map(({ item, here }) => [item.id, here]), [['node-only', false], ['both', true]]);
});

test('the project scope still decides which secrets apply', () => {
  const items = [item('infra', ['node'], ['acct-infra']), item('web', ['node'], ['acct-web']), item('app-wide', ['node'])];
  assert.deepEqual(mcpVaultChoices(inventory(items), 'infra').map(({ item }) => item.id), ['infra', 'app-wide']);
  // A default server starts in every project, and a project's secret resolves only in that project: app-wide only.
  assert.deepEqual(mcpVaultChoices(inventory(items), null).map(({ item }) => item.id), ['app-wide']);
});

test('a project unknown to the account offers only app-wide secrets, and nothing is offered before the Vault is read', () => {
  assert.deepEqual(mcpVaultChoices(inventory([item('scoped', ['node'], ['acct-infra']), item('app-wide', ['node'])]), 'gone')
    .map(({ item }) => item.id), ['app-wide']);
  assert.deepEqual(mcpVaultChoices(null, 'infra'), []);
});

test('without an account computer nothing counts as held here', () => {
  assert.deepEqual(mcpVaultChoices({ ...inventory([item('x', ['laptop'])]), local: null }, null).map(({ here }) => here), [false]);
});

test('for another computer’s server, held means shared with that computer, and its own project ids are not mapped here', () => {
  const items = [item('infra', ['node'], ['acct-infra']), item('laptop-only', ['laptop']), item('app-wide', ['node', 'laptop'])];
  // A default server there: app-wide only, held by whether that computer has it.
  assert.deepEqual(mcpVaultChoices(inventory(items), null, 'node').map(({ item, here }) => [item.id, here]), [['laptop-only', false], ['app-wide', true]]);
  // A server kept to one of its projects: every secret, and that computer refuses one out of the project's scope.
  assert.deepEqual(mcpVaultChoices(inventory(items), 'node-project-7', 'node').map(({ item }) => item.id), ['infra', 'laptop-only', 'app-wide']);
});
