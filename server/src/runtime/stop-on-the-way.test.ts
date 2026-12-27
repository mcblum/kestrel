// Stop while a turn is on its way to an agent that works on nothing (runtime/turns.ts `sendAdmitted`), with no restart
// about to happen: once Stop has answered, that turn does not begin, and what was written waits for the user.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, quiesce, until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter(), codex: agents.adapter(), opencode: agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-stop-'))));
  const quiet = () => quiesce(workspace, agents);
  const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'First' });
  await quiet();
  return { workspace, agents, runtime, session, quiet, texts: () => agents.turns.map((t) => t.text.trim()), row: async () => (await workspace.state()).sessions.find((s) => s.id === session.id)!, queue: () => runtime.recordOf(session.id)!.queue };
}
type World = Awaited<ReturnType<typeof world>>;

/** Where a turn on its way waits: before its session reads as running, while that is stored, and once it is. */
const PLACES = ['before', 'while', 'after'] as const;
function pause(w: World, place: (typeof PLACES)[number]) {
  let go = () => undefined as void;
  let reached = false;
  const opened = new Promise<void>((resolve) => (go = resolve));
  const wait = () => ((reached = true), opened);
  const setState = w.workspace.setState.bind(w.workspace);
  const beforePrompt = w.runtime.delegation.beforePrompt.bind(w.runtime.delegation);
  const spies = [
    vi.spyOn(w.workspace, 'setState').mockImplementation(async (id, state, ...rest) => {
      const here = state === 'running' && !reached;
      if (here && place === 'while') await wait();
      await setState(id, state, ...rest);
      if (here && place === 'after') await wait();
    }),
    vi.spyOn(w.runtime.delegation, 'beforePrompt').mockImplementation(async (id) => {
      if (place === 'before' && !reached) await wait();
      return beforePrompt(id);
    }),
  ];
  return { reached: () => until(() => reached, 'the turn to be on its way'), go: () => (spies.forEach((spy) => spy.mockRestore()), go()) };
}

describe.each(PLACES)('Stop on a turn on its way (%s its session reads as running)', (place) => {
  it('keeps the message for the user, who can send it once', async () => {
    const w = await world();
    const at = pause(w, place);
    const reply = w.runtime.reply(w.session.id, 'Second');
    await at.reached();
    await w.runtime.stop(w.session.id);
    at.go();
    expect(await reply).toBe('queued');
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
    expect(w.queue()).toMatchObject({ held: true, items: [{ text: 'Second' }] });
    expect(await w.row()).toMatchObject({ state: 'done', stopped: true });
    await w.runtime.sendQueued(w.session.id);
    await w.quiet();
    expect(w.texts()).toEqual(['First', 'Second']);
    expect(w.queue().items).toEqual([]);
  });

  it('leaves alone what is sent after the Stop, however late the stopped one gives up', async () => {
    const w = await world();
    const rec = w.runtime.recordOf(w.session.id)!;
    const from = (sessionId: string) => ({ fromAgent: true as const, from: { kind: 'work' as const, sessionId, title: sessionId, body: '', askId: `ask-${sessionId}` } });
    const at = pause(w, place);
    const first = w.runtime.reply(w.session.id, 'Second', {}, from('asker-a')).catch((error: Error) => error.message);
    await at.reached();
    await w.runtime.stop(w.session.id);
    w.agents.hold = true;
    const next = w.runtime.reply(w.session.id, 'Third', {}, from('asker-b'));
    // As far as it gets by itself.
    await new Promise((resolve) => setTimeout(resolve, 20));
    at.go();
    expect(await first).toMatch(/was stopped/);
    expect(await next).toBe('sent');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.texts()).toEqual(['First', 'Third']);
    expect(w.runtime.isRunning(w.session.id)).toBe(true);
    expect(await w.row()).toMatchObject({ state: 'running' });
    expect(rec).toMatchObject({ stopped: false, askers: ['asker-b'], asks: [{ who: 'asker-b', id: 'ask-asker-b' }] });
    expect(await w.workspace.storedDetail(w.session.id)).toMatchObject({ askers: ['asker-b'] });
    w.agents.hold = false;
    w.agents.turns.at(-1)!.done();
    await w.quiet();
  });

  it('of several sent after the Stop one begins, and the others wait in the queue and go once each after it', async () => {
    const w = await world();
    const at = pause(w, place);
    const first = w.runtime.reply(w.session.id, 'Second', {}, { fromAgent: true }).catch((error: Error) => error.message);
    await at.reached();
    await w.runtime.stop(w.session.id);
    w.agents.hold = true;
    const next = ['Third', 'Fourth', 'Fifth'].map((text) => w.runtime.reply(w.session.id, text, {}, { fromAgent: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    at.go();
    expect(await first).toMatch(/was stopped/);
    expect(await Promise.all(next)).toEqual(['sent', 'queued', 'queued']);
    expect(w.texts()).toEqual(['First', 'Third']);
    expect(w.queue().items.map((m) => m.text)).toEqual(['Fourth', 'Fifth']);
    w.agents.hold = false;
    w.agents.turns.at(-1)!.done();
    await w.quiet();
    expect(w.texts()).toHaveLength(3);
    expect(w.texts()[2]).toMatch(/^Fourth\s+Fifth$/);
    expect(w.queue().items).toEqual([]);
  });

  it('keeps a queue sent with Send now', async () => {
    const w = await world();
    w.runtime.recordOf(w.session.id)!.queue = { held: true, items: [{ id: 'q', text: 'Second' }] };
    const at = pause(w, place);
    const sending = w.runtime.sendQueued(w.session.id).catch((error: Error) => error.message);
    await at.reached();
    await w.runtime.stop(w.session.id);
    at.go();
    expect(await sending).toMatch(/was stopped/);
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
    expect(w.queue()).toMatchObject({ held: true, items: [{ id: 'q' }] });
  });

  it('refuses another session’s message, which then is in no queue', async () => {
    const w = await world();
    const at = pause(w, place);
    const reply = w.runtime.reply(w.session.id, 'From a peer', {}, { fromAgent: true }).catch((error: Error) => error.message);
    await at.reached();
    await w.runtime.stop(w.session.id);
    at.go();
    expect(await reply).toMatch(/was stopped/);
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
    expect(w.queue().items).toEqual([]);
  });

  it('leaves the reports it was woken for in its inbox, without calling that a failure', async () => {
    const w = await world();
    const rec = w.runtime.recordOf(w.session.id)!;
    rec.inbox.push('A report');
    const at = pause(w, place);
    const waking = w.runtime.delegation.drainInbox(w.session.id);
    await at.reached();
    await w.runtime.stop(w.session.id);
    at.go();
    await waking;
    await w.quiet();
    expect(w.texts()).toEqual(['First']);
    expect(rec.inbox).toEqual(['A report']);
    expect(rec.messages.filter((m) => m.notice === 'error')).toEqual([]);
  });
});

it('of two messages at once to an agent that works on nothing, with no Stop, one begins and the other waits', async () => {
  const w = await world();
  w.agents.hold = true;
  const both = ['Second', 'Third'].map((text) => w.runtime.reply(w.session.id, text, {}, { fromAgent: true }));
  expect(await Promise.all(both)).toEqual(['sent', 'queued']);
  expect(w.texts()).toEqual(['First', 'Second']);
  w.agents.hold = false;
  w.agents.turns.at(-1)!.done();
  await w.quiet();
  expect(w.texts()).toEqual(['First', 'Second', 'Third']);
});

it.each(['while', 'after'] as const)('Stop on a compaction on its way (%s): it does not begin', async (place) => {
  const w = await world();
  const at = pause(w, place);
  const compacting = w.runtime.compact(w.session.id).catch((error: Error) => error.message);
  await at.reached();
  await w.runtime.stop(w.session.id);
  at.go();
  expect(await compacting).toMatch(/was stopped/);
  await w.quiet();
  expect(w.agents.compactions).toEqual([]);
  expect(await w.row()).toMatchObject({ state: 'done', stopped: true });
});

it.each(['while', 'after'] as const)('Stop on the first start of an agent that never ran (%s): its prompt and the message are both there for the next', async (place) => {
  const w = await world();
  const project = await w.runtime.registerProject(makeRepo(), 'app');
  const lead = await w.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'The task', prepareOnly: true });
  await w.quiet();
  const at = pause(w, place);
  const reply = w.runtime.reply(lead.id, 'Begin');
  await at.reached();
  await w.runtime.stop(lead.id);
  at.go();
  expect(await reply).toBe('queued');
  await w.quiet();
  expect(w.texts()).toEqual(['First']);
  expect(w.runtime.recordOf(lead.id)!.messages.filter((m) => m.text === 'Begin')).toEqual([]);
  await w.runtime.sendQueued(lead.id);
  await until(() => w.agents.turns.length === 2, 'the agent to start');
  await w.quiet();
  expect(w.texts()[1]).toMatch(/The task[\s\S]*Begin/);
  expect(w.texts()[1]!.match(/The task/g)).toHaveLength(1);
});
