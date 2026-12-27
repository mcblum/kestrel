import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { WorktreeLists } from './worktree-list.ts';

it('measures a worktree again only when it is due or asked afresh, and never keeps a measuring that failed', async () => {
  let now = 1_000_000;
  let answer: number | null = null;
  const measured: string[] = [];
  const path = mkdtempSync(join(tmpdir(), 'kestrel-size-'));
  const session = { id: 's1', title: 'One', state: 'done', worktreePath: path, branch: 'one', createdAt: 1, updatedAt: 1, startedIn: null };
  const lists = new WorktreeLists({
    state: async () => ({ sessions: [session], projects: [], archived: { sessions: [], projects: [] } }) as unknown as WorkspaceState,
    now: () => now,
    mainCheckoutOf: () => null,
    checkoutOf: async () => ({ checkout: path, branch: 'one' }),
    discard: async () => undefined,
    idleDays: async () => 7,
    measure: async (at) => (measured.push(at), answer),
  });
  const bytes = async (refresh = false) => (await lists.list(refresh)).rows[0]!.bytes;
  expect(await bytes()).toBeNull();
  answer = 5;
  now += 61_000;
  expect(await bytes()).toBe(5);
  answer = 6;
  now += 61_000;
  expect(await bytes()).toBe(5);
  expect(await bytes(true)).toBe(6);
  answer = 7;
  now += 11 * 60_000;
  expect(await bytes()).toBe(7);
  expect(measured).toHaveLength(4);
});
