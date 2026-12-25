// The Connect routes that act on something of one computer have six or seven path parts. They are asked for here through
// `connectRoute`, the entry the server uses: its bound on the length once kept every one of them from its handler, and the
// window said a newer server was needed (removing the worktrees of another computer).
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

test('asks another computer to remove its worktrees', async () => {
  const { ask } = asking({});

  expect(await ask(['worktrees', 'remove'], 'POST', {})).not.toBeNull();
});

test('has no route for a longer path, or for a long one that is no computer\'s', async () => {
  const { ask } = asking({});

  expect(await ask(['worktrees', 'remove', 'more', 'still'], 'POST')).toBeNull();
  expect(await connectRoute(['api', 'connect', 'requests', 'a', 'open', 'more'], 'POST', async () => ({}), connect)).toBeNull();
});
