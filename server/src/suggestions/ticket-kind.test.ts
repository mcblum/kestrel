import { turnFactoriesOn } from '../test-factories.ts';
// The `ticket` suggestion end to end, through a real runtime with a scripted agent and the sample
// tracker: the `ticket_update` tool, each button, the standing answers, Undo, that it never blocks,
// Kestrel's own In progress proposal, and the refusals. No test reaches a real tracker.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { openSuggestions, suggestionsIn, type Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { asTicketAnswers, standingAnswer, withTicketAnswer } from '../shared/ticket-changes.ts';
import { FakeAgents } from '../test-agent.ts';
import { sessionTickets } from '../tickets/session.ts';
import { fakeTicketSource } from '../tickets/sources/fake.ts';
import { TicketStore } from '../tickets/store.ts';
import { syncTickets } from '../tickets/sync.ts';
import { Workspace } from '../workspace.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow } from '@kestrel/agent-contract/shared/workflow';
import { newRun, workflowStep, type Run } from '@kestrel/agent-contract/shared/workflow-run';
import { STEP_CARD_GONE, STEP_CARD_PAUSED } from '@kestrel/agent-contract/shared/workflow-steps';
import { SHOWN_TEXT } from './service.ts';
import { TICKET_WORK_KIND } from './ticket-work-kind.ts';
import { stepDeps } from '../workflows/step-host.ts';
import type { StepPresses } from './ticket-kind.ts';

const NOW = Date.parse('2026-11-22T12:00:00Z');
const KEY = 'fake:BELL-139';

async function world(opts: { on?: boolean; attach?: boolean; connected?: boolean } = {}) {
  const db = memoryPersistence();
  const workspace = new Workspace(db);
  const agents = new FakeAgents();
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-ticket-kind-')));
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, data, { suggestions: { settings: db } });
  const store = new TicketStore({ settings: { on: opts.on ?? true, off: [], show: 'page' as const } });
  const source = fakeTicketSource(() => NOW);
  const sync = syncTickets(async () => [source], store, () => true, () => NOW, false);
  await sync.check();
  const connected = opts.connected ?? true;
  runtime.useTickets(sessionTickets({ store, sync: { read: sync.read, sourceOf: async (t) => (connected ? sync.sourceOf(t) : null) }, workstreams: async () => (await workspace.state()).workstreams, liveSessions: async () => new Set((await workspace.state()).sessions.map((s) => s.id)), tag: (id, tag) => workspace.tagSession(id, tag), untag: (id, tag) => workspace.untagSession(id, tag) }));
  const results: ToolResult[] = [];
  let calls: Record<string, unknown>[] = [];
  agents.script = async (turn) => {
    prompts.push(turn.text);
    for (const args of calls) results.push(await (args.list ? turn.options.tools.ticketList!(args.list as never) : args.read ? turn.options.tools.ticketRead(typeof args.read === 'string' ? { key: args.read } : undefined) : turn.options.tools.ticketUpdate(args as never)));
  };
  const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'Work BELL-139' });
  await agents.settled();
  await runtime.idle(session.id);
  if (opts.attach ?? true) store.attach({ ticketKey: KEY, attachedTo: 'session', id: session.id, role: 'lead', at: NOW });
  const prompts: string[] = [];
  const turn = async (next: Record<string, unknown>[], text = 'Go on') => {
    calls = next;
    results.length = 0;
    await runtime.reply(session.id, text);
    await agents.settled();
    await runtime.idle(session.id);
    return [...results];
  };
  const suggestions = (): Suggestion[] => suggestionsIn(runtime.recordOf(session.id)?.messages ?? []);
  const status = () => store.ticket(KEY)!.status.name;
  return { db, workspace, prompts, session, runtime, agents, store, id: session.id, turn, suggestions, status };
}

describe('the ticket suggestion', () => {
  it('lists held tickets read-only by source, assignment, label, status and change time with paging', async () => {
    const w = await world({ attach: false });
    await turnFactoriesOn(w.runtime);
    const held = w.store.view().tickets.slice(0, 2).map((ticket, i) => ({
      ...ticket, labels: ['triage'], status: { name: 'To Do', category: 'todo' as const }, updatedAt: NOW + i,
    }));
    w.store.set('fake', { state: 'ready', value: held }, NOW);
    const list = { source: 'fake', assignedToMe: true, label: 'TRIAGE', status: 'todo', changedSince: NOW - 1, limit: 1 };
    const [first, second, empty] = await w.turn([{ list }, { list: { ...list, offset: 1 } }, { list: { ...list, label: 'missing' } }]);
    expect(JSON.parse(first!.text)).toMatchObject({ tickets: [{ key: held[1]!.key }], next: 1 });
    expect(JSON.parse(second!.text)).toMatchObject({ tickets: [{ key: held[0]!.key }], next: null });
    expect(JSON.parse(empty!.text)).toEqual({ tickets: [], next: null });
    expect(w.suggestions()).toEqual([]);
  });

  it('adds keyed changes to one card and asks no more after Allow always', async () => {
    const w = await world({ attach: false });
    await turnFactoriesOn(w.runtime);
    const [a, b] = w.store.view().tickets;
    expect(a && b).toBeTruthy();
    const calls = [a!, b!].map((ticket) => ({ key: ticket.key, change: 'comment', body: 'Grouped in triage.' }));
    expect(await w.turn(calls)).toEqual([{ text: SHOWN_TEXT }, { text: SHOWN_TEXT }]);
    const [card] = openSuggestions(w.runtime.recordOf(w.id)!.messages);
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages)).toHaveLength(1);
    expect(card?.detail).toContain(a!.ref);
    expect(card?.detail).toContain(b!.ref);
    await w.runtime.suggestions.answer(w.id, card!.id, 'always');
    const later = await w.turn(calls.map((change) => ({ ...change, body: 'Follow-up.' })));
    expect(later.every((result) => result.text.includes('Done without asking'))).toBe(true);
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages)).toEqual([]);
  });

  it('shows a card without pausing the turn, with Allow, Allow always, Deny and Don’t ask again', async () => {
    const w = await world();
    expect(await w.turn([{ change: 'in-progress', reason: 'Starting on it.' }])).toEqual([{ text: SHOWN_TEXT }]);
    const [card] = openSuggestions(w.runtime.recordOf(w.id)!.messages);
    expect(card).toMatchObject({ kind: 'ticket', title: 'Move BELL-139 to In progress?', reason: 'Starting on it.', state: 'open' });
    expect(card!.buttons.map((b) => b.label)).toEqual(['Allow', 'Allow always', 'Deny', 'Don’t ask again']);
    expect(w.status()).toBe('To Do'); // nothing moved until the user says so
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.id)!.state).toBe('done'); // never waits on the user
  });

  it('Allow moves the ticket through the tracker and offers Undo, which moves it back', async () => {
    const w = await world();
    await w.turn([{ change: 'in-progress' }]);
    const answered = await w.runtime.suggestions.answer(w.id, w.suggestions()[0]!.id, 'allow');
    expect(answered).toMatchObject({ state: 'answered', line: 'Moved BELL-139 to In Progress', undo: { from: 'To Do' } });
    expect(w.status()).toBe('In Progress');
    const undone = await w.runtime.suggestions.undo(w.id, answered.id);
    expect(undone.line).toBe('Moved BELL-139 back to To Do');
    expect(w.status()).toBe('To Do');
  });

  it('Deny and the × leave the ticket; Don’t ask again keeps that answer and later proposals are skipped', async () => {
    const w = await world();
    await w.turn([{ change: 'in-progress' }]);
    expect(await w.runtime.suggestions.dismiss(w.id, w.suggestions()[0]!.id)).toMatchObject({ state: 'dismissed', answer: 'deny', line: 'Left BELL-139 as it is' });
    await w.turn([{ change: 'in-review' }]);
    const never = await w.runtime.suggestions.answer(w.id, w.suggestions().at(-1)!.id, 'never');
    expect(never.state).toBe('dismissed');
    expect(w.status()).toBe('To Do');
    expect(standingAnswer(await w.runtime.suggestions.prefs.ticketAnswers(), 'in-review', 'fake')).toBe('never');
    const [skipped] = await w.turn([{ change: 'in-review' }]);
    expect(skipped!.text).toContain('chose not to be asked');
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages)).toHaveLength(0);
  });

  it('Allow always moves now, and the next such change is made without asking, said in the conversation with Undo', async () => {
    const w = await world();
    await w.turn([{ change: 'in-progress' }]);
    await w.runtime.suggestions.answer(w.id, w.suggestions()[0]!.id, 'always');
    expect(w.status()).toBe('In Progress');
    await w.runtime.suggestions.prefs.setTicketAnswer('in-review', 'sample', 'always');
    const [result] = await w.turn([{ change: 'in-review' }]);
    expect(result!.text).toContain('Done without asking');
    const auto = w.suggestions().at(-1)!;
    expect(auto).toMatchObject({ auto: true, state: 'answered', line: 'Moved BELL-139 to In Review', undo: { from: 'In Progress' } });
    expect(w.status()).toBe('In Review');
    await w.runtime.suggestions.undo(w.id, auto.id);
    expect(w.status()).toBe('In Progress');
  });

  it('a comment is added on Allow, with no Undo', async () => {
    const w = await world();
    await w.turn([{ change: 'comment', body: 'Opened a pull request for this.' }]);
    const card = w.suggestions()[0]!;
    expect(card).toMatchObject({ title: 'Add this comment to BELL-139?', detail: 'Opened a pull request for this.' });
    expect(card.reason).toBeUndefined();
    const answered = await w.runtime.suggestions.answer(w.id, card.id, 'allow');
    expect(answered).toMatchObject({ line: 'Commented on BELL-139' });
    expect(answered.undo).toBeUndefined();
  });

  it('is not proposed for a ticket already there or further', async () => {
    const w = await world();
    await w.runtime.suggestions.prefs.setTicketAnswer('in-review', 'sample', 'always');
    await w.turn([{ change: 'in-review' }]);
    const [skipped] = await w.turn([{ change: 'in-progress' }]);
    expect(skipped!.text).toContain('already In Review');
  });

  it('Kestrel proposes In progress when work starts, once', async () => {
    const w = await world();
    expect(await w.runtime.proposeTicketStarted(w.id)).toEqual({ text: SHOWN_TEXT });
    expect((await w.runtime.proposeTicketStarted(w.id)).text).toContain('already been asked');
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages)).toHaveLength(1);
  });

  it('refuses what it cannot do, with the reason', async () => {
    const w = await world();
    const [bad, empty] = await w.turn([{ change: 'done' }, { change: 'comment', body: ' ' }]);
    expect(bad).toMatchObject({ isError: true, text: expect.stringContaining('Nothing else about a ticket') });
    expect(empty).toMatchObject({ isError: true, text: expect.stringContaining('Give the comment') });
    expect((await (await world({ attach: false })).turn([{ change: 'in-progress' }]))[0]).toMatchObject({ isError: true, text: expect.stringContaining('has no ticket') });
    expect((await (await world({ on: false })).turn([{ change: 'in-progress' }]))[0]).toMatchObject({ isError: true, text: expect.stringContaining('Tickets are off') });
    expect((await (await world({ connected: false })).turn([{ change: 'in-progress' }]))[0]).toMatchObject({ isError: true, text: expect.stringContaining('not connected') });
  });
});

describe('ticket_read', () => {
  it('gives the ticket as the tracker has it, and refuses without one', async () => {
    const w = await world();
    const [read] = await w.turn([{ read: true }]);
    expect(read!.text).toContain('# BELL-139');
    expect(read!.text).toContain('Status: To Do');
    const none = await world({ attach: false });
    expect((await none.turn([{ read: true }]))[0]).toMatchObject({ isError: true });
  });

  it('reads a listed ticket named by its key without attaching it, and refuses a key Kestrel does not list', async () => {
    const w = await world({ attach: false });
    const [byRef, byKey, unknown] = await w.turn([{ read: 'docs-77' }, { read: 'fake:PLAT-318' }, { read: 'NOPE-9' }]);
    expect(byRef!.text).toContain('# DOCS-77');
    expect(byKey!.text).toContain('# PLAT-318');
    expect(unknown).toMatchObject({ isError: true });
    expect(unknown!.text).toContain('Kestrel does not list NOPE-9');
    expect(w.store.view().links).toEqual([]);
  });
});

describe('the standing answers', () => {
  it('are kept one per change and source, in order, and set back to Ask', () => {
    const answers = withTicketAnswer(withTicketAnswer([], 'comment', 'jira', 'never'), 'in-progress', 'jira', 'always');
    expect(answers.map((a) => a.change)).toEqual(['in-progress', 'comment']);
    expect(standingAnswer(answers, 'in-progress', 'jira')).toBe('always');
    expect(standingAnswer(answers, 'in-progress', 'gitlab@host')).toBeNull();
    expect(withTicketAnswer(answers, 'comment', 'jira', null)).toHaveLength(1);
    expect(asTicketAnswers([{ change: 'done', source: 'jira', answer: 'always' }, { change: 'comment', source: 'nope', answer: 'never' }, ...answers])).toEqual(answers);
  });
});

describe('a ticket named in the user’s message', () => {
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('is taken up as Work this ticket does: attached, tagged, given to the agent with that turn, said with Undo, and In progress proposed', async () => {
    const w = await world({ attach: false });
    await w.turn([], 'Please pick up BELL-139 next');
    await settle();
    expect(w.store.view().links).toMatchObject([{ ticketKey: KEY, attachedTo: 'session', id: w.id }]);
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.id)!.tags).toContain('BELL-139');
    expect(w.prompts.at(-1)).toContain('# BELL-139');
    expect(w.prompts.at(-1)).toContain('Please pick up BELL-139 next');
    const line = w.suggestions().find((s) => s.kind === TICKET_WORK_KIND)!;
    expect(line).toMatchObject({ state: 'answered', auto: true, line: 'Working on BELL-139 in this session' });
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages)).toMatchObject([{ kind: 'ticket', title: 'Move BELL-139 to In progress?' }]);
    await w.runtime.suggestions.undo(w.id, line.id);
    expect(w.store.view().links).toEqual([]);
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.id)!.tags ?? []).not.toContain('BELL-139');
  });

  it('under Allow always, moves it at once and says so with Undo; under Don’t ask again, only attaches', async () => {
    const w = await world({ attach: false });
    await w.runtime.suggestions.prefs.setTicketAnswer('in-progress', 'sample', 'always');
    await w.turn([], 'BELL-139');
    await settle();
    expect(w.status()).toBe('In Progress');
    expect(w.suggestions().at(-1)).toMatchObject({ kind: 'ticket', auto: true, line: 'Moved BELL-139 to In Progress' });
    const n = await world({ attach: false });
    await n.runtime.suggestions.prefs.setTicketAnswer('in-progress', 'sample', 'never');
    await n.turn([], 'BELL-139');
    await settle();
    expect(n.status()).toBe('To Do');
    expect(n.suggestions().filter((s) => s.kind === 'ticket')).toEqual([]);
  });

  it('leaves a session that has a ticket with it, and an agent cannot raise it', async () => {
    const w = await world();
    await w.turn([], 'and DOCS-77 while you are at it');
    expect(w.store.view().links.map((l) => l.ticketKey)).toEqual([KEY]);
    expect(w.suggestions().filter((s) => s.kind === TICKET_WORK_KIND)).toEqual([]);
    const tools = w.runtime.toolsFor(w.id)!.host;
    expect(await tools.suggest({ kind: TICKET_WORK_KIND, mode: 'attach', key: 'fake:DOCS-77', ref: 'DOCS-77' })).toMatchObject({ isError: true });
  });

  it('names the session a ticket is under way in, with a link, and attaches nothing', async () => {
    const w = await world({ attach: false });
    w.store.attach({ ticketKey: KEY, attachedTo: 'session', id: 'elsewhere', role: 'lead', at: NOW });
    const other = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Other work' });
    await w.agents.settled();
    await w.runtime.idle(other.id);
    w.store.attach({ ticketKey: KEY, attachedTo: 'session', id: other.id, role: 'lead', at: NOW });
    await w.turn([], 'BELL-139');
    expect(w.suggestions().find((s) => s.kind === TICKET_WORK_KIND)).toMatchObject({ opens: other.id, line: expect.stringContaining('is under way in') });
    expect(w.store.view().links.filter((l) => l.id === w.id)).toEqual([]);
  });

  it('offers a pick for several, which never blocks; the one picked is attached and given to the agent next turn', async () => {
    const w = await world({ attach: false });
    await w.turn([], 'BELL-139 or DOCS-77?');
    expect(w.store.view().links).toEqual([]);
    const card = openSuggestions(w.runtime.recordOf(w.id)!.messages)[0]!;
    expect(card.buttons.map((b) => b.label)).toEqual(['BELL-139', 'DOCS-77', 'None']);
    const picked = await w.runtime.suggestions.answer(w.id, card.id, card.buttons.find((b) => b.label === 'DOCS-77')!.id);
    expect(picked.line).toBe('Working on DOCS-77 in this session');
    await settle();
    expect(w.store.view().links).toMatchObject([{ ticketKey: 'fake:DOCS-77', id: w.id }]);
    await w.turn([]);
    expect(w.prompts.at(-1)).toContain('# DOCS-77');
  });

  it('a card still asking to tag the session with the key picked has its answer once the pick tags it', async () => {
    const w = await world({ attach: false });
    await w.turn([], 'BELL-139 or DOCS-77?');
    expect((await w.runtime.suggestions.suggest(w.id, { kind: 'tag', tag: 'DOCS-77', category: 'ticket', source: 'jira' })).text).toBe(SHOWN_TEXT);
    const pick = openSuggestions(w.runtime.recordOf(w.id)!.messages).find((s) => s.kind === TICKET_WORK_KIND)!;
    await w.runtime.suggestions.answer(w.id, pick.id, pick.buttons.find((b) => b.label === 'DOCS-77')!.id);
    await settle();
    const tagCard = w.suggestions().find((s) => s.kind === 'tag')!;
    expect(tagCard).toMatchObject({ state: 'expired', line: 'Tagged DOCS-77' });
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages).map((s) => s.kind)).toEqual(['ticket']);
  });

  it('only what the user typed: a start Kestrel composed, an Autopilot round or a review card’s fix naming it takes none up', async () => {
    // The world's own session was started by Kestrel with 'Work BELL-139' (no `byUser`).
    const w = await world({ attach: false });
    expect(w.store.view().links).toEqual([]);
    await w.runtime.reply(w.id, 'Fix the failed checks of BELL-139.', {}, { autopilot: true });
    await w.agents.settled();
    await w.runtime.idle(w.id);
    await settle();
    expect(w.store.view().links).toEqual([]);
    expect(w.suggestions().filter((s) => s.kind === TICKET_WORK_KIND)).toEqual([]);
    await w.turn([], 'Pick up BELL-139');
    await settle();
    expect(w.store.view().links).toMatchObject([{ ticketKey: KEY, id: w.id }]);
  });

  it('a new session the user starts takes up the ticket its first message names', async () => {
    const w = await world({ attach: false });
    const fresh = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Fix BELL-139', byUser: true });
    await w.agents.settled();
    await w.runtime.idle(fresh.id);
    expect(w.store.view().links).toMatchObject([{ ticketKey: KEY, id: fresh.id }]);
    expect(w.prompts.at(-1)).toContain('# BELL-139');
  });
});

describe('the moments Kestrel proposes a change itself', () => {
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const pr = (n: number) => ({ host: 'gitlab' as const, number: n, url: `https://git.example.test/team/app/-/merge_requests/${n}`, branch: 'kestrel/work', state: 'open' as const });
  const ticketCards = (w: Awaited<ReturnType<typeof world>>) => w.suggestions().filter((s) => s.kind === 'ticket');

  it('a pull request opened proposes a comment with its link and In review, once for that request', async () => {
    const w = await world();
    await w.workspace.recordRequests(w.id, [pr(1)]);
    await settle();
    const cards = ticketCards(w);
    expect(cards.map((c) => [c.payload.change, c.payload.body ?? null])).toEqual([
      ['comment', `Pull request: ${pr(1).url}`],
      ['in-review', null],
    ]);
    for (const c of cards) await w.runtime.suggestions.answer(w.id, c.id, 'deny');
    // The same request again (seen in another state) proposes nothing; Kestrel never moves it to done.
    await w.workspace.recordRequests(w.id, [{ ...pr(1), state: 'merged' }]);
    expect((await w.runtime.suggestions.suggest(w.id, { kind: 'ticket', change: 'in-review', once: `pr:${pr(1).url}` })).text).toContain('proposed once already');
    await settle();
    expect(ticketCards(w)).toHaveLength(2);
    // Another request is its own moment.
    await w.workspace.recordRequests(w.id, [pr(2)]);
    await settle();
    expect(ticketCards(w)).toHaveLength(4);
  });

  it('a session without a ticket gets nothing when its request opens', async () => {
    const w = await world({ attach: false });
    await w.workspace.recordRequests(w.id, [pr(1)]);
    await settle();
    expect(ticketCards(w)).toEqual([]);
  });

  it('the lead finishing at a pull request proposes a comment with its report, once', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      turn.emit({ type: 'message', id: `m${turn.n}`, text: 'Done: the cart waits for typing to settle. Pull request opened.', delta: '', done: true });
    };
    await w.turn([]);
    expect(ticketCards(w).filter((c) => c.payload.once === 'finished')).toEqual([]); // no pull request yet
    await w.workspace.recordRequests(w.id, [pr(3)]);
    await w.turn([]);
    await settle();
    const summary = ticketCards(w).filter((c) => c.payload.once === 'finished');
    expect(summary).toHaveLength(1);
    expect(summary[0]!.payload.body).toBe('Done: the cart waits for typing to settle. Pull request opened.');
    await w.runtime.suggestions.answer(w.id, summary[0]!.id, 'deny');
    await w.turn([]);
    await settle();
    expect(ticketCards(w).filter((c) => c.payload.once === 'finished')).toHaveLength(1);
  });
});

describe('a workflow step\'s ticket card', () => {
  /** The world with a Jira tracker standing in (the sample tracker under Jira's name), so a ticket can be created. */
  async function withJira() {
    const w = await world({ attach: false });
    const source = { ...fakeTicketSource(() => NOW), kind: 'jira', name: 'Jira' };
    const sync = syncTickets(async () => [source], w.store, () => true, () => NOW, false);
    w.runtime.useTickets(sessionTickets({ store: w.store, sync: { read: sync.read, sourceOf: sync.sourceOf, sourcesOn: sync.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set([w.id]), tag: async () => undefined, untag: async () => undefined }));
    w.store.setSettings({ on: true, off: [], show: 'page' });
    await w.workspace.runs.put(stepRun());
    return w;
  }
  /** The run the step's card names: at its create-ticket stage, on its first try. */
  function stepRun(): Run {
    const parsed = parseWorkflow({ name: 'Steps', start: 'make', stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'What was found.', to: [{ stage: 'after' }] }, after: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } }, limits: { stages: 30, minutes: 600 } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Steps' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' }, inFactory: { id: 'f1', name: 'Mine' } }, NOW);
    return workflowStep(run, { type: 'started' }, NOW).run;
  }
  const create = { kind: 'ticket', change: 'create', source: 'jira', in: 'PLAT', title: 'Follow up', body: 'What was found.', run: 'r1', stage: 'make', attempt: 'make:1:1' };

  it('asks to create a ticket, showing its title and description whole, and says the key it made', async () => {
    const w = await withJira();
    const raised = await w.runtime.suggestions.raiseForStep(w.id, w.id, create);
    if (!('card' in raised)) throw new Error('no card');
    expect(raised.card).toMatchObject({ title: 'Create a ticket in PLAT?', detail: 'Follow up\n\nWhat was found.', payload: { run: 'r1', stage: 'make' } });
    const answered = await w.runtime.suggestions.answer(w.id, raised.card.id, 'always');
    expect(answered).toMatchObject({ state: 'answered', line: 'Created PLAT-900', payload: { created: 'fake:PLAT-900' } });
    expect(w.store.ticket('fake:PLAT-900')?.title).toBe('Follow up');
    // Allow always: the next one is made without asking.
    const again = await w.runtime.suggestions.raiseForStep(w.id, w.id, { ...create, title: 'Another' });
    expect('done' in again && again.done).toMatchObject({ state: 'answered', auto: true, line: 'Created PLAT-901' });
  });

  it('keeps Don\'t ask again per tracker, and an agent can never ask to create one', async () => {
    const w = await withJira();
    const raised = await w.runtime.suggestions.raiseForStep(w.id, w.id, create);
    if (!('card' in raised)) throw new Error('no card');
    expect(await w.runtime.suggestions.answer(w.id, raised.card.id, 'never')).toMatchObject({ state: 'dismissed' });
    expect(await w.runtime.suggestions.raiseForStep(w.id, w.id, create)).toEqual({ skipped: expect.stringContaining('not to be asked') });
    const [result] = await w.turn([{ change: 'create', source: 'jira', in: 'PLAT', title: 'x' }]);
    expect(result).toMatchObject({ isError: true });
  });

  it('changes nothing on the tracker once its run has left the try that raised it (skipped past it)', async () => {
    const w = await withJira();
    const raised = await w.runtime.suggestions.raiseForStep(w.id, w.id, create);
    if (!('card' in raised)) throw new Error('no card');
    // The user skips the step: the run is at the next stage, and the card was left behind.
    const run = (await w.workspace.runs.get('r1'))!;
    await w.workspace.runs.put(workflowStep(run, { type: 'skip' }, NOW).run);
    expect((await w.workspace.runs.get('r1'))!.at).toBe('after');
    await expect(w.runtime.suggestions.answer(w.id, raised.card.id, 'allow')).rejects.toThrow(STEP_CARD_GONE);
    expect(w.store.ticket('fake:PLAT-900')).toBeUndefined();
    // The card is taken down with the reason, so it cannot be pressed again.
    expect(w.suggestions().find((c) => c.id === raised.card.id)).toMatchObject({ state: "expired" });
  });

  it('is not answered while its run is paused, stays open, and is answered once the run is resumed', async () => {
    const w = await withJira();
    const raised = await w.runtime.suggestions.raiseForStep(w.id, w.id, create);
    if (!('card' in raised)) throw new Error('no card');
    const run = (await w.workspace.runs.get('r1'))!;
    const paused = workflowStep(run, { type: 'pause' }, NOW).run;
    await w.workspace.runs.put(paused);
    await expect(w.runtime.suggestions.answer(w.id, raised.card.id, 'allow')).rejects.toThrow(STEP_CARD_PAUSED);
    expect(w.store.ticket('fake:PLAT-900')).toBeUndefined();
    expect(w.suggestions().find((c) => c.id === raised.card.id)).toMatchObject({ state: "open" });
    await w.workspace.runs.put(workflowStep(paused, { type: 'resume' }, NOW).run);
    expect(await w.runtime.suggestions.answer(w.id, raised.card.id, 'allow')).toMatchObject({ state: 'answered', line: 'Created PLAT-900' });
  });
});

describe('every ticket step\'s card follows ticketCardStand', () => {
  /** A world whose tracker counts every change made on it, and a run at the step under test. */
  async function at(stage: 'make' | 'move' | 'note') {
    const w = await world({ attach: false });
    const fake = fakeTicketSource(() => NOW);
    const jira = { ...fakeTicketSource(() => NOW), kind: 'jira', name: 'Jira' };
    const changes = { create: vi.spyOn(jira, 'create'), move: vi.spyOn(fake, 'move'), comment: vi.spyOn(fake, 'comment') };
    const sync = syncTickets(async () => [fake, jira], w.store, () => true, () => NOW, false);
    await sync.check();
    w.runtime.useTickets(sessionTickets({ store: w.store, sync: { read: sync.read, sourceOf: sync.sourceOf, sourcesOn: sync.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set([w.id]), tag: async () => undefined, untag: async () => undefined }));
    const all: Record<string, Record<string, unknown>> = {
      make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'What was found.', retries: 2, to: [{ stage: 'after' }] },
      move: { does: { action: 'propose-ticket-move', to: 'in-review', ticket: KEY }, retries: 2, to: [{ stage: 'after' }] },
      note: { does: { action: 'ticket-comment', ticket: KEY }, prompt: 'Noted.', retries: 2, to: [{ stage: 'after' }] },
    };
    const after = { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] };
    const parsed = parseWorkflow({ name: 'Steps', start: stage, stages: { [stage]: all[stage]!, after }, limits: { stages: 30, minutes: 600 } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Steps' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' }, inFactory: { id: 'f1', name: 'Mine' } }, NOW), { type: 'started' }, NOW).run;
    await w.workspace.runs.put(run);
    const args = stage === 'make'
      ? { kind: 'ticket', change: 'create', source: 'jira', in: 'PLAT', title: 'Follow up', body: 'What was found.' }
      : stage === 'move' ? { kind: 'ticket', change: 'in-review', key: KEY } : { kind: 'ticket', change: 'comment', key: KEY, body: 'Noted.' };
    const raise = async (attempt: string) => {
      const raised = await w.runtime.suggestions.raiseForStep(w.id, w.id, { ...args, run: 'r1', stage, attempt });
      if (!('card' in raised)) throw new Error(`no card: ${JSON.stringify(raised)}`);
      return raised.card;
    };
    const made = () => changes.create.mock.calls.length + changes.move.mock.calls.length + changes.comment.mock.calls.length;
    return { w, run, raise, made, stage };
  }

  it.each(['make', 'move', 'note'] as const)('%s: a card of an earlier try changes nothing once the run was tried again or skipped past it, and the live one does', async (stage) => {
    const t = await at(stage);
    const first = await t.raise(`${stage}:1:1`);
    // Tried again: the run is at a new try of the stage, so the first card is left behind.
    const again = workflowStep(t.run, { type: 'retry' }, NOW).run;
    await t.w.workspace.runs.put(again);
    await expect(t.w.runtime.suggestions.answer(t.w.id, first.id, 'always')).rejects.toThrow(STEP_CARD_GONE);
    // Taken down with the reason, so a second press changes nothing either.
    await expect(t.w.runtime.suggestions.answer(t.w.id, first.id, 'allow')).rejects.toThrow();
    expect(t.made()).toBe(0);
    expect(t.w.suggestions().find((c) => c.id === first.id)).toMatchObject({ state: 'expired' });
    // The new try's own card is the run's: its Allow changes the tracker once.
    const second = await t.raise(`${stage}:1:1+1`);
    // Skipped past it before the answer: changes nothing either.
    await t.w.workspace.runs.put(workflowStep(again, { type: 'skip' }, NOW).run);
    await expect(t.w.runtime.suggestions.answer(t.w.id, second.id, 'allow')).rejects.toThrow(STEP_CARD_GONE);
    expect(t.made()).toBe(0);
    // Back at that try (a control): the same Allow is carried out.
    await t.w.workspace.runs.put(again);
    const third = await t.raise(`${stage}:1:1+1`);
    expect(await t.w.runtime.suggestions.answer(t.w.id, third.id, 'allow')).toMatchObject({ state: 'answered' });
    expect(t.made()).toBe(1);
  });
});

describe('Try again while an Allow on a step\'s card is changing the tracker', () => {
  it('waits for that Allow and takes what it did: one ticket, no second card, and a later step names it from the run', async () => {
    const w = await world({ attach: false });
    const jira = { ...fakeTicketSource(() => NOW), kind: 'jira', name: 'Jira' };
    const realCreate = jira.create.bind(jira);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const create = vi.spyOn(jira, 'create').mockImplementationOnce(async (t) => {
      await gate;
      const made = await realCreate(t);
      return { ...made, key: `jira:${made.ref}`, source: 'jira', tracker: 'Jira' };
    });
    const sync = syncTickets(async () => [jira], w.store, () => true, () => NOW, false);
    await sync.check();
    const tickets = sessionTickets({ store: w.store, sync: { read: sync.read, sourceOf: sync.sourceOf, sourcesOn: sync.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set([w.id]), tag: async () => undefined, untag: async () => undefined });
    w.runtime.useTickets(tickets);
    const parsed = parseWorkflow({ name: 'Steps', start: 'make', stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'x', retries: 2, to: [{ stage: 'after' }] }, after: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } }, limits: { stages: 30, minutes: 600 } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Steps' }, def: parsed.workflow, machine: 'm1', lead: w.id, project: 'p1', input: { kind: 'session', text: 'Go.', session: w.id }, inFactory: { id: 'f1', name: 'Mine' } }, NOW), { type: 'started' }, NOW).run;
    await w.workspace.runs.put(run);
    const proposal = { change: 'create' as const, source: 'jira' as const, in: 'PLAT', title: 'Follow up', body: 'x' };
    const deps = stepDeps({
      ws: { state: async () => ({ links: [], workstreams: [], sessions: [{ id: w.id }] }) } as never,
      channels: async () => [], secret: async () => undefined, openRequest: async () => null,
      raiseForStep: (home, about, args) => w.runtime.suggestions.raiseForStep(home, about, args),
      cardsIn: (home) => w.runtime.suggestions.cardsIn(home),
      presses: (w.runtime as unknown as { stepPresses: StepPresses }).stepPresses,
    });
    const first = await deps.tickets!.propose(run, 'make', 'make:1:1', proposal);
    if (!('card' in first)) throw new Error('no card');
    // The user allows; the tracker is slow. Meanwhile they press Try again.
    const answering = w.runtime.suggestions.answer(w.id, first.card.split('|')[1]!, 'allow');
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const again = workflowStep(run, { type: 'retry' }, NOW).run;
    await w.workspace.runs.put(again);
    // The new try steps aside while that Allow runs (no card raised, nothing waited on), and is woken when it ends.
    expect(await deps.tickets!.propose(again, 'make', 'make:1:1+1', proposal)).toEqual({ pending: true });
    expect(w.suggestions()).toHaveLength(1);
    release();
    await answering;
    const done = await deps.tickets!.propose(again, 'make', 'make:1:1+1', proposal);
    expect(done).toMatchObject({ done: expect.stringContaining('Created PLAT-'), key: 'jira:PLAT-900' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(w.suggestions().filter((c) => c.state === 'open')).toEqual([]);
    // Not yet listed by the tracker: named by its key all the same.
    const key = (done as { key: string }).key;
    expect((await tickets.named(key)).key).toBe(key);
  });

  it('keeps what Allow always changed when its standing answer could not be saved: a Try again changes nothing again', async () => {
    const w = await world({ attach: false });
    const jira = { ...fakeTicketSource(() => NOW), kind: 'jira', name: 'Jira' };
    const create = vi.spyOn(jira, 'create');
    const sync = syncTickets(async () => [jira], w.store, () => true, () => NOW, false);
    await sync.check();
    w.runtime.useTickets(sessionTickets({ store: w.store, sync: { read: sync.read, sourceOf: sync.sourceOf, sourcesOn: sync.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set([w.id]), tag: async () => undefined, untag: async () => undefined }));
    vi.spyOn(w.runtime.suggestions.prefs, 'setTicketAnswer').mockRejectedValueOnce(new Error('the disk is full'));
    const parsed = parseWorkflow({ name: 'Steps', start: 'make', stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'x', retries: 2, to: [{ stage: 'end' }] } }, limits: { stages: 30, minutes: 600 } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Steps' }, def: parsed.workflow, machine: 'm1', lead: w.id, project: 'p1', input: { kind: 'session', text: 'Go.', session: w.id }, inFactory: { id: 'f1', name: 'Mine' } }, NOW), { type: 'started' }, NOW).run;
    await w.workspace.runs.put(run);
    const proposal = { change: 'create' as const, source: 'jira' as const, in: 'PLAT', title: 'Follow up', body: 'x' };
    const deps = stepDeps({
      ws: { state: async () => ({ links: [], workstreams: [], sessions: [{ id: w.id }] }) } as never,
      channels: async () => [], secret: async () => undefined, openRequest: async () => null,
      raiseForStep: (home, about, args) => w.runtime.suggestions.raiseForStep(home, about, args),
      cardsIn: (home) => w.runtime.suggestions.cardsIn(home),
      presses: (w.runtime as unknown as { stepPresses: StepPresses }).stepPresses,
    });
    const first = await deps.tickets!.propose(run, 'make', 'make:1:1', proposal);
    if (!('card' in first)) throw new Error('no card');
    const answered = await w.runtime.suggestions.answer(w.id, first.card.split('|')[1]!, 'always');
    expect(answered).toMatchObject({ state: 'answered', line: expect.stringMatching(/^Created PLAT-900\. Allow always was not kept \(the disk is full\)/), payload: { created: 'fake:PLAT-900' } });
    const again = workflowStep(run, { type: 'retry' }, NOW).run;
    await w.workspace.runs.put(again);
    expect(await deps.tickets!.propose(again, 'make', 'make:1:1+1', proposal)).toMatchObject({ key: 'fake:PLAT-900' });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
