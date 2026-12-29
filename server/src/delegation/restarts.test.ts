// What a restart of the server keeps of a tree of sessions, and an archived workstream coming back.
import { describe, expect, it } from 'vitest';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { delegationTests, quiet, world } from './delegation-test-support.ts';

delegationTests();

describe('a tree in flight when the server restarts', () => {
  it('marks every session interrupted, keeps the links and the workstream, and resumes the orchestrator', async () => {
    const w = await world();
    w.agents.hold = true;
    w.agents.script = async (turn) => {
      if (turn.text === 'both') await turn.options.tools.delegate({ tasks: [{ project: 'repoA', brief: 'Child A' }, { project: 'repoB', brief: 'Child B' }] });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', permission: 'auto' });
    await quiet(async () => w.agents.starts.filter((s) => s.prompt.startsWith('Child')).length === 2);
    await w.settle();
    await w.runtime.shutdown();

    const agents2 = new FakeAgents();
    const ws2 = new Workspace(w.db);
    const rt2 = new SessionRuntime(ws2, { claude: agents2.adapter() }, w.data);
    expect(await rt2.recoverAfterRestart()).toBe(3);
    const state = await ws2.state();
    expect(state.sessions.map((s) => s.state)).toEqual(['interrupted', 'interrupted', 'interrupted']);
    expect(state.links).toHaveLength(2);
    expect(state.workstreams.map((x) => x.sessionIds.length)).toEqual([3]);
    await rt2.reply(parent.id, 'carry on');
    await agents2.settled();
    expect(agents2.resumes).toHaveLength(1);
    expect(agents2.resumes[0]!.options.tools).toBeDefined();
  });
});

describe('an archived workstream', () => {
  it('comes back when the user sends a new message in one of its sessions, and the session says so; news from an agent leaves it archived', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'split') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'split', permission: 'auto' });
    await w.settle();
    const workstream = (await w.workspace.state()).workstreams[0]!;
    await w.workspace.archiveWorkstream(workstream.id);
    // A message from another session (not typed by the user) does not restore it.
    await w.runtime.reply(parent.id, 'news from a worker', {}, { fromAgent: true });
    await w.settle();
    expect((await w.workspace.state()).archivedWorkstreams.map((x) => x.id)).toEqual([workstream.id]);
    await w.runtime.reply(parent.id, 'one more thing');
    await w.settle();
    const state = await w.workspace.state();
    expect(state.archivedWorkstreams).toEqual([]);
    expect(state.workstreams.map((x) => x.id)).toEqual([workstream.id]);
    const notices = w.runtime.overlay(parent.id)!.messages.filter((m) => m.text === 'Workstream restored to active work.');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.notice).toBe('info');
  });
});

describe('what a restart must not lose', () => {
  it('a spawned session is still held to its worktree when it resumes', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'spawn one') await turn.options.tools.spawn({ project: 'repoB', brief: 'Unrelated task' });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'spawn one', permission: 'auto' });
    await quiet(async () => w.agents.starts.some((s) => s.prompt === 'Unrelated task'));
    await w.settle();
    const spawned = (await w.workspace.state()).sessions.find((s) => s.id !== parent.id)!;
    // No link says another session started it: only its stored record does.
    expect((await w.workspace.state()).links).toHaveLength(0);
    await w.runtime.shutdown();

    const agents2 = new FakeAgents();
    const rt2 = new SessionRuntime(new Workspace(w.db), { claude: agents2.adapter() }, w.data);
    await rt2.recoverAfterRestart();
    await rt2.reply(spawned.id, 'one more thing');
    await agents2.settled();
    expect(agents2.resumes).toHaveLength(1);
    expect(agents2.resumes[0]!.options.confineShell).toBe(true);
  });

  it('"Allow all outside the sandbox", once chosen in a session, still holds when it resumes', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'go') turn.emit({ type: 'outside-allowed' });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go', permission: 'auto' });
    await w.settle();
    await w.runtime.shutdown();
    expect((await w.workspace.storedDetail(session.id))?.outsideAllowed).toBe(true);

    const agents2 = new FakeAgents();
    const rt2 = new SessionRuntime(new Workspace(w.db), { claude: agents2.adapter() }, w.data);
    await rt2.recoverAfterRestart();
    await rt2.reply(session.id, 'carry on');
    await agents2.settled();
    expect(agents2.resumes[0]!.options.outsideAllowed).toBe(true);
  });

  it('a session that asked another for work hears that the turn was cut off', async () => {
    const w = await world();
    const target = await w.runtime.start({ agent: 'claude', projectId: w.b.id, prompt: 'start', permission: 'edits' });
    await w.settle();
    w.agents.hold = true;
    w.agents.script = async (turn) => {
      if (turn.text === 'ask them') await turn.options.tools.askSession({ session: target.id, message: 'Rename foo to bar' });
    };
    const asker = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'ask them', permission: 'auto' });
    await quiet(() => w.agents.turns.some((t) => t.text.includes('Rename foo to bar')), 'the asked turn');
    await w.runtime.shutdown();
    expect((await w.workspace.storedDetail(target.id))?.askers).toEqual([asker.id]);

    const ws2 = new Workspace(w.db);
    const rt2 = new SessionRuntime(ws2, { claude: new FakeAgents().adapter() }, w.data);
    await rt2.recoverAfterRestart();
    expect((await ws2.storedDetail(asker.id))?.inbox?.join('\n')).toMatch(/that you asked was cut off when Kestrel restarted/);
    // Told once: nobody is left waiting on the target.
    expect((await ws2.storedDetail(target.id))?.askers).toEqual([]);
  });

  it('news a session has already been given is not given again after a restart', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'one') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'one', permission: 'auto' });
    await quiet(() => w.agents.turns.some((t) => t.text.includes('Your delegated session')), 'the news turn');
    await w.settle();
    await w.runtime.shutdown();
    expect((await w.workspace.storedDetail(parent.id))?.inbox ?? []).toEqual([]);
  });
});
