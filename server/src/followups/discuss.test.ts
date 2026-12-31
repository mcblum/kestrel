// "Discuss in sidebar" through the window's own route, a real runtime and two computers of an account (followups/discuss.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Followup, Session } from '@kestrel/agent-contract/core';
import { ASIDE_TOOL_REFUSAL, ownedByFollowup } from '@kestrel/agent-contract/sessions';
import { decisionAsideKey, decisionRev, privateAsideKey } from '@kestrel/factories';
import { account, closeDesks, laptopWindow, type Desk } from '../connect/link/two-desks.ts';
import { keptFollowupId } from '../shared/account-followups.ts';
import { type Quiescent, whenQuiet } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { discussDecision } from './discuss.ts';
import { bookWithKept } from './from-run.ts';
import { FollowupsService } from './service.ts';
import { judgedFollowup } from './stays.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
let quiets: Quiescent[] = [];
beforeEach(() => { quiets = []; });
afterEach(closeDesks);
const quiet = (check: () => boolean | Promise<boolean>, what: string) => whenQuiet(check, what, ...quiets);

const ID = keptFollowupId('f1', 'daily');
const DECISION = { topic: 'storage', options: [{ id: 'move', label: 'Move two replicas', detail: 'Rebuilds each replica.' }, { id: 'grow', label: 'Enlarge the disk' }] };
const QUESTION = 'How should storage be handled?';

async function world() {
  const a = await account();
  quiets.push(a.laptop.workspace, a.laptop.fake, a.mini.workspace, a.mini.fake);
  for (const desk of [a.laptop, a.mini]) desk.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: `answer ${turn.n}`, delta: `answer ${turn.n}`, done: true });
  const followups = new FollowupsService({ book: a.laptop.workspace.followups, workspace: a.laptop.workspace, runtime: a.laptop.runtime });
  const w = await laptopWindow(a.laptop, true, { followups });
  /** The list a workflow keeps, with no session behind it. */
  const kept = (project: string | null, over: { context?: string; options?: typeof DECISION.options } = {}) => a.laptop.workspace.followups.change((fields, at) => bookWithKept(fields, {
    factory: 'f1', key: 'daily', title: 'Morning report', project, workflow: 'Daily',
    items: [{ id: 'storage', text: QUESTION, context: over.context ?? 'A volume is 96% full.', decision: { ...DECISION, options: over.options ?? DECISION.options } }, { id: 'log', text: 'Rotate the log' }],
  }, at));
  const row = async (id = ID) => (await followups.view()).rows.find((r) => r.id === id)!;
  const discuss = async (id = ID, body: Record<string, unknown> = {}) => {
    const item = (await row(id)).items[0]!;
    return w.post('/api/followups/discuss', { id, key: item.key, rev: decisionRev(item), ...body });
  };
  return { a, w, followups, kept, row, discuss };
}

const sessionOf = (posted: { status: number; body: Record<string, unknown> | null }): Session => {
  expect(posted).toMatchObject({ status: 200 });
  return (posted.body as { session: Session }).session;
};
const publish = async (from: Desk, to: Desk) => {
  await from.desk.held!.run();
  await to.desk.replica!.run();
};
const agentOther = (agent: string) => (agent === 'claude' ? 'codex' : 'claude');

describe('discussing a question of a list a workflow made', () => {
  it('opens a read-only sidebar told the question, evidence and every option, and changes nothing in the list', async () => {
    const t = await world();
    const repo = await t.a.laptop.runtime.registerProject(makeRepo(), 'repo');
    await t.kept(repo.id);
    const before = await t.row();
    const aside = sessionOf(await t.discuss());
    expect(ownedByFollowup(aside.aside!)).toBe(true);
    expect(aside).toMatchObject({ startedIn: repo.id, aside: { name: 'storage' } });
    const told = (await t.a.laptop.workspace.storedDetail(aside.id))!;
    expect(told.settings?.permission).toBe('readonly');
    for (const words of [QUESTION, 'A volume is 96% full.', 'Move two replicas: Rebuilds each replica.', 'Enlarge the disk', 'The user has not chosen.']) expect(told.inbox?.[0]).toContain(words);
    expect(t.a.laptop.fake.turns).toHaveLength(0);
    expect(await t.w.post(`/api/sessions/${aside.id}/reply`, { text: 'Is moving safe?' })).toMatchObject({ status: 200 });
    await t.a.laptop.settle();
    const turn = t.a.laptop.fake.turns.at(-1)!;
    expect(turn.text).toContain(QUESTION);
    expect(turn.text).toContain('Is moving safe?');
    const state = await t.a.laptop.workspace.state();
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]).toMatchObject({ worktreePath: null, filing: { status: 'hidden' } });
    expect(await t.row()).toEqual(before);
  });

  it('opens the one there is again, and another once its options change', async () => {
    const t = await world();
    await t.kept(null);
    const [first, second] = await Promise.all([t.discuss(), t.discuss()]);
    expect(sessionOf(first).id).toBe(sessionOf(second).id);
    expect(sessionOf(await t.discuss()).id).toBe(sessionOf(first).id);
    const old = (await t.row()).items[0]!;
    await t.kept(null, { options: [DECISION.options[0]!, { id: 'grow', label: 'Double the disk' }] });
    expect(sessionOf(await t.discuss()).id).not.toBe(sessionOf(first).id);
    expect(await t.discuss(ID, { rev: decisionRev(old) })).toMatchObject({ status: 409 });
    expect(await t.discuss(ID, { key: (await t.row()).items[1]!.key })).toMatchObject({ status: 409 });
  });

  it('refuses its agent every tool that starts or changes something', async () => {
    const t = await world();
    await t.kept(null);
    const aside = sessionOf(await t.discuss());
    const host = (t.a.laptop.runtime as unknown as { toolHost(id: string): Record<string, (args: unknown) => Promise<unknown>> }).toolHost(aside.id);
    for (const tool of ['delegate', 'followupCheck', 'followupPlan', 'followupChange', 'spawn']) if (host[tool]) expect(await host[tool]({})).toEqual({ text: ASIDE_TOOL_REFUSAL, isError: true });
    expect(host.delegate).toBeDefined();
  });

  it('is made again with another agent until something is asked, told the same', async () => {
    const t = await world();
    await t.kept(null);
    const first = sessionOf(await t.discuss());
    const other = agentOther(first.agent);
    const remade = sessionOf(await t.w.post(`/api/sessions/${first.id}/asides`, { at: first.aside!.at, key: first.aside!.key, agent: other }));
    expect(remade).toMatchObject({ agent: other, aside: { sessionId: first.aside!.sessionId, key: first.aside!.key } });
    expect((await t.a.laptop.workspace.state()).sessions.map((s) => s.id)).toEqual([remade.id]);
    expect((await t.a.laptop.workspace.storedDetail(remade.id))?.inbox?.[0]).toContain(QUESTION);
  });

  it('is drawn, asked and made again on the account’s other computers', async () => {
    const t = await world();
    await t.kept(null);
    const aside = sessionOf(await t.discuss());
    await publish(t.a.laptop, t.a.mini);
    await quiet(async () => (await t.a.mini.workspace.view()).sessions.some((s) => s.id === aside.id), 'the other computer lists it');
    expect((await t.a.mini.workspace.view()).sessions.find((s) => s.id === aside.id)).toMatchObject({ runsOn: t.a.laptop.id(), aside: { key: aside.aside!.key }, filing: { status: 'hidden' } });
    const there = await laptopWindow(t.a.mini, true);
    const other = agentOther(aside.agent);
    const remade = sessionOf(await there.post(`/api/sessions/${aside.id}/asides`, { at: aside.aside!.at, key: aside.aside!.key, agent: other }));
    expect(remade).toMatchObject({ agent: other, aside: { key: aside.aside!.key } });
    expect((await t.a.mini.workspace.view()).sessions.filter((s) => s.aside).map((s) => s.id)).toEqual([remade.id]);
    expect(await there.post(`/api/sessions/${remade.id}/reply`, { text: 'Which is safer?' })).toMatchObject({ status: 200 });
    await t.a.laptop.settle();
    expect(t.a.laptop.fake.turns.at(-1)!.text).toContain('Which is safer?');
    expect(t.a.laptop.fake.turns.at(-1)!.text).toContain(QUESTION);
  });

  it('gets a new one that stays when the list came to hold a key after its sidebar was made', async () => {
    const t = await world();
    await t.kept(null);
    const shared = sessionOf(await t.discuss());
    await t.kept(null, { context: `It logs in with ghp_${'a1B2'.repeat(9)}` });
    const aside = sessionOf(await t.discuss());
    expect(aside.id).not.toBe(shared.id);
    expect(aside.aside?.stays).toBe(true);
    expect(sessionOf(await t.discuss()).id).toBe(aside.id);
  });

  it('stays on this computer when the list holds a key', async () => {
    const t = await world();
    await t.kept(null, { context: `It logs in with ghp_${'a1B2'.repeat(9)}` });
    const aside = sessionOf(await t.discuss());
    expect(aside.aside?.stays).toBe(true);
    await publish(t.a.laptop, t.a.mini);
    expect((await t.a.mini.workspace.view()).sessions).toEqual([]);
  });
});

const list: Followup = { title: 'Storage', items: [{ text: QUESTION, checked: false, decision: DECISION }] };

async function replied(t: Awaited<ReturnType<typeof world>>, desk: Desk) {
  const repo = await desk.runtime.registerProject(makeRepo(), 'repo');
  const main = await desk.runtime.start({ agent: 'claude', projectId: repo.id, prompt: 'Look at storage' });
  await desk.settle();
  const messages = desk.runtime.overlay(main.id)!.messages;
  const turn = messages.find((m) => m.author === 'you')!.id!;
  const replyId = messages.findLast((m) => m.author === 'agent')!.id!;
  const { bookWithNew } = await import('../shared/account-followups.ts');
  const { followupId } = await import('@kestrel/factories');
  const id = followupId(main.id, turn);
  await t.a.laptop.workspace.followups.change((fields, at) => ({ book: bookWithNew(fields, id, { session: main.id, turn, project: null, replyId, at }, { ...list, items: list.items.map((i) => ({ ...i, key: 'k1' })) }, at), answer: undefined }));
  return { main, id, replyId };
}

describe('discussing a question of a reply', () => {
  const KEYED = `It logs in with ghp_${'a1B2'.repeat(9)}`;
  /** The user's edit that makes the list one that may not leave this computer. */
  const describeWith = async (t: Awaited<ReturnType<typeof world>>, id: string, description: string) => {
    const { bookWithChange, followupOf } = await import('../shared/account-followups.ts');
    await t.a.laptop.workspace.followups.change((fields, at) => {
      const before = followupOf(fields, id)!.followup;
      return { book: bookWithChange(fields, id, before, { ...before, description }, at), answer: undefined };
    });
  };


  it('starts from that reply, with the conversation before it', async () => {
    const t = await world();
    const { main, id, replyId } = await replied(t, t.a.laptop);
    const aside = sessionOf(await t.discuss(id));
    expect(aside).toMatchObject({ hostId: main.id, aside: { sessionId: main.id, at: replyId, name: 'storage' } });
    expect(t.a.laptop.fake.forks).toHaveLength(1);
    expect((await t.a.laptop.workspace.storedDetail(aside.id))?.inbox?.[0]).toContain('Enlarge the disk');
  });

  it('starts on the computer that runs the session', async () => {
    const t = await world();
    const { main, id } = await replied(t, t.a.mini);
    await publish(t.a.mini, t.a.laptop);
    await quiet(async () => (await t.a.laptop.workspace.view()).sessions.some((s) => s.id === main.id), 'the laptop lists it');
    const aside = sessionOf(await t.discuss(id));
    expect(ownedByFollowup(aside.aside!)).toBe(false);
    expect((await t.a.laptop.workspace.view()).sessions.find((s) => s.id === aside.id)).toMatchObject({ runsOn: t.a.mini.id(), aside: { sessionId: main.id } });
    expect((await t.a.mini.workspace.state()).sessions.some((s) => s.id === aside.id)).toBe(true);
  });

  it.each(['laptop', 'mini'] as const)('stays on this computer once the list holds a key, with its session on the %s', async (where) => {
    const t = await world();
    const { main, id } = await replied(t, t.a[where]);
    if (where === 'mini') {
      await publish(t.a.mini, t.a.laptop);
      await quiet(async () => (await t.a.laptop.workspace.view()).sessions.some((s) => s.id === main.id), 'the laptop lists it');
    }
    // One made while the list could be shared is not used again.
    const shared = sessionOf(await t.discuss(id));
    expect(shared.aside!.stays).toBeUndefined();
    const forks = t.a[where].fake.forks.length;
    await describeWith(t, id, KEYED);
    const aside = sessionOf(await t.discuss(id));
    expect(aside.id).not.toBe(shared.id);
    expect(aside.aside).toMatchObject({ stays: true, key: privateAsideKey(shared.aside!.key) });
    expect(ownedByFollowup(aside.aside!)).toBe(true);
    expect((await t.a.laptop.workspace.storedDetail(aside.id))?.inbox?.[0]).toContain(KEYED);
    expect(t.a[where].fake.forks).toHaveLength(forks);
    expect(sessionOf(await t.discuss(id)).id).toBe(aside.id);
    await publish(t.a.laptop, t.a.mini);
    const there = await t.a.mini.workspace.view();
    expect(there.sessions.some((s) => s.id === aside.id)).toBe(false);
    for (const s of (await t.a.mini.workspace.state()).sessions) expect(JSON.stringify(await t.a.mini.workspace.storedDetail(s.id))).not.toContain('ghp_');
  });

  it.each([0, 1, 2])('sends nothing of a private text that is taken out while it is asked (after %i readings)', async (readings) => {
    const t = await world();
    const { main, id } = await replied(t, t.a.mini);
    await publish(t.a.mini, t.a.laptop);
    await quiet(async () => (await t.a.laptop.workspace.view()).sessions.some((s) => s.id === main.id), 'the laptop lists it');
    const lists = t.a.laptop.workspace.followups;
    const clean = await lists.book();
    await describeWith(t, id, KEYED);
    const keyed = await lists.book();
    // What the window drew has the private text too.
    const { key, ...item } = (await t.row(id)).items[0]!;
    const real = lists.book.bind(lists);
    let read = 0;
    vi.spyOn(lists, 'book').mockImplementation(async (tx) => (tx ? real(tx) : read++ < readings ? keyed : clean));
    const aside = sessionOf(await t.w.post('/api/followups/discuss', { id, key, rev: decisionRev(item) }));
    expect(read).toBeGreaterThan(0);
    const told = await Promise.all((await t.a.mini.workspace.state()).sessions.map((s) => t.a.mini.workspace.storedDetail(s.id)));
    expect(JSON.stringify(told)).not.toContain('ghp_');
    // Judged private, it is here; judged clean, it is told nothing private and may start from the reply.
    expect(told).toHaveLength(aside.aside!.stays ? 1 : 2);
  });

  it('is told only the question once the session is archived, and goes when the session is deleted', async () => {
    const t = await world();
    const { main, id } = await replied(t, t.a.laptop);
    await t.a.laptop.runtime.archiveSession(main.id);
    const aside = sessionOf(await t.discuss(id));
    expect(ownedByFollowup(aside.aside!)).toBe(true);
    expect(t.a.laptop.fake.forks).toHaveLength(0);
    await t.a.laptop.workspace.deleteSession(main.id);
    expect((await t.a.laptop.workspace.state()).sessions).toEqual([]);
  });
});

describe('a list kept off Kestrel Connect', () => {
  const only = (off: string | null) => (project: string | null) => project === off;

  it.each(['its own project', 'no project', 'a box of its plan', 'a combination of its plan'] as const)('is private for %s, and never handed a sidebar of another computer', async (what) => {
    const t = await world();
    const repo = await t.a.laptop.runtime.registerProject(makeRepo(), 'repo');
    const secret = await t.a.laptop.runtime.registerProject(makeRepo(), 'secret');
    const project = what === 'its own project' ? secret.id : what === 'no project' ? null : repo.id;
    await t.kept(project);
    if (what.endsWith('plan')) {
      const part = what.startsWith('a box') ? { boxes: { b: { id: 'b', track: 't', at: 0, name: 'B', by: 'session', project: secret.id } } }
        : { combines: { c: { id: 'c', project: secret.id, track: null, by: 'user', at: 1, state: 'offered', parts: [] } } };
      await t.followups.plan(ID, () => ({ state: 'ready', at: 1, tracks: { t: 0 }, boxes: {}, places: {}, picks: {}, needs: {}, dates: {}, work: {}, ...part }) as never);
    }
    const row = await t.row();
    const deps = (off: string | null) => {
      const elsewhere = { id: 'there', runsOn: 'mini', createdAt: 1, aside: { sessionId: 'followup:x', at: '', summary: '', key: decisionAsideKey(ID, row.items[0]!) } };
      const openAbout = vi.fn(async () => ({ id: 'here' }));
      return { openAbout, all: { followup: (id: string) => judgedFollowup(t.a.laptop.workspace, only(off), id), sessions: async () => [elsewhere], asides: { openAbout }, openThere: vi.fn(), agentHere: async () => 'claude'} as never };
    };
    const asked = { id: ID, key: row.items[0]!.key!, rev: decisionRev(row.items[0]!) };
    const kept = deps(what === 'no project' ? null : secret.id);
    expect(await discussDecision(kept.all, asked)).toEqual({ id: 'here' });
    expect(kept.openAbout).toHaveBeenCalledWith(ID, expect.objectContaining({ stays: true, key: privateAsideKey(decisionAsideKey(ID, row.items[0]!)) }));
    expect(await discussDecision(deps('another').all, asked)).toMatchObject({ id: 'there' });
  });

  it('still starts from the reply where only its session stays, and is its session’s', async () => {
    const t = await world();
    const { main, id } = await replied(t, t.a.laptop);
    const project = (await t.a.laptop.workspace.state()).sessions.find((s) => s.id === main.id)!.startedIn;
    t.a.laptop.runtime.connectKeptOff = only(project);
    const aside = sessionOf(await t.discuss(id));
    expect(aside).toMatchObject({ aside: { sessionId: main.id } });
    expect(sessionOf(await t.discuss(id)).id).toBe(aside.id);
  });
});
