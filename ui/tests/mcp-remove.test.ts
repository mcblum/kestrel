// Remove on an MCP server's page (data/mcp-remove.ts): a DELETE answered 204, which `call` gives as undefined, counts as
// removed, so the page refreshes and goes back; a refusal does not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteServer, removeServer } from '../src/data/mcp-remove.ts';

const act = async <T>(work: () => Promise<T>): Promise<T | undefined> => { try { return await work(); } catch { return undefined; } };

test('a 204 answer counts as removed', async () => {
  const asked: string[] = [];
  const call = async (path: string, init?: RequestInit) => { asked.push(`${init?.method} ${path}`); return undefined; };
  assert.equal(await removeServer('/api/connect/devices/node-2/mcp-servers', 'my server', { call, act, say: () => assert.fail('nothing to say') }), true);
  assert.deepEqual(asked, ['DELETE /api/connect/devices/node-2/mcp-servers/my%20server']);
});

test('a refusal is not removed', async () => {
  const call = async () => { throw new Error('No MCP server named x.'); };
  assert.equal(await removeServer('/api/mcp-servers', 'x', { call, act, say: () => assert.fail('nothing to say') }), false);
});

test('a removal whose values are left is still removed, and says so', async () => {
  const said: string[] = [];
  const call = async () => ({ valuesLeft: true, message: 'Removed x. Its secret values could not be deleted from worker-a yet.' });
  assert.equal(await removeServer('/api/mcp-servers', 'x', { call, act, say: (text) => said.push(text) }), true);
  assert.deepEqual(said, ['Removed x. Its secret values could not be deleted from worker-a yet.']);
});

test('a bulk Remove row says when values are left, here or on another computer, and nothing on a 204', async () => {
  const asked: string[] = [];
  const left = { valuesLeft: true, message: 'Removed x. Its secret values could not be deleted from this computer yet.' };
  const call = async (path: string, init?: RequestInit) => { asked.push(`${init?.method} ${path}`); return path.endsWith('/x') ? left : undefined; };
  assert.equal(await deleteServer(call, '/api/mcp-servers', 'x'), left.message);
  assert.equal(await deleteServer(call, '/api/connect/devices/node-2/mcp-servers', 'y'), null);
  assert.deepEqual(asked, ['DELETE /api/mcp-servers/x', 'DELETE /api/connect/devices/node-2/mcp-servers/y']);
});
