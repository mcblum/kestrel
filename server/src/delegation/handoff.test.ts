// Handing a session's work to another project, by the agent and by hand.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionRuntime } from '../runtime.ts';
import { delegationTests, world, writeFile } from './delegation-test-support.ts';

delegationTests();

describe('handoff', () => {
  it('from a session with no project: a linked child starts in the target project with the summary', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'The bug is in B') await w.call(turn, 'handoff', () => turn.options.tools.handoff({ project: 'repoB', summary: 'Fix the null check in B.\nIt crashes on empty input.' }));
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'The bug is in B' });
    await w.settle();
    const [child] = await w.children(parent.id);
    expect(child!.link.kind).toBe('handoff');
    expect(child!.session).toMatchObject({ startedIn: w.b.id, title: 'Fix the null check in B.', landedIn: null, filing: { status: 'pending', projectId: w.b.id } });
    // The summary is the child's first message; it runs in its own worktree, in Manual (its parent has no project and cannot edit).
    const start = w.agents.starts.find((s) => s.prompt.startsWith('Fix the null check'))!;
    expect(start.prompt).toBe('Fix the null check in B.\nIt crashes on empty input.');
    expect(start.options).toMatchObject({ permission: 'ask' });
    // Its shell commands are held to that worktree too; the session that started it is not a child.
    expect(start.options.confineShell).toBe(true);
    expect(w.agents.starts.find((s) => s.prompt === 'The bug is in B')!.options.confineShell).toBeUndefined();
    expect(start.options.directory.startsWith(join(w.data, 'worktrees'))).toBe(true);
    expect(start.options.instruction).toMatch(/started by a handoff/);
    // The caller is told where it went and to stop.
    expect(w.toolText.get('handoff')).toMatch(/repoB/);
    expect(w.toolText.get('handoff')).toMatch(/Stop working on it here/);
    // The parent changed nothing: it is not listed in any project and shows as handed off.
    const p = await w.session(parent.id);
    expect(p.filing.status).toBe('hidden');
    expect(p).toMatchObject({ state: 'done', note: 'Handed off' });
  });

  it('is filed under the target project once the child changes something; the parent stays hidden', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'look') await turn.options.tools.handoff({ project: 'repoB', summary: 'Do it in B' });
      else writeFile(turn);
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'look' });
    await w.settle();
    const [child] = await w.children(parent.id);
    expect(child!.session).toMatchObject({ landedIn: w.b.id, filing: { status: 'landed', projectId: w.b.id } });
    expect((await w.session(parent.id)).filing.status).toBe('hidden');
  });

  it('a parent that changed something before handing off stays under its own project (parent rules win)', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'work') {
        writeFile(turn, 'mine.txt');
        await turn.options.tools.handoff({ project: 'repoB', summary: 'The rest is in B' });
      }
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'work' });
    await w.settle();
    expect(await w.session(parent.id)).toMatchObject({ landedIn: w.a.id, filing: { status: 'landed', projectId: w.a.id } });
    const [child] = await w.children(parent.id);
    expect(child!.session.filing).toMatchObject({ status: 'pending', projectId: w.b.id });
  });

  it('puts the child in the caller\'s folder', async () => {
    const w = await world();
    const folder = await w.workspace.addGroup('Release');
    w.agents.script = async (turn) => {
      if (turn.text === 'go') await turn.options.tools.handoff({ project: 'repoB', summary: 'in B' });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'go', groupId: folder.id });
    await w.settle();
    expect((await w.children(parent.id))[0]!.session.groupId).toBe(folder.id);
  });

  it('refuses a handoff to the project the caller is editing in, but allows it from a read-only session', async () => {
    const w = await world();
    const results: Record<string, string> = {};
    w.agents.script = async (turn) => {
      if (turn.text === 'edit' || turn.text === 'read') results[turn.text] = (await turn.options.tools.handoff({ project: 'repoA', summary: 'x' })).text;
    };
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'edit' });
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'read', permission: 'readonly' });
    await w.settle();
    expect(results.edit).toMatch(/already working in repoA/);
    expect(results.read).toMatch(/Handed off to repoA/);
  });

  it('shows a refusal in the caller\'s conversation as well as returning it', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      await turn.options.tools.handoff({ project: 'nowhere', summary: 'x' });
    };
    const s = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'go' });
    await w.settle();
    expect(w.runtime.overlay(s.id)!.messages.find((m) => m.notice === 'error')!.text).toMatch(/Kestrel refused handoff: No registered project "nowhere"/);
  });
});

describe('moving a session to another project by hand', () => {
  it('asks the agent for a summary, then starts the same linked handoff', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text.startsWith('Matt wants to move')) turn.emit({ type: 'message', id: 'm1', text: 'Goal: fix B. Done: nothing. Left: everything.', delta: '', done: true });
    };
    const s = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'investigate' });
    await w.settle();
    const summary = await w.runtime.delegation.draftSummary(s.id, 'repoB');
    expect(summary).toBe('Goal: fix B. Done: nothing. Left: everything.');
    const child = await w.runtime.delegation.manualMove(s.id, w.b.id, summary!);
    await w.settle();
    expect(w.agents.starts.at(-1)!.prompt).toBe(summary);
    const [link] = (await w.workspace.state()).links;
    expect(link).toMatchObject({ parentId: s.id, childId: child.id, kind: 'handoff' });
    expect(await w.session(s.id)).toMatchObject({ state: 'done', note: 'Handed off' });
  });

  it.each(['auto', 'bypass'] as const)('moves a cold %s session with Auto and keeps the child confined', async (permission) => {
    const w = await world();
    const source = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'investigate', permission });
    await w.settle();
    await w.runtime.shutdown();
    const next = new SessionRuntime(w.workspace, { claude: w.agents.adapter() }, w.data);
    await next.recoverAfterRestart();
    expect(next.recordOf(source.id)).toBeUndefined();
    await next.delegation.manualMove(source.id, w.b.id, 'Move the work');
    expect(w.agents.starts.at(-1)!.options).toMatchObject({ permission: 'auto', confineShell: true });
    await next.shutdown();
  });

  it('refuses the project the session is already in, an empty summary, and a busy session', async () => {
    const w = await world();
    w.agents.hold = true;
    const s = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'x' });
    await w.runtime.idle(s.id);
    await w.agents.settled();
    await expect(w.runtime.delegation.manualMove(s.id, w.b.id, 'x')).rejects.toThrow(/still working/);
    w.agents.hold = false;
    await w.runtime.stop(s.id);
    await w.settle();
    await expect(w.runtime.delegation.manualMove(s.id, w.a.id, 'x')).rejects.toThrow(/already in repoA/);
    await expect(w.runtime.delegation.manualMove(s.id, w.b.id, '  ')).rejects.toThrow(/summary/);
  });

  it('lets Matt write the summary when the session has no agent behind it', async () => {
    const w = await world();
    const sample = await w.workspace.addSession({ title: 'Sample', agent: 'claude', startedIn: w.a.id, state: 'done' });
    expect(await w.runtime.delegation.draftSummary(sample.id, 'repoB')).toBeNull();
  });
});
