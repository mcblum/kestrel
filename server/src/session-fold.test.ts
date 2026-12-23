import { afterEach, expect, it, vi } from 'vitest';
import { account, closeDesks, laptopWindow } from './connect/link/two-desks.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { sqlitePersistence } from './persistence/sqlite.ts';
import { until } from './test-agent.ts';
import { startLinkOf } from '@kestrel/agent-contract/core';
import { Workspace } from './workspace.ts';

afterEach(closeDesks);

it.each([memoryPersistence, () => sqlitePersistence(':memory:')])('folds a spawned tree and detaches it transactionally', async (makeDb) => {
  const ws = new Workspace(makeDb());
  for (const id of ['app', 'docs']) await ws.addProject({ id, name: id, path: '/' + id, isGit: true });
  await ws.addSession({ id: 'lead', agent: 'claude', title: 'Release', startedIn: 'app' });
  const child = await ws.spawn('lead', { projectId: 'docs', title: 'Write the guide' });
  const { children: [part] } = await ws.delegate(child.id, [{ projectId: 'docs', brief: 'Index' }]);
  await expect(ws.foldSession(part!.id, child.id)).rejects.toThrow(/cycle/);
  const limits = await ws.limits.current();
  await ws.limits.set({ ...limits, maxDepth: 1 });
  await expect(ws.foldSession('lead', child.id)).rejects.toThrow(/deep/);
  await ws.limits.set({ ...limits, maxLiveSessionsPerTree: 1 });
  await expect(ws.foldSession('lead', child.id)).rejects.toThrow(/live sessions/);
  await ws.limits.set(limits);
  await ws.foldSession('lead', child.id);
  const state = await ws.state();
  const link = state.links.find((l) => l.childId === child.id)!;
  expect(link).toMatchObject({ kind: 'delegate', parentId: 'lead' });
  expect(startLinkOf(child.id, state.links)).toBeUndefined();
  expect(state.workstreams[0]?.sessionIds).toEqual(['lead', child.id]);
  await expect(ws.foldSession('lead', child.id)).rejects.toThrow(/already has a parent/);
  await expect(ws.detachFold(child.id, 'fold|old')).rejects.toThrow();
  await ws.renameWorkstream(state.workstreams[0]!.id, 'Keep this workstream');
  await ws.setWorkstreamObjective(state.workstreams[0]!.id, 'Finish documentation');
  await ws.detachFold(child.id, link.id);
  expect((await ws.state()).links).toEqual(state.links.filter((l) => l.id !== link.id));
  expect((await ws.state()).workstreams[0]).toMatchObject({ id: state.workstreams[0]!.id, name: 'Keep this workstream', objective: 'Finish documentation', sessionIds: ['lead'] });
});

it('requires approval even in Auto, confirms on both computers, reports the running turn and detaches', async () => {
  const { laptop, mini } = await account();
  mini.fake.hold = true;
  const child = await mini.runtime.start({ agent: 'codex', projectId: null, prompt: 'Independent work', byUser: true });
  await mini.fake.settled();
  await mini.desk.held!.run();
  await laptop.desk.replica!.run();
  const lead = await laptop.runtime.start({ agent: 'claude', projectId: null, prompt: 'Lead', permission: 'auto' });
  await laptop.settle();
  const tools = laptop.runtime.delegation.hostFor(lead.id);
  const decide = async (optionId: 'allow' | 'deny') => {
    const result = tools.foldSession({ session: child.id });
    const card = () => laptop.runtime.overlay(lead.id)?.messages.find((m) => m.input?.tool === 'fold_session' && !m.input.resolved)?.input;
    await until(() => !!card(), 'the folding approval');
    expect(card()!.detail).toContain('Mac mini');
    expect(card()!.detail).toContain('MacBook Pro');
    await laptop.runtime.answer(lead.id, card()!.id, { optionId });
    return result;
  };
  expect(await decide('deny')).toMatchObject({ text: expect.stringContaining('declined') });
  expect((await mini.workspace.elsewhere()).parents).toHaveLength(0);
  const port = laptop.runtime.elsewhere!;
  const send = port.ask.bind(port);
  const lostAck = vi.spyOn(port, 'ask').mockImplementationOnce(async (...args) => {
    expect((await send(...args)).ok).toBe(true);
    return { ok: false, reached: false, late: true, reason: 'Acknowledgement timed out.' };
  });
  expect(await decide('allow')).toMatchObject({ isError: true });
  expect((await laptop.workspace.elsewhere()).children).toHaveLength(0);
  lostAck.mockRestore();
  const result = await decide('allow');
  expect(result.text).toContain('Folded');
  const link = (await mini.workspace.state()).links.find((l) => l.childId === child.id)!;
  expect(link.parentId).toBe(lead.id);
  expect(startLinkOf(child.id, [link])).toBeUndefined();
  expect((await laptop.workspace.view()).links.find((l) => l.childId === child.id)).toMatchObject({ parentId: lead.id });
  expect((await tools.sessionStatus({ id: child.id })).text).toContain(child.id);
  expect((await tools.sendNote({ session: child.id, note: 'Include the tests.' })).isError).toBeFalsy();
  mini.fake.turns[0]!.done();
  await mini.settle();
  await laptop.settle();
  expect(laptop.fake.turns.some((t) => t.text.includes(child.id))).toBe(true);
  const menu = await laptopWindow(mini, true);
  const remote = mini.runtime.elsewhere!;
  const offline = vi.spyOn(remote, 'ask').mockResolvedValue({ ok: false, reached: false, reason: 'offline' });
  const detached = await menu.call('DELETE', `/api/folds/${child.id}/${encodeURIComponent(link.id)}`);
  expect(detached.status).toBe(200);
  expect((await mini.workspace.elsewhere()).releases).toHaveLength(1);
  await mini.runtime.elsewhereReports.flush();
  expect((await mini.workspace.elsewhere()).releases).toHaveLength(1);
  offline.mockRestore();
  await mini.runtime.elsewhereReports.flush();
  expect((await mini.workspace.elsewhere()).parents).toHaveLength(0);
  expect((await laptop.workspace.elsewhere()).children).toHaveLength(0);
  expect((await laptop.workspace.state()).workstreams[0]?.sessionIds).toEqual([lead.id]);
  const undo = { ...detached.body as object, foldId: link.id.split('|').at(-1) };
  expect((await menu.post(`/api/folds/${child.id}`, undo)).status).toBe(204);
  expect((await laptop.workspace.elsewhere()).children[0]?.parentId).toBe(lead.id);

  const refused = vi.spyOn(remote, 'ask').mockResolvedValue({ ok: false, reached: true, reason: 'Unknown session.detachFold method' });
  const release = { machine: (await mini.workspace.elsewhere()).parents[0]!.machine.id, childId: child.id, foldId: 'older-fold', side: 'parent' as const };
  await mini.workspace.updateElsewhere((r) => ({ ...r, releases: [release] }));
  await mini.runtime.elsewhereReports.flush();
  expect((await mini.workspace.elsewhere()).releases ?? []).toHaveLength(0);
  await mini.runtime.elsewhereReports.flush();
  expect(refused.mock.calls.filter(([, method]) => method === 'session.detachFold')).toHaveLength(1);
  refused.mockRestore();
});

it('rejects an incoming fold after the child was archived', async () => {
  const ws = new Workspace(memoryPersistence());
  await ws.addSession({ id: 'child', agent: 'claude', title: 'Done', startedIn: null, state: 'done' });
  await ws.setArchived('session', 'child', true);
  await expect(ws.acceptRemoteFold({ childId: 'child', parentId: 'lead', parentTitle: 'Lead', machine: { id: 'peer', name: 'Peer' }, depth: 0, foldId: 'token' })).rejects.toThrow(/archived/);
  expect((await ws.elsewhere()).parents).toHaveLength(0);
});

it('expires an unconfirmed fold without expiring an outstanding ask', async () => {
  const ws = new Workspace(memoryPersistence());
  const expired = { whoId: 'a', targetId: 'b', targetTitle: 'B', machine: { id: 'peer', name: 'Peer' }, at: Date.now() - 6 * 60_000 };
  await ws.updateElsewhere((r) => ({ ...r, expects: [{ ...expired, as: 'fold' }, { ...expired, as: 'asker' }] }));
  expect((await ws.elsewhere()).expects.map((e) => e.as)).toEqual(['asker']);
});
