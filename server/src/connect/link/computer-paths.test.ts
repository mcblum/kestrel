// The Connect routes that act on something of one computer have six or seven path parts. They are asked for here through
// `connectRoute`, the entry the server uses: its bound on the length once kept every one of them from its handler, and the
// window said a newer server was needed (saving, removing and testing an MCP server on another computer, and removing its worktrees).
import { expect, test } from 'vitest';
import { connectRoute, type PerformAt } from './api.ts';
import type { KestrelConnect } from './connect.ts';

const NODE = 'node-1';
const connect = {
  accountRequest: <T>(run: () => T): T => run(),
  view: () => ({ devices: [{ id: NODE, name: 'Worker', kind: 'node', inAccount: true, here: false }] }),
} as unknown as KestrelConnect;

function asking(answer: unknown) {
  const asked: { op: string; args: unknown; at: string }[] = [];
  const perform: PerformAt = async (op, args, at) => {
    asked.push({ op, args, at });
    return answer;
  };
  const ask = (path: string[], method: string, body: Record<string, unknown> = {}) =>
    connectRoute(['api', 'connect', 'devices', NODE, ...path], method, async () => body, connect, undefined, perform);
  return { asked, ask };
}

test('saves a change to an MCP server of another computer', async () => {
  const { asked, ask } = asking({ name: 'monitoring' });
  const server = { kind: 'stdio', command: 'run' };

  expect(await ask(['mcp-servers', 'monitoring'], 'PUT', server)).toEqual({ status: 200, body: { name: 'monitoring' } });
  expect(asked).toEqual([{ op: 'mcp.save', args: { name: 'monitoring', server }, at: NODE }]);
});

test('removes an MCP server of another computer', async () => {
  const { asked, ask } = asking({ removed: 'monitoring', valuesLeft: false });

  expect(await ask(['mcp-servers', 'monitoring'], 'DELETE')).toEqual({ status: 204 });
  expect(asked).toEqual([{ op: 'mcp.remove', args: { name: 'monitoring' }, at: NODE }]);
});

test('tests an MCP server on another computer', async () => {
  const { asked, ask } = asking({ ok: true, tools: [] });

  expect(await ask(['mcp-servers', 'monitoring', 'test'], 'POST')).toEqual({ status: 200, body: { ok: true, tools: [] } });
  expect(asked).toEqual([{ op: 'mcp.test', args: { name: 'monitoring' }, at: NODE }]);
});

test('asks another computer to remove its worktrees', async () => {
  const { ask } = asking({});

  expect(await ask(['worktrees', 'remove'], 'POST', {})).not.toBeNull();
});

test('has no route for a longer path, or for a long one that is no computer\'s', async () => {
  const { ask } = asking({});

  expect(await ask(['mcp-servers', 'monitoring', 'test', 'more'], 'POST')).toBeNull();
  expect(await connectRoute(['api', 'connect', 'requests', 'a', 'open', 'more'], 'POST', async () => ({}), connect)).toBeNull();
});
