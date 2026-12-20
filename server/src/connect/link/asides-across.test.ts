// A sidebar of a session another computer runs (Matt, 2026-12-20: "if I'm interfacing with a session running on a Mac
// Mini but I'm on my laptop, I should still be able to chat about a thing"): the laptop's window calls the routes it
// calls for a session of its own, and the funnel carries them to the Mac mini, which makes the sidebar, runs it and
// publishes its head under a kind of its own. The laptop draws it in its pane and lists it nowhere, as it does its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Session, WorkspaceState } from '@kestrel/agent-contract/model';
import { asHeadRecord, ASIDE_HEAD_KIND } from '@kestrel/agent-contract/shared/machines';
import { findingAsideKey } from '@kestrel/agent-contract/shared/findings';
import { asideRefusal } from '@kestrel/agent-contract/shared/asides';
import { turnFooters } from '@kestrel/agent-contract/shared/turns';
import { scriptedFollowupAsk } from '../../followup.ts';
import { makeRepo } from '../../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../../test-timeouts.ts';
import { type Quiescent, until, whenQuiet } from '../../test-agent.ts';
import { account, closeDesks, laptopWindow, type Desk } from './two-desks.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
afterEach(closeDesks);
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const REPLY = 'Done. Next:\n1. Run the tests\n2. Ship it';

/** Whether a session is in any list of the view: a tree, a project's, a group's. */
const listed = (view: WorkspaceState, id: string): boolean => Object.values(view.trees).some((tree) => JSON.stringify(tree).includes(id));

/** A session on the Mac mini with one finished turn in a real repository, drawn on the laptop, and the laptop's window. */
async function parentThere(agent: 'claude' | 'codex', askDelayMs = 0) {
  const scripted = scriptedFollowupAsk();
  const slow: typeof scripted = { ...scripted, ask: async (input) => { await new Promise((r) => setTimeout(r, askDelayMs)); return scripted.ask(input); } };
  const a = await account({}, { followupAsks: { claude: askDelayMs ? slow : scripted } });
  quiets.push(a.laptop.workspace, a.laptop.fake, a.mini.workspace, a.mini.fake);
  a.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: turn.n === 1 ? REPLY : `answer ${turn.n}`, delta: turn.n === 1 ? REPLY : `answer ${turn.n}`, done: true });
  const repo = await a.mini.runtime.registerProject(makeRepo(), 'repo');
  const main = await a.mini.runtime.start({ agent, projectId: repo.id, prompt: 'Build it' });
  await a.mini.settle();
  await publish(a.mini, a.laptop);
  await quiet(async () => (await a.laptop.workspace.view()).sessions.some((s) => s.id === main.id), 'the laptop lists the session');
  const w = await laptopWindow(a.laptop, true);
  const messages = a.mini.runtime.overlay(main.id)?.messages ?? (await a.mini.workspace.detail(main.id))!.messages;
  const point = messages.findLast((m: ChatMessage) => m.author === 'agent')!.id!;
  return { a, main, w, point, messages };
}

/** The Mac mini's held pass, then the laptop's reading of the heads. */
async function publish(from: Desk, to: Desk): Promise<void> {
  await from.desk.held!.run();
  await to.desk.replica!.run();
}

const texts = (messages: readonly ChatMessage[]) => messages.map((m) => m.text);
const liveTexts = (w: Awaited<ReturnType<typeof laptopWindow>>, id: string) => w.live.filter((l) => l.sessionId === id).flatMap((l) => texts((l.patch.messages ?? []) as ChatMessage[]));
const sessionOf = (posted: { body: Record<string, unknown> | null }) => (posted.body as { session: Session }).session;

describe.each(['claude', 'codex'] as const)('a sidebar of a %s session on another computer', (agent) => {
  it('starts from a turn’s foot there, is drawn here at once, and is listed nowhere on either computer', async () => {
    const { a, main, w, point } = await parentThere(agent);
    const started = await w.post(`/api/sessions/${main.id}/asides`, { at: point });
    expect(started.status).toBe(200);
    const aside = sessionOf(started);
    expect(aside.aside).toMatchObject({ sessionId: main.id, at: point, key: `point:${point}` });
    // Made there, a read-only guest of the parent, by the parent's own agent.
    const there = (await a.mini.workspace.state()).sessions.find((s) => s.id === aside.id)!;
    expect(there).toMatchObject({ hostId: main.id, agent });
    expect(a.mini.fake.forks).toHaveLength(1);
    // Drawn here at once, before its head arrives: in its pane, in no list.
    const view = await a.laptop.workspace.view();
    const here = view.sessions.find((s) => s.id === aside.id)!;
    expect(here).toMatchObject({ runsOn: a.mini.id(), hostId: main.id, aside: { sessionId: main.id, key: `point:${point}` }, filing: { status: 'hidden' } });
    expect(listed(view, aside.id)).toBe(false);
    // Asked again with the same key: the same one, and nothing forked again.
    expect(sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point })).id).toBe(aside.id);
    expect(a.mini.fake.forks).toHaveLength(1);
    // Its own head arrives, under a kind of its own, and it is still listed nowhere.
    await publish(a.mini, a.laptop);
    const head = await a.laptop.workspace.account.head(aside.id);
    expect(head).toMatchObject({ aside: { sessionId: main.id, key: `point:${point}` }, hostId: main.id });
    expect(listed(await a.laptop.workspace.view(), aside.id)).toBe(false);
    expect(listed(await a.mini.workspace.state(), aside.id)).toBe(false);
  });

  it('starts from a finding with its subject, and reopens by its key', async () => {
    const { a, main, w, point } = await parentThere(agent);
    const key = findingAsideKey(point, 'f1');
    const subject = { name: 'Finding #1', summary: 'Drafts are deleted after a week.', context: 'The finding: drafts go.' };
    const aside = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point, key, subject }));
    expect(aside.aside).toEqual({ sessionId: main.id, at: point, key, name: 'Finding #1', summary: 'Drafts are deleted after a week.', order: expect.any(Number) });
    expect((await a.mini.workspace.storedDetail(aside.id))?.inbox?.[0]).toContain('The finding: drafts go.');
    expect(sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point, key })).id).toBe(aside.id);
    // Checked here as the route checks it: a subject with no name is refused before anything is asked.
    expect(await w.post(`/api/sessions/${main.id}/asides`, { at: point, key: 'other', subject: { summary: 'x' } })).toMatchObject({ status: 400 });
  });

  it('is asked here and its answer streams here, read as any session there is', async () => {
    const { a, main, w, point } = await parentThere(agent);
    const aside = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point }));
    w.send({ type: 'watch', sessionId: aside.id });
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    a.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: `a${turn.n}`, text: 'it is so far', delta: 'it is so far', done: false });
      await gate;
      turn.emit({ type: 'message', id: `a${turn.n}`, text: 'it is right', delta: '', done: true });
    };
    expect(await w.post(`/api/sessions/${aside.id}/reply`, { text: 'Is that right?' })).toEqual({ status: 200, body: { outcome: 'sent' } });
    await until(() => a.mini.fake.turns.some((t) => t.text.includes('Is that right?')), 'it is asked there');
    // Its head says it runs: the laptop asks the Mac mini for its live output, and opening it lays the newest part over the copy.
    await publish(a.mini, a.laptop);
    await until(() => a.laptop.desk.remote.watching(aside.id) && a.laptop.desk.caller.connected(a.mini.id()), 'the laptop watches it there');
    await w.get(`/api/sessions/${aside.id}`);
    await until(() => liveTexts(w, aside.id).includes('it is so far'), 'the part streamed so far arrives');
    await new Promise((resolve) => setTimeout(resolve, 50)); // the watch request reaches the Mac mini
    release();
    await a.mini.settle();
    await until(() => liveTexts(w, aside.id).includes('it is right'), 'the finished answer arrives');
    await publish(a.mini, a.laptop);
    await quiet(async () => texts(((await w.get(`/api/sessions/${aside.id}`)) as { messages: ChatMessage[] }).messages).includes('it is right'), 'its conversation is read here');
    // Still in no list.
    expect(listed(await a.laptop.workspace.view(), aside.id)).toBe(false);
  });

  it('is made again with another agent before anything is asked, and the old one goes', async () => {
    const { a, main, w, point } = await parentThere(agent);
    const first = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point }));
    const other = agent === 'claude' ? 'codex' : 'claude';
    const remade = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point, key: first.aside!.key, agent: other }));
    expect(remade.id).not.toBe(first.id);
    expect(remade.agent).toBe(other);
    const there = (await a.mini.workspace.state()).sessions;
    expect(there.some((s) => s.id === first.id)).toBe(false);
    expect(there.find((s) => s.id === remade.id)?.aside?.key).toBe(first.aside!.key);
    // Drawn here at once, so its pane shows it; the old head goes with the next reading.
    expect((await a.laptop.workspace.view()).sessions.find((s) => s.id === remade.id)?.agent).toBe(other);
    await publish(a.mini, a.laptop);
    await quiet(async () => !(await a.laptop.workspace.view()).sessions.some((s) => s.id === first.id), 'the old one goes here');
  });

  it('an open answered late, after another desktop made it again there, never lists the old one here', async () => {
    const { a, main, w, point } = await parentThere(agent);
    // This computer reads the feed only when the test says, so the first sidebar never reaches it before it is gone.
    const replica = a.laptop.desk.replica!;
    const kick = replica.kick.bind(replica);
    replica.kick = () => undefined;
    // The answer to this window's open is held back there until the other desktop's request is done.
    const open = a.mini.runtime.asides.open.bind(a.mini.runtime.asides);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    a.mini.runtime.asides.open = async (...args) => { const made = await open(...args); await gate; return made; };
    const asking = w.post(`/api/sessions/${main.id}/asides`, { at: point });
    await until(async () => (await a.mini.workspace.state()).sessions.some((s) => s.aside?.sessionId === main.id), 'it is made there');
    const first = (await a.mini.workspace.state()).sessions.find((s) => s.aside?.sessionId === main.id)!;
    a.mini.runtime.asides.open = open;
    // Another desktop of the account makes it again with another agent: the request as the computer holding it runs it.
    const other = agent === 'claude' ? 'codex' : 'claude';
    const remade = await a.mini.runtime.asides.open(main.id, { at: point, key: first.aside!.key, agent: other });
    expect(remade.id).not.toBe(first.id);
    // Ordered there by a count that never repeats, not by the clock: made in the same millisecond, still told apart.
    expect(remade.aside!.order!).toBeGreaterThan(first.aside!.order!);
    await publish(a.mini, a.laptop);
    replica.kick = kick;
    // Now the late answer, naming the first one and nothing it replaced.
    release();
    // The window is sent to the current one, so the pane opens it and a draft moves there, never to the one gone.
    expect(sessionOf(await asking).id).toBe(remade.id);
    const sidebarsHere = async () => (await a.laptop.workspace.view()).sessions.filter((s) => s.aside?.sessionId === main.id).map((s) => s.id);
    expect(await sidebarsHere()).toEqual([remade.id]);
    await publish(a.mini, a.laptop);
    expect(await sidebarsHere()).toEqual([remade.id]);
  });

  it('is stopped here', async () => {
    const { a, main, w, point } = await parentThere(agent);
    const aside = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point }));
    a.mini.fake.hold = true;
    expect(await w.post(`/api/sessions/${aside.id}/reply`, { text: 'Think about it' })).toMatchObject({ status: 200 });
    await until(async () => (await a.mini.workspace.state()).sessions.find((s) => s.id === aside.id)?.state === 'running', 'it runs there');
    expect(await w.post(`/api/sessions/${aside.id}/stop`)).toEqual({ status: 204, body: null });
    a.mini.fake.hold = false;
    await a.mini.settle();
    expect((await a.mini.workspace.state()).sessions.find((s) => s.id === aside.id)?.state).not.toBe('running');
  });

  it('a followup checklist is made here from a reply there, though the model there takes longer than a plain request may', async () => {
    // The test desks give a plain request 400 ms; the model is asked for longer than that.
    const { a, main, w, messages } = await parentThere(agent, 900);
    const turn = turnFooters(messages, false).at(-1)!.fork.turn!;
    const made = await w.post(`/api/sessions/${main.id}/followup/${encodeURIComponent(turn)}`);
    expect(made.status).toBe(200);
    expect((made.body as { followup: { items: { text: string }[] } }).followup.items.map((i) => i.text)).toEqual(['Run the tests', 'Ship it']);
    // Made where the session runs: its reply there carries it.
    await a.mini.settle();
    expect(JSON.stringify(a.mini.runtime.overlay(main.id)?.messages ?? (await a.mini.workspace.detail(main.id))!.messages)).toContain('Run the tests');
  });
});

describe('a sidebar of a session on another computer, its cards and agents', () => {
  it('a card it raises is answered here', async () => {
    const { a, main, w, point } = await parentThere('claude');
    const aside = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point }));
    a.mini.fake.hold = true;
    a.mini.fake.script = (turn) => turn.emit({ type: 'needs-input', request: { id: 'q1', kind: 'question', tool: '', title: 'A question', detail: 'Which?', options: [], questions: [{ question: 'Which?', options: [{ label: 'This' }, { label: 'That' }] }] } as never });
    await w.post(`/api/sessions/${aside.id}/reply`, { text: 'Which one?' });
    const card = () => a.mini.runtime.overlay(aside.id)?.messages.find((m: ChatMessage) => m.input?.id === 'q1')?.input;
    await until(() => card() !== undefined, 'the card is raised there');
    expect((await w.post(`/api/sessions/${aside.id}/answer`, { requestId: 'q1', answers: { 'Which?': 'That' } })).status).toBe(204);
    await quiet(() => card()?.resolved !== undefined, 'the question is answered there');
  });

  it('of an OpenCode session: refused with OpenCode’s reason, and made with another agent', async () => {
    const a = await account();
    quiets.push(a.laptop.workspace, a.laptop.fake, a.mini.workspace, a.mini.fake);
    a.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
    const repo = await a.mini.runtime.registerProject(makeRepo(), 'repo');
    const main = await a.mini.runtime.start({ agent: 'opencode', projectId: repo.id, prompt: 'Build it' });
    await a.mini.settle();
    await publish(a.mini, a.laptop);
    await quiet(async () => (await a.laptop.workspace.view()).sessions.some((s) => s.id === main.id), 'the laptop lists the session');
    const w = await laptopWindow(a.laptop, true);
    const point = (await a.mini.workspace.detail(main.id))!.messages.findLast((m) => m.author === 'agent')!.id!;
    const refused = await w.post(`/api/sessions/${main.id}/asides`, { at: point });
    expect(refused.status).toBe(409);
    expect(refused.body?.error).toBe(asideRefusal('opencode'));
    const made = sessionOf(await w.post(`/api/sessions/${main.id}/asides`, { at: point, agent: 'claude' }));
    expect(made).toMatchObject({ agent: 'claude', aside: { sessionId: main.id } });
    expect((await a.laptop.workspace.view()).sessions.find((s) => s.id === made.id)?.aside?.sessionId).toBe(main.id);
  });
});

describe('a sidebar’s head', () => {
  const session = { id: 's2', title: 'Sidebar: a point', agent: 'claude', state: 'done', note: '', project: null, repos: [], filing: 'hidden', branch: null, request: null, createdAt: 1, updatedAt: 1, hostId: 's1', aside: { sessionId: 's1', at: 'm1', key: 'point:m1', summary: 'a point' } };
  const machine = { id: 'mini', name: 'Mac mini' };

  it('travels under its own kind, which a computer from before sidebars travelled does not open as a head', () => {
    expect(ASIDE_HEAD_KIND).not.toBe('head');
    expect(asHeadRecord({ v: 1, kind: ASIDE_HEAD_KIND, machine, session })?.head.aside).toEqual(session.aside);
  });

  it('carries the mark only under its kind, and only naming its host', () => {
    expect(asHeadRecord({ v: 1, kind: 'head', machine, session })?.head.aside).toBeUndefined();
    expect(asHeadRecord({ v: 1, kind: ASIDE_HEAD_KIND, machine, session: { ...session, hostId: 'other' } })).toBeNull();
    expect(asHeadRecord({ v: 1, kind: ASIDE_HEAD_KIND, machine, session: { ...session, aside: { ...session.aside, key: 'k'.repeat(301) } } })).toBeNull();
  });
});
