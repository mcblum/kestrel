// A restart for an update and the turns around it, through the real runtime (docs/designs/worker-nodes.md 4.2): what is
// under way between turns counts as work, and what comes behind the last look is kept and begins after the restart, in
// order, once. The restart is another runtime over the same store; the agents are fakes.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { waitedFor } from '@kestrel/agent-host/commands';
import { memoryPersistence } from '../persistence/memory.ts';
import { quitCheckNow } from '../quit-check-now.ts';
import { SessionRuntime } from '../runtime.ts';
import { COMPACTION, FakeAgents, quiesce, until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

function world() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-restart-hold-')));
  const make = () => new SessionRuntime(workspace, { claude: agents.adapter(), codex: agents.adapter(), opencode: agents.adapter() }, dataDir);
  let runtime = make();
  return {
    workspace, agents,
    get runtime() {
      return runtime;
    },
    texts: () => agents.turns.map((t) => t.text),
    quiet: () => quiesce(workspace, agents),
    row: async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id)!,
    /** The server stops and the new version starts, as start-server.ts does it. */
    restart: async () => {
      await runtime.shutdown();
      runtime = make();
      const interrupted = await runtime.recoverAfterRestart();
      await runtime.delegation.recoverReviews();
      await runtime.beginHeldTurns();
      return interrupted;
    },
  };
}

const idle = async (w: ReturnType<typeof world>) => {
  const check = await quitCheckNow(w.workspace, w.runtime);
  return check.working.length === 0 && check.waiting.length === 0;
};

describe.each(['claude', 'codex', 'opencode'] as const)('a restart around a %s session', (agent) => {
  it('a message between the last look and the restart is delivered once, after it, and never said to have failed', async () => {
    const w = world();
    const session = await w.runtime.start({ agent, projectId: null, prompt: 'First' });
    await w.quiet();
    expect(await idle(w)).toBe(true);
    w.runtime.holdForRestart(Infinity);
    expect(await w.runtime.reply(session.id, 'Second')).toBe('queued');
    expect(await w.runtime.reply(session.id, 'Third')).toBe('queued');
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
    // Whoever looks now sees it: held work is work.
    expect(await idle(w)).toBe(false);
    expect(await w.restart()).toBe(0);
    await w.quiet();
    expect(w.texts().slice(1).join('\n').match(/Second/g)).toHaveLength(1);
    expect(w.texts().slice(1).join('\n').match(/Third/g)).toHaveLength(1);
    expect(w.texts().join('\n').indexOf('Second')).toBeLessThan(w.texts().join('\n').indexOf('Third'));
    expect((await w.row(session.id)).state).toBe('done');
    const turns = w.agents.turns.length;
    await w.restart();
    await w.quiet();
    expect(w.agents.turns).toHaveLength(turns);
  });

  it('a session started behind the last look has its row at once and its agent after the restart', async () => {
    const w = world();
    const project = await w.runtime.registerProject(makeRepo(), 'app');
    w.runtime.holdForRestart(Infinity);
    const session = await w.runtime.start({ agent, projectId: project.id, prompt: 'Build it' });
    const plain = await w.runtime.start({ agent, projectId: null, prompt: 'Think about it' });
    await w.quiet();
    expect(w.agents.starts).toHaveLength(0);
    expect(await w.restart()).toBe(0);
    await until(() => w.agents.starts.length === 2, 'both agents to start');
    await w.quiet();
    expect(w.agents.starts.map((s) => s.prompt)).toEqual(expect.arrayContaining([expect.stringContaining('Build it'), expect.stringContaining('Think about it')]));
    expect((await w.row(session.id)).state).toBe('done');
    // In a worktree of its own, as it would have been.
    expect(w.agents.starts.find((s) => s.prompt.includes('Build it'))!.options.directory).not.toBe(project.folders[0]!.path);
    expect((await w.row(plain.id)).state).toBe('done');
  });
});

describe('the hold', () => {
  it('released with no restart, what it kept begins at once', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    open();
    await w.quiet();
    expect(w.texts()).toHaveLength(2);
    expect(w.texts()[1]).toContain('Second');
    expect(await idle(w)).toBe(true);
  });

  it('what it kept begins as what a person waits for, so its commands do not go behind background work', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const seen: string[] = [];
    w.agents.script = () => void seen.push(waitedFor());
    w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    await w.restart();
    await w.quiet();
    expect(seen).toEqual(['person']);
  });

  it('Stop on a session whose turn is held: it does not begin, and the message waits for the user', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    await w.runtime.stop(session.id);
    await w.restart();
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
    expect(JSON.stringify(await w.workspace.storedDetail(session.id))).toContain('Second');
  });
});

describe('what a restart holds and what else happens there', () => {
  const plainProject = async (w: ReturnType<typeof world>) => w.runtime.registerProject(realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-'))), 'notes');

  it('a plain folder with a start held for it takes no second one, and the held one has it to itself afterwards', async () => {
    const w = world();
    const project = await plainProject(w);
    const idler = await w.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Before' });
    await w.quiet();
    w.runtime.holdForRestart(Infinity);
    await w.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'One' });
    await expect(w.runtime.start({ agent: 'codex', projectId: project.id, prompt: 'Two' })).rejects.toThrow(/is a plain folder and .* is already editing it/);
    await expect(w.runtime.reply(idler.id, 'Three')).rejects.toThrow(/is a plain folder and .* is already editing it/);
    await w.restart();
    await w.quiet();
    expect(w.texts()).toEqual(['Before', 'One']);
  });

  it('a held start whose plain folder is in use by then does not begin beside it: it says why, and a reply starts it', async () => {
    const w = world();
    const project = await plainProject(w);
    const other = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Elsewhere' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    const held = await w.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'One' });
    // Moved there while the start was held, and at work in it.
    await w.workspace.moveToProject(other.id, { projectId: project.id, folderId: project.folders[0]!.id, worktree: null });
    w.runtime.recordOf(other.id)!.handle = { ...w.runtime.recordOf(other.id)!.handle!, busy: () => true };
    open();
    await w.quiet();
    expect(w.texts()).toEqual(['Elsewhere']);
    expect((await w.row(held.id)).note).toMatch(/plain folder/);
    w.runtime.recordOf(other.id)!.handle = { ...w.runtime.recordOf(other.id)!.handle!, busy: () => false };
    await w.runtime.reply(held.id, 'Go on');
    await w.quiet();
    expect(w.texts().at(-1)).toContain('One');
  });

  /** The held turn of `id` stops half way into beginning, its agent not yet told anything, until what it returns is called. */
  const pauseBeginning = (w: ReturnType<typeof world>, id: string) => {
    let go = () => undefined as void;
    let reached = false;
    const until = new Promise<void>((resolve) => (go = resolve));
    const setState = w.workspace.setState.bind(w.workspace);
    const spy = vi.spyOn(w.workspace, 'setState').mockImplementation(async (sessionId, state, ...rest) => {
      if (sessionId === id && state === 'running' && !reached) {
        reached = true;
        await until;
      }
      return setState(sessionId, state, ...rest);
    });
    return { reached: () => reached, go: () => (spy.mockRestore(), go()) };
  };

  it('a reply that comes while the held message is being sent goes after it, and each reaches the agent once', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    const pause = pauseBeginning(w, session.id);
    open();
    await until(() => pause.reached(), 'the held message to be on its way');
    const third = w.runtime.reply(session.id, 'Third');
    const note = w.runtime.reply(session.id, 'Fourth', {}, { fromAgent: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    pause.go();
    await Promise.all([third, note]);
    await w.quiet();
    const given = [...w.texts(), ...w.agents.turns.flatMap((t) => t.midTurn.map((m) => m.text))].join('\n');
    for (const text of ['Second', 'Third', 'Fourth']) expect(given.split(text), text).toHaveLength(2);
    expect(given.indexOf('Second')).toBeLessThan(given.indexOf('Third'));
  });

  it('a reply already on its way when the gate opens is not lost behind the held message being sent', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    // The third stops where it looks whether its folder is free, past every check of the gate.
    const real = w.workspace.state.bind(w.workspace);
    let go = () => undefined as void;
    let waiting = false;
    const looked = new Promise<void>((resolve) => (go = resolve));
    const slow = vi.spyOn(w.workspace, 'state').mockImplementation(async () => {
      if (!waiting && new Error().stack!.includes('checkFolderFree')) {
        waiting = true;
        await looked;
      }
      return real();
    });
    const third = w.runtime.reply(session.id, 'Third');
    await until(() => waiting, 'the third to be looking');
    slow.mockRestore();
    const pause = pauseBeginning(w, session.id);
    open();
    await until(() => pause.reached(), 'the held message to be on its way');
    go();
    // It is kept once the held message has gone, so nothing lists that one to be sent again.
    pause.go();
    expect(await third).toBe('queued');
    await w.quiet();
    expect(w.texts().map((t) => t.trim())).toEqual(['First', 'Second', 'Third']);
    expect(w.runtime.recordOf(session.id)!.queue.items).toEqual([]);
  });

  it('Stop while the held message is being sent: it does not begin, and waits for the user', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    w.agents.hold = true;
    const pause = pauseBeginning(w, session.id);
    open();
    await until(() => pause.reached(), 'the held message to be on its way');
    expect(w.runtime.isRunning(session.id)).toBe(true);
    const stopped = w.runtime.stop(session.id);
    pause.go();
    await stopped;
    expect(w.runtime.isRunning(session.id)).toBe(false);
    await w.quiet();
    expect(await w.row(session.id)).toMatchObject({ state: 'done', stopped: true });
    expect(w.texts()).toEqual(['First']);
    expect(w.runtime.recordOf(session.id)!.queue).toMatchObject({ held: true, items: [{ text: 'Second' }] });
  });

  it.each([true, false])('Stop also covers a message that was waiting behind the held one being sent: it stays for the user (past the check of the gate: %s)', async (late) => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    let go = () => undefined as void;
    const looked = new Promise<void>((resolve) => (go = resolve));
    const real = w.workspace.state.bind(w.workspace);
    let looking = 0;
    const slow = vi.spyOn(w.workspace, 'state').mockImplementation(async () => {
      if (late && looking < 2 && new Error().stack!.includes('checkFolderFree')) {
        looking++;
        await looked;
      }
      return real();
    });
    const send = () => [w.runtime.reply(session.id, 'Third'), w.runtime.reply(session.id, 'From a peer', {}, { fromAgent: true }).catch((e: Error) => e.message)];
    let waiting: Promise<string>[] = [];
    if (late) {
      waiting = send();
      await until(() => looking === 2, 'both to be looking');
    }
    w.agents.hold = true;
    const pause = pauseBeginning(w, session.id);
    open();
    await until(() => pause.reached(), 'the held message to be on its way');
    if (!late) waiting = send();
    go();
    await new Promise((r) => setTimeout(r, 20));
    const stopped = w.runtime.stop(session.id);
    pause.go();
    await stopped;
    const said = await Promise.all(waiting);
    slow.mockRestore();
    w.agents.hold = false;
    await w.quiet();
    expect(said[0]).toBe('queued');
    // The held one had not reached its agent either: it stays too, ahead of what came after it.
    expect(w.texts()).toEqual(['First']);
    const { queue } = w.runtime.recordOf(session.id)!;
    expect(queue.held).toBe(true);
    expect(queue.items.map((m) => m.text).filter((t) => t !== 'From a peer')).toEqual(['Second', 'Third']);
    // Refused, or queued with the user's: never gone without a word.
    expect(queue.items.some((m) => m.text === 'From a peer')).toBe(said[1] === 'queued');
    // The next thing the user sends goes, with what waited.
    await w.runtime.reply(session.id, 'Fifth');
    await w.quiet();
    expect(w.texts()).toHaveLength(2);
    expect(w.texts()[1]).toMatch(/Second[^]*Third[^]*Fifth/);
  });

  it('a start in a repository that cannot be kept is refused, its session says so, and a message starts it', async () => {
    const w = world();
    const project = await w.runtime.registerProject(makeRepo(), 'app');
    const open = w.runtime.holdForRestart(Infinity);
    const full = vi.spyOn(w.workspace, 'writeSetting').mockRejectedValue(new Error('disk full'));
    await expect(w.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Build it' })).rejects.toThrow(/could not keep this start: disk full/);
    full.mockRestore();
    const [row] = (await w.workspace.state()).sessions;
    expect(row).toMatchObject({ state: 'attention', note: expect.stringContaining('disk full') });
    open();
    await w.quiet();
    expect(w.agents.starts).toHaveLength(0);
    await w.runtime.reply(row!.id, 'Go on');
    await until(() => w.agents.starts.length === 1, 'the agent to start');
    await w.quiet();
    expect(w.agents.starts[0]!.prompt).toContain('Build it');
  });

  it('a message of the user’s that cannot be kept stays in the queue for them; another session’s is refused and not kept', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    const full = vi.spyOn(w.workspace, 'writeSetting').mockRejectedValue(new Error('disk full'));
    await expect(w.runtime.reply(session.id, 'From a peer', {}, { fromAgent: true })).rejects.toThrow('disk full');
    expect(await w.runtime.reply(session.id, 'Mine')).toBe('queued');
    full.mockRestore();
    expect(w.runtime.recordOf(session.id)!.queue).toMatchObject({ held: true, items: [{ text: 'Mine' }] });
    open();
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
  });

  it.each([true, false])('what another session was refused never reaches the agent after a restart (a message held before it: %s)', async (before) => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    w.runtime.holdForRestart(Infinity);
    if (before) await w.runtime.reply(session.id, 'Second');
    const full = vi.spyOn(w.workspace, 'writeSetting').mockRejectedValue(new Error('disk full'));
    const said = await w.runtime.reply(session.id, 'From a peer', {}, { fromAgent: true }).catch(() => 'refused');
    // As it is stored at that moment, with no later save to help.
    const stored = JSON.stringify((await w.workspace.storedDetail(session.id))!.queue ?? null);
    full.mockRestore();
    expect(said).toBe('refused');
    expect(stored).not.toContain('From a peer');
    await w.restart();
    await w.quiet();
    expect(w.texts().map((t) => t.trim())).toEqual(before ? ['First', 'Second'] : ['First']);
  });

  it.each([true, false])('another session’s message that comes while the held one is being taken off the list goes to the agent only once it is kept (the write fails: %s)', async (fails) => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    const real = w.workspace.writeSetting.bind(w.workspace);
    const gates = [0, 1].map(() => {
      let go = () => undefined as void;
      return { reached: false, wait: new Promise<void>((resolve) => (go = resolve)), go: () => go() };
    });
    let n = 0;
    const slow = vi.spyOn(w.workspace, 'writeSetting').mockImplementation(async (...args) => {
      const at = gates[n++];
      if (at) {
        at.reached = true;
        await at.wait;
        if (at === gates[1] && fails) throw new Error('disk full');
      }
      return real(...args);
    });
    const [claim, peer] = gates as [(typeof gates)[number], (typeof gates)[number]];
    open();
    await until(() => claim.reached, 'the held message to be taken off the list');
    const said = w.runtime.reply(session.id, 'From a peer', {}, { fromAgent: true }).catch((e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 20));
    claim.go();
    await until(() => peer.reached && w.texts().length === 2, 'the held message to be sent and the other to be written');
    expect(w.texts()[1]!.trim()).toBe('Second');
    expect(JSON.stringify(w.runtime.recordOf(session.id)!.queue)).not.toContain('From a peer');
    peer.go();
    expect(await said).toBe(fails ? 'disk full' : 'queued');
    slow.mockRestore();
    await w.quiet();
    const all = ['First', 'Second', ...(fails ? [] : ['From a peer'])];
    expect(w.texts().map((t) => t.trim())).toEqual(all);
    expect(JSON.stringify((await w.workspace.storedDetail(session.id))!.queue ?? null)).not.toContain('From a peer');
    await w.restart();
    await w.quiet();
    expect(w.texts().map((t) => t.trim())).toEqual(all);
  });

  it('compact behind a held message is refused at once, as behind a running turn; before one, both happen in order', async () => {
    const w = world();
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    const open = w.runtime.holdForRestart(Infinity);
    await w.runtime.reply(session.id, 'Second');
    await expect(w.runtime.compact(session.id)).rejects.toThrow(/Compact once this turn ends/);
    open();
    await w.quiet();
    expect(w.texts()).toHaveLength(2);
    w.runtime.holdForRestart(Infinity);
    await w.runtime.compact(session.id);
    await w.runtime.reply(session.id, 'Third');
    await w.restart();
    await w.quiet();
    expect(w.texts().slice(2)).toEqual([COMPACTION, 'Third']);
  });

  it('an approved design held for a stopped orchestrator starts it after the restart, though nothing had opened it', async () => {
    const w = world();
    const lead = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Lead it' });
    await w.quiet();
    w.agents.hold = true;
    await w.runtime.reply(lead.id, 'Go on');
    await until(() => w.agents.turns.length === 2, 'the turn to run');
    await w.runtime.stop(lead.id);
    w.agents.hold = false;
    await w.quiet();
    expect((await w.row(lead.id)).stopped).toBe(true);
    w.runtime.holdForRestart(Infinity);
    const approve = (w.runtime.delegation as unknown as { receiveDesignApproval(id: string, d: object): Promise<unknown> }).receiveDesignApproval;
    await approve.call(w.runtime.delegation, lead.id, { id: 'designer', title: 'Draw the form', finalPass: false });
    await w.restart();
    await w.quiet();
    expect(w.texts()).toHaveLength(3);
    expect(w.texts()[2]).toContain('Draw the form');
    await w.restart();
    await w.quiet();
    expect(w.texts()).toHaveLength(3);
  });
});

describe('what counts as work', () => {
  it('a session waiting only for a person’s next message does not', async () => {
    const w = world();
    await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.quiet();
    expect(await quitCheckNow(w.workspace, w.runtime)).toEqual({ working: [], waiting: [] });
  });

  it('a session whose own turn is over but whose queued message is being taken up does, and it is told when that is over', async () => {
    const w = world();
    let rests = 0;
    w.runtime.onRest(() => rests++);
    const session = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
    await w.runtime.reply(session.id, 'Second');
    await w.quiet();
    expect(w.agents.turns).toHaveLength(2);
    expect(rests).toBeGreaterThan(0);
    expect(await idle(w)).toBe(true);
  });
});
