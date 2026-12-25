// A report wakes the session that asked for the work after Kestrel restarted, when that session has no agent process yet
// (Matt, 2026-12-24: a part finished after a restart and its report waited until the user happened to write). One rule
// says who may be woken (`Delegation.mayWake`), for every way a report arrives, and for all three agents.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '@kestrel/agent-contract';
import type { Agent, PermissionLevel, Session } from '@kestrel/agent-contract/core';
import type { StoredDetail } from '../persistence/types.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, quiesce } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const AGENTS: Agent[] = ['claude', 'codex', 'opencode'];
const REPORT = '[Kestrel] Your delegated session "Part" finished.';

interface Start {
  agent?: Agent;
  permission?: PermissionLevel;
}

/** One finished session, then Kestrel stopped and started again over the same store: nothing has opened the session yet. */
async function world({ agent = 'claude', permission = 'edits' }: Start = {}) {
  const db = sqlitePersistence(':memory:');
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-wake-')));
  const server = () => {
    const fake = new FakeAgents();
    const workspace = new Workspace(db);
    const adapter = { ...fake.adapter(), agent } as AgentAdapter;
    const runtime = new SessionRuntime(workspace, { [agent]: adapter }, data);
    const settle = () => quiesce(workspace, fake);
    const row = async (id: string): Promise<Session> => (await workspace.state()).sessions.find((s) => s.id === id)!;
    const stored = async (id: string): Promise<StoredDetail> => (await workspace.storedDetail(id))!;
    const woken = () => fake.turns.filter((t) => t.text.includes('[Kestrel]'));
    return { fake, adapter, workspace, runtime, settle, row, stored, woken };
  };
  const first = server();
  const project = await first.runtime.registerProject(makeRepo(), 'Shop');
  const parent = await first.runtime.start({ agent, projectId: project.id, prompt: 'Lead the work', permission });
  await first.settle();
  /** As start-server.ts does: recovered with wakes held, and `ready` once the server listens. */
  let stopped: Promise<void> | null = null;
  const stop = () => (stopped ??= first.runtime.shutdown());
  const restart = async (ready = true) => {
    await stop();
    const next = server();
    next.runtime.delegation.holdWakes();
    await next.runtime.recoverAfterRestart();
    if (ready) await next.runtime.delegation.releaseWakes();
    return next;
  };
  return { first, project, parent, stop, restart };
}

describe.each(AGENTS)('a report for a session with no agent process since the restart, for %s', (agent) => {
  it('starts one turn in it, with its own mode and model', async () => {
    const w = await world({ agent, permission: 'edits' });
    const before = (await w.first.stored(w.parent.id)).settings;
    const next = await w.restart();
    expect(next.runtime.recordOf(w.parent.id)?.handle ?? null).toBeNull();
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect(next.woken().map((t) => t.text)).toEqual([REPORT]);
    expect(next.fake.resumes).toHaveLength(1);
    expect(next.fake.resumes[0]!.options.permission).toBe('edits');
    expect((await next.stored(w.parent.id)).settings).toEqual(before);
    expect((await next.stored(w.parent.id)).inbox).toEqual([]);
    expect((await next.row(w.parent.id)).state).toBe('done');
  });

  it('keeps the report and says why in the session when the agent cannot be started', async () => {
    const w = await world({ agent });
    const next = await w.restart();
    next.adapter.resume = () => { throw new Error('the agent is not installed'); };
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
    const stored = await next.stored(w.parent.id);
    expect(stored.inbox).toEqual([REPORT]);
    expect(stored.messages.filter((m) => m.notice === 'error').map((m) => m.text)).toEqual([expect.stringContaining('the agent is not installed')]);
    expect((await next.row(w.parent.id)).state).toBe('done');
  });

  it('keeps the report when the agent’s process dies before it took the turn, and gives it once with the next message', async () => {
    const w = await world({ agent });
    const next = await w.restart();
    next.fake.script = (turn) => { if (turn.text === REPORT) turn.emit({ type: 'failed', reason: 'the process exited', kind: 'other' }); };
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect((await next.stored(w.parent.id)).inbox).toEqual([REPORT]);
    expect((await next.row(w.parent.id)).note).toContain('the process exited');
    await next.runtime.reply(w.parent.id, 'Try again');
    await next.settle();
    expect(next.fake.turns.at(-1)!.text).toBe(`${REPORT}\n\nTry again`);
    expect((await next.stored(w.parent.id)).inbox).toEqual([]);
  });
});

describe('news given with a message the agent has not taken yet', () => {
  it('is kept, stored, when the process starts and then fails before it takes the message', async () => {
    const w = await world();
    const next = await w.restart();
    next.fake.hold = true;
    next.fake.script = (turn) => turn.emit({ type: 'started', agentSessionId: 'agent-1', model: 'fake', kestrelTools: 'connected', missing: [] });
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await vi.waitFor(async () => expect(next.fake.turns).toHaveLength(1));
    await vi.waitFor(async () => expect((await next.stored(w.parent.id)).kestrelTools).toBe('connected'));
    // Kestrel killed here would find it at the next start.
    expect(await next.stored(w.parent.id)).toMatchObject({ inbox: [REPORT], wakeOwed: true });
    next.fake.hold = false;
    next.fake.turns[0]!.emit({ type: 'failed', reason: 'the message was not taken', kind: 'other' });
    await next.settle();
    expect((await next.stored(w.parent.id)).inbox).toEqual([REPORT]);
    next.fake.script = () => undefined;
    await next.runtime.reply(w.parent.id, 'Try again');
    await next.settle();
    expect(next.fake.turns.at(-1)!.text).toBe(`${REPORT}\n\nTry again`);
    expect((await next.stored(w.parent.id)).inbox).toEqual([]);
  });

  it('is not given again once it took it, however the turn ends', async () => {
    const w = await world();
    const next = await w.restart();
    next.fake.hold = true;
    next.fake.script = (turn) => turn.emit({ type: 'prompt-accepted' });
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await vi.waitFor(() => expect(next.fake.turns).toHaveLength(1));
    await vi.waitFor(async () => expect((await next.stored(w.parent.id)).inbox).toEqual([]));
    next.fake.hold = false;
    next.fake.turns[0]!.emit({ type: 'failed', reason: 'the network went', kind: 'other' });
    await next.settle();
    expect(await next.stored(w.parent.id)).toMatchObject({ inbox: [], wakeOwed: false });
  });
});

describe('reports for one session written at the same time', () => {
  it('one that could not be stored takes nothing of another with it, and is given once when it is sent again', async () => {
    const w = await world();
    const next = await w.restart(false);
    const id = w.parent.id;
    const setDetail = next.workspace.setDetail.bind(next.workspace);
    let fail = () => undefined as void;
    const failing = new Promise<never>((_, reject) => { fail = () => reject(new Error('disk full')); });
    next.workspace.setDetail = () => {
      next.workspace.setDetail = setDetail;
      return failing;
    };
    const first = next.runtime.keepReport(id, { text: '[Kestrel] First.', receipt: 'r-1', as: 'record', archived: 'drop' });
    await vi.waitFor(() => expect(next.runtime.recordOf(id)?.arriving).toHaveLength(1));
    await next.runtime.keepReport(id, { text: '[Kestrel] Second.', receipt: 'r-2', as: 'wake', archived: 'drop' });
    await next.runtime.delegation.deliver(id, REPORT);
    fail();
    await expect(first).rejects.toThrow('disk full');
    await next.settle();
    expect(await next.stored(id)).toMatchObject({ inbox: ['[Kestrel] Second.', REPORT], recordedReports: [], receipts: ['r-2'], wakeOwed: true });
    // Both sent again: the one that was kept is there once.
    await next.runtime.keepReport(id, { text: '[Kestrel] Second.', receipt: 'r-2', as: 'wake', archived: 'drop' });
    await next.runtime.keepReport(id, { text: '[Kestrel] First.', receipt: 'r-1', as: 'record', archived: 'drop' });
    await next.runtime.delegation.releaseWakes();
    await next.settle();
    const heard = next.fake.turns.map((t) => t.text).join('\n');
    for (const text of ['First.', 'Second.', REPORT]) expect(heard.split(text)).toHaveLength(2);
  });
});

describe('a save of the session beside a report being written', () => {
  it('stores nothing of it before its own write, so a start then wakes nobody, and never drops it after', async () => {
    const w = await world();
    const next = await w.restart();
    const id = w.parent.id;
    const rec = next.runtime.recordOf(id) ?? (await next.runtime.queueNews(await next.row(id), '[Kestrel] You were moved.'))!;
    const arrival = (await next.runtime.arrive(id, { text: REPORT, receipt: 'r-1', as: 'wake', archived: 'drop' }))!;
    await next.runtime.storeNews(id, rec);
    expect((await next.stored(id)).inbox).toEqual(['[Kestrel] You were moved.']);
    expect(await next.workspace.wakesOwed()).toEqual([]);
    // Kestrel killed here and started again, over what is stored.
    const again = await w.restart();
    await again.settle();
    expect(again.fake.turns).toHaveLength(0);
    // Written, and another save taken before that was heard of: it stays.
    await next.workspace.setDetail(id, {}, undefined, arrival.write.detail);
    await next.runtime.storeNews(id, rec);
    expect(await next.stored(id)).toMatchObject({ inbox: ['[Kestrel] You were moved.', REPORT], receipts: ['r-1'], wakeOwed: true });
  });
});

describe('what wakes it', () => {
  it('a local part that finishes after the restart', async () => {
    const w = await world({ permission: 'auto' });
    w.first.fake.script = async (turn) => {
      if (turn.text === 'Split it') await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part', title: 'Part', completion: 'record' }] });
    };
    await w.first.runtime.reply(w.parent.id, 'Split it');
    await w.first.settle();
    const child = (await w.first.workspace.state()).links.find((l) => l.parentId === w.parent.id)!.childId;
    const next = await w.restart();
    // Work given to it, not the user writing there: its parent hears.
    await next.runtime.delegation.hostFor(w.parent.id).askSession({ session: child, message: 'Finish the part' });
    await next.settle();
    expect(next.woken().filter((t) => t.text.includes('finished the turn you asked it for'))).toHaveLength(1);
  });

  it('a session it declared a wait on', async () => {
    const w = await world({ permission: 'auto' });
    await w.first.runtime.registerProject(makeRepo(), 'Docs');
    w.first.fake.script = async (turn) => {
      if (turn.text === 'Split it') await turn.options.tools.delegate({ tasks: [{ project: 'Docs', brief: 'Write the docs', title: 'Docs', completion: 'record' }] });
    };
    await w.first.runtime.reply(w.parent.id, 'Split it');
    await w.first.settle();
    const child = (await w.first.workspace.state()).links.find((l) => l.parentId === w.parent.id)!.childId;
    const next = await w.restart();
    // The user writing in it is no news for its parent, only for whoever waits.
    next.fake.hold = true;
    await next.runtime.reply(child, 'Carry on');
    const waited = await next.runtime.delegation.hostFor(w.parent.id).waitFor({ session: child, reason: 'its API' });
    expect(waited.isError, waited.text).toBeFalsy();
    next.fake.hold = false;
    next.fake.turns[0]!.done();
    await next.settle();
    expect(next.fake.turns.filter((t) => t.text.includes('its API'))).toHaveLength(1);
  });

  it.each(['readonly', 'ask', 'auto', 'bypass'] as const)('a session in %s stays in it', async (permission) => {
    const w = await world({ permission });
    const next = await w.restart();
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect(next.fake.resumes.map((r) => r.options.permission)).toEqual([permission]);
    expect((await next.stored(w.parent.id)).settings?.permission).toBe(permission);
  });

  it('feedback that wakes', async () => {
    const w = await world();
    const next = await w.restart();
    expect(await next.runtime.delegation.tellFeedback(w.parent.id, 'child', '[Kestrel] Sent back: bigger', true, w.parent.id)).toBeNull();
    await next.settle();
    expect(next.woken()).toHaveLength(1);
  });

  it('a session it asked whose turn the restart cut off', async () => {
    const w = await world({ permission: 'auto' });
    const target = await w.first.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Other work' });
    await w.first.settle();
    // A crash in the middle of the asked turn: the store says it was running, and who asked.
    await w.stop();
    await w.first.workspace.setDetail(target.id, { askers: [w.parent.id] });
    await w.first.workspace.setState(target.id, 'running', 'Working…');
    const next = await w.restart();
    await next.settle();
    expect(next.woken().map((t) => t.text)).toEqual([expect.stringContaining('was cut off when Kestrel restarted')]);
    expect((await next.row(target.id)).state).toBe('interrupted');
  });

  it('reports already queued when Kestrel starts and while it is starting, all in one turn, and never again', async () => {
    const w = await world();
    await w.stop();
    // Stored by a Kestrel from before the wake was recorded: a report with a card.
    await w.first.workspace.setDetail(w.parent.id, { inbox: [{ text: '[Kestrel] first' }], wakeOwed: undefined });
    const next = await w.restart(false);
    await next.runtime.delegation.deliver(w.parent.id, '[Kestrel] second');
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
    expect((await next.stored(w.parent.id)).inbox).toHaveLength(2);
    await next.runtime.delegation.releaseWakes();
    await next.settle();
    expect(next.woken().map((t) => t.text)).toEqual(['[Kestrel] first\n[Kestrel] second']);
    await next.runtime.shutdown();
    const again = await w.restart();
    await again.settle();
    expect(again.fake.turns).toHaveLength(0);
  });

  it('several reports at once start one agent process, and none is lost or given twice', async () => {
    const w = await world();
    const next = await w.restart();
    const texts = [1, 2, 3, 4].map((n) => `[Kestrel] report ${n}.`);
    await Promise.all(texts.map((t) => next.runtime.delegation.deliver(w.parent.id, t)));
    await next.settle();
    expect(next.fake.resumes).toHaveLength(1);
    const heard = next.woken().map((t) => t.text).join('\n');
    for (const t of texts) expect(heard.split(t)).toHaveLength(2);
  });

  it.each(['the report first', 'the message first'])('a user message sent at the same moment starts no second process: %s', async (order) => {
    const w = await world();
    const next = await w.restart();
    // Queued already, so the wake and the message begin side by side.
    await next.runtime.queueNews(await next.row(w.parent.id), REPORT, undefined, undefined, true);
    const wake = () => next.runtime.delegation.wakeIfIdle(w.parent.id);
    const write = () => next.runtime.reply(w.parent.id, 'And this');
    await Promise.all((order === 'the report first' ? [wake, write] : [write, wake]).map((go) => go()));
    await next.settle();
    expect(next.fake.resumes).toHaveLength(1);
    const all = next.fake.turns.map((t) => t.text).join('\n');
    expect(all.split(REPORT)).toHaveLength(2);
    expect(all.split('And this')).toHaveLength(2);
  });

  it('a report that comes while the user’s message is starting the agent goes along with it, not beside it', async () => {
    const w = await world();
    const next = await w.restart();
    const resume = next.adapter.resume.bind(next.adapter);
    const wakes: Promise<void>[] = [];
    next.adapter.resume = (...args) => {
      wakes.push(next.runtime.delegation.wakeIfIdle(w.parent.id));
      return resume(...args);
    };
    await next.runtime.queueNews(await next.row(w.parent.id), REPORT, undefined, undefined, true);
    await next.runtime.reply(w.parent.id, 'And this');
    await Promise.all(wakes);
    await next.settle();
    expect(next.fake.resumes).toHaveLength(1);
    expect(next.fake.turns.map((t) => t.text)).toEqual([`${REPORT}\n\nAnd this`]);
  });
});

describe('what does not wake it', () => {
  type World = Awaited<ReturnType<typeof world>>;
  const cases: [string, (w: World) => Promise<void>][] = [
    ['the user stopped it', (w) => w.first.workspace.setState(w.parent.id, 'done', 'Stopped', { stopped: true })],
    ['the restart cut its turn off', (w) => w.first.workspace.setState(w.parent.id, 'running', 'Working…')],
    ['it waits on the user', (w) => w.first.workspace.setState(w.parent.id, 'attention', 'Needs you · Review findings')],
    ['it is archived', (w) => w.first.workspace.setArchived('session', w.parent.id, true)],
  ];
  it.each(cases)('%s: a report queued before the start, and one after it', async (_why, change) => {
    const w = await world();
    await w.stop();
    await w.first.workspace.setDetail(w.parent.id, { inbox: ['[Kestrel] before'], wakeOwed: true });
    await change(w);
    const next = await w.restart();
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
    expect(next.fake.resumes).toHaveLength(0);
    expect((await next.stored(w.parent.id)).inbox).toContain('[Kestrel] before');
  });

  it('a busy one hears when its turn ends, once', async () => {
    const w = await world();
    const next = await w.restart();
    next.fake.hold = true;
    await next.runtime.reply(w.parent.id, 'Keep going');
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    expect(next.woken()).toHaveLength(0);
    next.fake.hold = false;
    next.fake.turns[0]!.done();
    await next.settle();
    expect(next.woken()).toHaveLength(1);
  });

  it('a report with completion "record", which goes with its next turn', async () => {
    const w = await world();
    const next = await w.restart();
    await next.runtime.delegation.deliver(w.parent.id, REPORT, undefined, true);
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
    await next.runtime.reply(w.parent.id, 'Go on');
    await next.settle();
    expect(next.fake.turns.map((t) => t.text)).toEqual([`${REPORT}\n\nGo on`]);
  });

  it('news that only waits for its next turn, before or after a start', async () => {
    const w = await world();
    await w.first.runtime.queueNews(await w.first.row(w.parent.id), '[Kestrel] This session was moved.');
    const next = await w.restart();
    await next.runtime.queueNews(await next.row(w.parent.id), '[Kestrel] A ticket was picked.');
    await next.runtime.delegation.wakeIfIdle(w.parent.id);
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
  });

  it('a workflow’s stage with no process: its run decides', async () => {
    const w = await world();
    const next = await w.restart();
    vi.spyOn(next.runtime.workflowRunner, 'isStage').mockImplementation((id) => id === w.parent.id);
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
  });

  it('but a workflow’s outcome wakes that stage, also when it came while Kestrel was starting', async () => {
    const w = await world();
    const next = await w.restart(false);
    vi.spyOn(next.runtime.workflowRunner, 'isStage').mockImplementation((id) => id === w.parent.id);
    await next.runtime.deliverWorkflowResult(w.parent.id, '[Kestrel] The run finished.');
    // A plain report beside it does not take that away.
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    await next.settle();
    expect(next.fake.turns).toHaveLength(0);
    // Stored as such: Kestrel stopping before it was ready loses nothing.
    expect((await next.stored(w.parent.id)).wakeOwed).toBe('workflow');
    await next.runtime.delegation.releaseWakes();
    await next.settle();
    expect(next.fake.turns).toHaveLength(1);
    expect(next.fake.turns[0]!.text).toContain('The run finished.');
    expect(next.fake.turns[0]!.text).toContain(REPORT);
  });

  it('while Kestrel is stopping: the report is stored and wakes it at the next start', async () => {
    const w = await world();
    const next = await w.restart();
    await next.runtime.shutdown();
    await next.runtime.delegation.deliver(w.parent.id, REPORT);
    // A start still finishing when Kestrel stops opens nothing again.
    await next.runtime.delegation.releaseWakes();
    expect(next.fake.resumes).toHaveLength(0);
    const again = await w.restart();
    await again.settle();
    expect(again.woken().map((t) => t.text)).toEqual([REPORT]);
  });
});
