// What was seen, between two real desks of one account (seen-sync.ts through the Connect module, the fake
// service and its relay): a session read on the Mac mini is read in the laptop's window, and arrives so, before
// its head is listed; one the laptop's window marks read is read on the Mac mini without asking it; and marking
// unread travels too.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../project-store.ts';
import { sessionDot } from '@kestrel/agent-contract/shared/unread';
import { workflowClosedKey, workflowSeenKey } from '@kestrel/agent-contract/shared/account-seen';
import { workflowRef, workflowViewRevision } from '@kestrel/agent-contract/shared/pr-workflow';
import { until } from '../../test-agent.ts';
import { account, closeDesks, laptopWindow } from './two-desks.ts';

afterEach(closeDesks);

describe('what was seen, on two desks of one account', () => {
  it('shares the acknowledged revision of a workflow without marking its sibling or session read', async () => {
    const { mini, laptop } = await account();
    mini.fake.script = turn => turn.emit({ type: 'message', id: 'done', text: 'done', delta: 'done', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go' });
    await mini.settle();
    const choices = { order: 'skip' as const, ci: true, merge: false, pipeline: false, complete: false };
    for (const number of [17, 18]) await mini.workspace.setPRWorkflow(session.id, { choices, number, index: 1, status: 'working', line: 'Watching CI' }, null);
    const [first, sibling] = (await mini.workspace.prWorkflowLists())[session.id]!;
    const ref = workflowRef(session.id, first!);
    const key = workflowSeenKey(ref);
    const revision = workflowViewRevision(first!);
    const window = await laptopWindow(mini);
    expect((await window.post('/api/seen', { workflow: { sessionId: session.id, ref, revision } })).status).toBe(200);
    await mini.desk.held!.run();
    await mini.desk.seen!.run();
    await laptop.desk.replica!.run();
    expect(await laptop.workspace.seen.view()).toMatchObject({ [key]: revision });
    expect((await laptop.workspace.seen.view())[workflowSeenKey(workflowRef(session.id, sibling!))]).toBeUndefined();
    expect(sessionDot((await mini.workspace.state()).sessions.find(s => s.id === session.id)!, await mini.workspace.seen.view())).toBe('unread');
    await mini.workspace.setPRWorkflow(session.id, { ...first!, line: 'Checks passed' }, first);
    expect(workflowViewRevision((await mini.workspace.prWorkflowLists())[session.id]![0]!)).toBe(revision + 1);
    await window.post('/api/seen', { workflow: { sessionId: session.id, ref, revision: revision + 1 } });
    await window.post('/api/seen', { workflow: { sessionId: session.id, ref, revision } });
    expect((await mini.workspace.seen.view())[key]).toBe(revision + 1);
  });

  it("puts a finished workflow's card away on every desk, and refuses a workflow the session does not have", async () => {
    const { mini, laptop } = await account();
    mini.fake.script = turn => turn.emit({ type: 'message', id: 'done', text: 'done', delta: 'done', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go' });
    await mini.settle();
    const choices = { order: 'skip' as const, ci: true, merge: false, pipeline: false, complete: false };
    await mini.workspace.setPRWorkflow(session.id, { choices, number: 17, index: 1, status: 'working', line: 'Watching CI' }, null);
    const [flow] = (await mini.workspace.prWorkflowLists())[session.id]!;
    const ref = workflowRef(session.id, flow!);
    const window = await laptopWindow(mini);
    expect((await window.post('/api/seen', { workflowClosed: { sessionId: session.id, ref, closed: true } })).status).toBe(200);
    await mini.desk.held!.run();
    await mini.desk.seen!.run();
    await laptop.desk.replica!.run();
    expect((await laptop.workspace.seen.view())[workflowClosedKey(ref)]).toBe(1);
    expect((await window.post('/api/seen', { workflowClosed: { sessionId: session.id, ref: workflowRef(session.id, { id: 'nope' }), closed: true } })).status).toBe(409);
    expect((await window.post('/api/seen', { workflowClosed: { sessionId: session.id, ref } })).status).toBe(400);
  });

  it('a session read on the Mac mini arrives on the laptop already read, its mark applied before its head', async () => {
    const a = await account();
    const { laptop, mini } = a;
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go' });
    await mini.settle();
    await mini.workspace.seen.mark([session.id]);
    await mini.desk.held!.run();
    await mini.desk.seen!.run();

    const seenFirst = vi.spyOn(laptop.workspace.seen, 'takeAccount');
    const headsAfter = vi.spyOn(laptop.workspace.account, 'apply');
    await laptop.desk.replica!.run();

    const view = await laptop.workspace.view();
    const remote = view.sessions.find((s) => s.id === session.id)!;
    expect(remote.runsOn).toBe(mini.id());
    expect(sessionDot(remote, await laptop.workspace.seen.view())).toBe('none');
    expect(seenFirst.mock.invocationCallOrder[0]!).toBeLessThan(headsAfter.mock.invocationCallOrder[0]!);
  });

  it('the laptop’s window marks a Mac mini session read or unread, and the Mac mini follows, without being asked', async () => {
    const a = await account();
    const { laptop, mini } = a;
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go' });
    await mini.settle();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await until(async () => (await laptop.workspace.view()).sessions.some((s) => s.id === session.id), 'the laptop lists it');
    const there = async () => sessionDot((await mini.workspace.state()).sessions.find((s) => s.id === session.id)!, await mini.workspace.seen.view());
    expect(await there()).toBe('unread');

    const w = await laptopWindow(laptop);
    const asked = vi.spyOn(laptop.desk.remote, 'ask');
    expect((await w.post('/api/seen', { sessionIds: [session.id] })).status).toBe(200);
    await laptop.desk.seen!.run();
    await mini.desk.seen!.run();
    expect(await there()).toBe('none');
    expect(asked).not.toHaveBeenCalled();

    await w.post('/api/seen', { sessionIds: [session.id], unread: true });
    await laptop.desk.seen!.run();
    await mini.desk.seen!.run();
    expect(await there()).toBe('unread');
  });
});
