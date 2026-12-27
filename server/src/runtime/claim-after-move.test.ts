// What waits for a session's turn while it is moved into a project (runtime/record.ts `claimTurn`): it begins with the
// session as the move left it, in the new project's folder, never as it was when it was asked for.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { COMPACTION, FakeAgents, quiesce, until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

/** A session of no project whose move into one waits at the copy of its conversation until `finish` is called. */
async function moving() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  const claude = agents.adapter();
  const fork = vi.spyOn(claude as Required<typeof claude>, 'fork');
  const runtime = new SessionRuntime(workspace, { claude, codex: agents.adapter(), opencode: agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-claim-move-'))));
  const project = await runtime.registerProject(makeRepo(), 'app');
  const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
  await quiesce(workspace, agents);
  let open!: () => void;
  agents.forkGate = new Promise<void>((resolve) => (open = resolve));
  const move = () => runtime.moveToProject(session.id, project, project.folders[0]!);
  const moved = move();
  await until(() => fork.mock.calls.length === 1, 'the move to be under way');
  return {
    agents, runtime, session, project, move,
    /** Lets what was asked for meanwhile get as far as it can, ends the move, and gives the folder moved into. */
    finish: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(agents.turns).toHaveLength(1);
      open();
      return (await moved).directory;
    },
    quiet: () => quiesce(workspace, agents),
    row: async () => (await workspace.state()).sessions.find((s) => s.id === session.id)!,
  };
}
type World = Awaited<ReturnType<typeof moving>>;

/** One more turn began, once, on the copied conversation and in `directory`. */
function begunThere(w: World, directory: string, text: string) {
  expect(w.agents.turns.slice(1).map((t) => [t.text.trim(), t.options.directory])).toEqual([[text, directory]]);
  expect(w.agents.resumes.map((r) => [r.id, r.options.directory])).toEqual([[w.agents.forks[0]!.forkedId, directory]]);
}

describe('while a session is moved into a project', () => {
  it('a message begins once, in the new folder, with the settings sent with it on top of the move’s', async () => {
    const w = await moving();
    const reply = w.runtime.reply(w.session.id, 'Second', { model: 'opus' });
    const directory = await w.finish();
    expect(await reply).toBe('sent');
    await w.quiet();
    begunThere(w, directory, 'Second');
    // A session of no project only reads; the move let it write, and the message chose the model.
    expect(w.runtime.recordOf(w.session.id)!.settings).toMatchObject({ model: 'opus', permission: expect.not.stringMatching('readonly') });
    expect(await w.row()).toMatchObject({ startedIn: w.project.id, state: 'done' });
  });

  it('what is sent with Send now does too', async () => {
    const w = await moving();
    w.runtime.recordOf(w.session.id)!.queue = { held: true, items: [{ id: 'q', text: 'Second' }] };
    const sending = w.runtime.sendQueued(w.session.id);
    const directory = await w.finish();
    await sending;
    await w.quiet();
    begunThere(w, directory, 'Second');
    expect(w.runtime.recordOf(w.session.id)!.queue.items).toEqual([]);
  });

  it('what a restart held, begun meanwhile, does too', async () => {
    const w = await moving();
    const open = w.runtime.holdForRestart(Infinity);
    w.runtime.recordOf(w.session.id)!.queue = { held: true, items: [{ id: 'q', text: 'Second' }] };
    await w.runtime.heldTurns.hold({ kind: 'queue', sessionId: w.session.id });
    open();
    const directory = await w.finish();
    await w.quiet();
    begunThere(w, directory, 'Second');
  });

  it('a compaction is of the conversation in the new folder', async () => {
    const w = await moving();
    const compacting = w.runtime.compact(w.session.id);
    const directory = await w.finish();
    await compacting;
    await w.quiet();
    begunThere(w, directory, COMPACTION);
  });

  it('a second move that waited is refused, and nothing is copied again', async () => {
    const w = await moving();
    const second = w.move().then(() => 'moved', (error: Error) => error.message);
    const directory = await w.finish();
    expect(await second).toMatch(/already in a project/);
    expect(w.agents.forks).toHaveLength(1);
    expect(await w.row()).toMatchObject({ startedIn: w.project.id, worktreePath: directory });
  });
});
