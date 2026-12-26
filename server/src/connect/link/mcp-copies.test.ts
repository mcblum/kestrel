// The same server in other apps' files on two computers, over real desks: grouped without comparing a secret between them,
// brought in once with every copy covered, and a computer that cannot be asked said by name.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { foundGroups, type McpFoundServer, type McpFoundThere } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import type { importableConfigs } from '../../claude-config.ts';
import { mcpServersRoute, type McpServersApi } from '../../mcp-servers/api.ts';
import type { CoverResult } from '../../mcp-servers/cover-copies.ts';
import { FoundServers } from '../../mcp-servers/found.ts';
import { account, closeDesks, type Desk } from './two-desks.ts';

afterEach(closeDesks);

type Entry = ReturnType<typeof importableConfigs>[number];
const SECRET = 'fixture-value-for-both-01';
const entry = (name: string, scope: Entry['server']['scope'], config: Record<string, unknown> = {}): Entry => {
  const full = { command: 'npx', args: ['files-mcp'], env: { API_TOKEN: SECRET }, ...config };
  return { server: { name, scope, kind: 'stdio', where: 'npx', config: full }, raw: full, folder: null };
};

/** A desk whose other apps have these, never the ones of the computer the test runs on. */
function having(d: Desk, ...entries: Entry[]) {
  const found = new FoundServers({ store: () => d.mcp, projects: async () => [], keptOff: () => [], setup: d.workspace, discover: () => entries });
  Object.defineProperty(d.runtime, 'mcpFound', { value: found });
  const api: McpServersApi = { store: d.mcp, vault: () => null, found, statuses: d.runtime.mcpStatuses, readWithinMs: 3000, perform: (op, args, at, timeoutMs) => d.runtime.held.perform(op, args as never, { at, ...(timeoutMs ? { timeoutMs } : {}) }) };
  return async <T,>(method: string, path: string, body: object = {}): Promise<T> => (await mcpServersRoute(['api', 'mcp-servers', ...path.split('/')], method, async () => body as Record<string, unknown>, api))!.body as T;
}
const started = async (d: Desk) => (await d.mcp.forSession({ loadSettings: true, mcpServers: ['files', 'Files'] }, null, [entry('Files', 'codex').server], null)).mcpServers;

describe('copies on two computers', () => {
  it('are one group that nobody can say agrees, brought in once, with the server where it is asked to be', async () => {
    const { relay, laptop, mini } = await account({}, { mcpServers: true });
    const call = having(laptop, entry('files', 'user'));
    having(mini, entry('Files', 'codex'));
    const read = async () => Promise.all([laptop, mini].map(async (d) => ({ computer: d.id(), servers: ((await call<McpFoundThere>('GET', `found/${d.id()}`)) as { servers: McpFoundServer[] }).servers })));
    const [group, ...rest] = foundGroups(await read());
    expect(rest).toEqual([]);
    expect(group).toMatchObject({ agree: 'unknown', differs: ['name'], variants: [{ copies: [{ computer: laptop.id() }] }, { copies: [{ computer: mini.id() }] }] });
    const copies = group!.variants.flatMap((v) => v.copies).map(({ computer, found }) => ({ computer, key: found.key, seen: found.seen! }));
    const brought = await call<CoverResult & { name: string; id: string }>('POST', `found/${laptop.id()}/bring`, { ...copies[0], covers: [copies[1]], run: [mini.id()] });
    expect(brought).toMatchObject({ name: 'files', covered: [{ computer: mini.id(), key: copies[1]!.key }], left: [], missing: [] });
    expect((await read()).map((r) => r.servers)).toEqual([[], []]);
    // It runs there with the value that computer's own file had, and its copy is not started beside it.
    expect(await started(mini)).toEqual({ files: { command: 'npx', args: ['files-mcp'], env: { API_TOKEN: SECRET } } });
    expect(JSON.stringify([brought, relay.carried, await laptop.mcp.book.book(), await mini.mcp.book.book()])).not.toContain(SECRET);
    await laptop.mcp.remove(brought.id);
    for (let i = 0; i < 2; i++) for (const d of [laptop, mini]) await d.desk.mcpSync!.run();
    expect((await read()).map((r) => r.servers.length)).toEqual([1, 1]);
  });

  it('leave a copy where its computer could not be asked, with why, and a next try finishes', async () => {
    const { laptop, mini } = await account({}, { mcpServers: true });
    const call = having(laptop, entry('files', 'user'));
    having(mini, entry('Files', 'codex'));
    const servers = async (d: Desk) => ((await call<McpFoundThere>('GET', `found/${d.id()}`)) as { servers: McpFoundServer[] }).servers;
    const [mine] = await servers(laptop), [theirs] = await servers(mini);
    const copy = { computer: mini.id(), key: theirs!.key, seen: theirs!.seen! };
    const perform = vi.spyOn(laptop.runtime.held, 'perform').mockRejectedValueOnce(new Refused('A phone cannot ask for "mcp.cover": it is not something Kestrel Connect does.'));
    const brought = await call<CoverResult & { id: string; pin: string }>('POST', `found/${laptop.id()}/bring`, { key: mine!.key, seen: mine!.seen, covers: [copy] });
    expect(brought.left).toEqual([{ computer: mini.id(), key: theirs!.key, reason: expect.stringMatching(/older Kestrel/) }]);
    perform.mockRestore();
    expect(await servers(mini)).toHaveLength(1);
    expect(await call<CoverResult>('POST', `${brought.id}/cover`, { pin: brought.pin, copies: [copy] })).toEqual({ covered: [{ computer: mini.id(), key: theirs!.key }], left: [], missing: [] });
    await expect(call('POST', `${brought.id}/cover`, { pin: 'b'.repeat(32), copies: [copy], run: [mini.id()] })).rejects.toThrow('changed since it was shown');
    // Not asked to run there: its sessions go on with the copy.
    expect(Object.keys(await started(mini))).toEqual(['Files']);
  });
});
