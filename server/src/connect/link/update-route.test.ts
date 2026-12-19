// Update now from Settings → Connections (worker-nodes.md 4.2): `node.update` asked of a worker node of the account,
// through the remote calls every action uses; a stand-in answers, nothing is reached.
import { describe, expect, test, vi } from 'vitest';
import type { ComputerPublished } from '@kestrel/agent-contract/shared/computer-settings';
import type { ConnectDevice } from '@kestrel/agent-contract/shared/connect';
import { checkRequest } from '@kestrel/agent-contract/shared/connect-ops';
import { computerSettingRoute, computerWorktreesRoute, restartNodeRoute, updateNodeRoute } from './api.ts';
import type { KestrelConnect } from './connect.ts';
import type { RemoteAnswer } from './remote-sessions.ts';

/** Built at run time so the public-tree check does not see a key in the source. */
const FAKE_KEY = 'sk-' + 'ant-api03-' + 'abcdefghijklmnopqrstuvwxyz0123456789';

const device = (over: Partial<ConnectDevice>): ConnectDevice => ({ id: 'node-1', name: 'Worker node 1', kind: 'node', inAccount: true, connected: true, here: false, ...over });

function connect(devices: ConnectDevice[], answer: RemoteAnswer) {
  const asked: { machine: string; op: string; args?: unknown }[] = [];
  const fake = {
    view: () => ({ devices }),
    remote: {
      ask: async (machine: string, op: string, args?: unknown) => {
        asked.push({ machine, op, ...(args && Object.keys(args).length ? { args } : {}) });
        return answer;
      },
    },
  } as unknown as Pick<KestrelConnect, 'view' | 'remote'>;
  return { fake, asked };
}

describe('Update now on a worker node', () => {
  test('asks the node and answers what it said', async () => {
    const result = { to: '0.0.35', started: false, waitingFor: ['Fix login'], text: 'Worker node 1 is on 0.0.34; it updates to 0.0.35 when its sessions finish.' };
    const c = connect([device({})], { ok: true, result });
    expect(await updateNodeRoute(c.fake, 'node-1')).toEqual({ status: 200, body: result });
    expect(c.asked).toEqual([{ machine: 'node-1', op: 'node.update' }]);
  });

  test('a desktop, a device not in the account or an unknown one is not asked', async () => {
    const c = connect([device({ id: 'mini', name: 'Mac mini', kind: 'desktop' }), device({ id: 'new', inAccount: false })], { ok: true, result: null });
    expect(await updateNodeRoute(c.fake, 'mini')).toEqual({ status: 409, body: { error: 'Mac mini is not a worker node: it is updated as an app.' } });
    expect((await updateNodeRoute(c.fake, 'new')).status).toBe(409);
    expect((await updateNodeRoute(c.fake, 'gone')).status).toBe(409);
    expect(c.asked).toEqual([]);
  });

  test('a node that cannot be reached says so, naming it', async () => {
    const c = connect([device({})], { ok: false, reached: false, reason: 'no channel' });
    const answer = await updateNodeRoute(c.fake, 'node-1');
    expect(answer.status).toBe(503);
    expect(JSON.stringify(answer.body)).toContain('Worker node 1');
  });
});

describe("a computer's settings and Restart from Settings (sections 10 and 18)", () => {
  const published = {
    kind: 'node',
    settings: { name: 'Worker node 1', remoteStarts: true, agent: 'claude', model: '', mode: 'ask', autoReviews: false, projects: 'every', push: false, followDesktopVersion: true },
    fixed: { sandboxAllowed: 2, sandboxInherit: false, commitSigning: true },
    worktrees: [],
    worktreesTotal: 0,
    disk: null,
  };
  const takes = (held: unknown[]) => ({
    takeNodeAnswer: async (id: string, answer: unknown) => Boolean(held.push(['node', id, answer])),
    takeComputerAnswer: async (id: string, answer: unknown) => Boolean(held.push([id, answer])),
  });

  test('sends one key and one value, and holds what the computer answered in its record', async () => {
    const c = connect([device({})], { ok: true, result: published });
    const held: unknown[] = [];
    const answer = await computerSettingRoute(c.fake, takes(held), 'node-1', { key: 'push', value: false });
    expect(answer).toEqual({ status: 200, body: published });
    expect(c.asked).toEqual([{ machine: 'node-1', op: 'computer.settings.set', args: { key: 'push', value: false } }]);
    expect(held).toEqual([['node-1', published]]);
  });

  test('a key not on the list, one the kind has not, or a value out of range is refused here and not sent', async () => {
    const c = connect([device({}), device({ id: 'mini', name: 'Mac mini', kind: 'desktop' })], { ok: true, result: published });
    expect(await computerSettingRoute(c.fake, null, 'node-1', { key: 'colour', value: false })).toMatchObject({ status: 400 });
    expect(await computerSettingRoute(c.fake, null, 'node-1', { key: 'mode', value: 'bypass' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('never Bypass') } });
    expect(await computerSettingRoute(c.fake, null, 'node-1', { key: 'keepAwake', value: true })).toMatchObject({ status: 409 });
    expect(await computerSettingRoute(c.fake, null, 'mini', { key: 'push', value: true })).toMatchObject({ status: 409 });
    expect(await computerSettingRoute(c.fake, null, 'mini', { key: 'env', value: { name: 'TOKEN', value: FAKE_KEY } })).toMatchObject({ status: 400, body: { error: expect.stringContaining('secret') } });
    expect(c.asked).toEqual([]);
  });

  test("the computer's refusal is said in its words; one that cannot be reached is named", async () => {
    const refused = connect([device({})], { ok: false, reached: true, reason: 'OpenCode is not on Worker node 1.' });
    expect(await computerSettingRoute(refused.fake, null, 'node-1', { key: 'agent', value: 'opencode' })).toEqual({ status: 409, body: { error: 'OpenCode is not on Worker node 1.' } });
    const away = connect([device({})], { ok: false, reached: false, reason: 'no channel' });
    expect(JSON.stringify((await computerSettingRoute(away.fake, null, 'node-1', { key: 'push', value: true })).body)).toContain('Worker node 1');
  });

  test('this computer is set locally; a phone is refused as a target', async () => {
    const c = connect([device({ id: 'local', kind: 'desktop', here: true }), device({ id: 'phone', kind: 'phone' })], { ok: true, result: published });
    const setComputer = vi.fn(async () => ({ ...published, kind: 'desktop' }) as unknown as ComputerPublished);
    expect(await computerSettingRoute(c.fake, null, 'local', { key: 'keepAwake', value: true }, { setComputer })).toMatchObject({ status: 200 });
    expect(setComputer).toHaveBeenCalledWith('keepAwake', true);
    expect(await computerSettingRoute(c.fake, null, 'phone', { key: 'keepAwake', value: true })).toMatchObject({ status: 409 });
    expect(c.asked).toEqual([]);
  });

  test('a computer from before section 18 is asked the old operation for the keys it had, and told to update for the rest', async () => {
    const unrecognized = checkRequest({ op: 'old.missing', args: {} });
    if (unrecognized.ok) throw new Error('Expected an unknown operation');
    const old = { ok: false as const, reached: true, reason: unrecognized.reason.replace('old.missing', 'computer.settings.set') };
    const update = { restartWhenIdle: false };
    const asked: string[] = [];
    const fake = {
      view: () => ({ devices: [device({ id: 'old', name: 'Old Mac', kind: 'desktop' })] }),
      remote: { ask: async (_m: string, op: string) => (asked.push(op), op === 'computer.settings.set' ? old : { ok: true, result: update }) },
    } as unknown as Pick<KestrelConnect, 'view' | 'remote'>;
    const held: unknown[] = [];
    expect(await computerSettingRoute(fake, takes(held), 'old', { key: 'followDesktopVersion', value: false })).toEqual({ status: 200, body: update });
    expect(held).toEqual([['node', 'old', update]]);
    expect(await computerSettingRoute(fake, null, 'old', { key: 'crashReports', value: false })).toEqual({ status: 409, body: { error: 'Update Old Mac to change its settings from here.' } });
    expect(asked).toEqual(['computer.settings.set', 'node.settings.set', 'computer.settings.set']);
  });

  test("Remove on Storage asks the computer to remove the worktrees chosen; this computer's own locally", async () => {
    const result = { removed: 1, failed: [{ title: 'Fix login', reason: 'It has 2 uncommitted files.' }] };
    const c = connect([device({}), device({ id: 'local', kind: 'desktop', here: true })], { ok: true, result });
    expect(await computerWorktreesRoute(c.fake, 'node-1', { sessionIds: ['s1', 's2'] })).toEqual({ status: 200, body: result });
    expect(c.asked).toEqual([{ machine: 'node-1', op: 'computer.worktrees.remove', args: { sessionIds: ['s1', 's2'] } }]);
    const removeWorktrees = vi.fn(async () => result);
    expect(await computerWorktreesRoute(c.fake, 'local', { sessionIds: ['s1'] }, { removeWorktrees })).toEqual({ status: 200, body: result });
    expect(await computerWorktreesRoute(c.fake, 'node-1', { sessionIds: [] })).toMatchObject({ status: 400 });
  });

  test('Restart asks the node; never a desktop', async () => {
    const c = connect([device({}), device({ id: 'mini', name: 'Mac mini', kind: 'desktop' })], { ok: true, result: { text: 'Worker node 1 is restarting.' } });
    expect(await restartNodeRoute(c.fake, 'node-1')).toEqual({ status: 200, body: { text: 'Worker node 1 is restarting.' } });
    expect(await restartNodeRoute(c.fake, 'mini')).toMatchObject({ status: 409 });
    expect(c.asked).toEqual([{ machine: 'node-1', op: 'node.restart' }]);
  });
});
