import { deskSessionOp } from './desk-session.ts';
// Kestrel Connect's dispatcher, end to end with no service: a fake phone sends frames, the real
// runtime carries them out, and what comes back is checked. The same tables run for Claude, Codex
// and OpenCode sessions alike, since Connect sits above the runtime and knows none of them.
// A phone is close to a screen share (Matt, 2026-11-22): what is in the chat window it can use.
import { mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, InputAnswer, ModelOption, InputRequest, KestrelToolHost } from '@kestrel/agent-contract';
import { AGENT_LABEL, SELECTABLE_AGENTS, type Agent, type ChatMessage, type Pin, type Project, type Session } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import { createProject } from '../project-store.ts';
import { ReviewReplies } from '../review-requests/reply.ts';
import { SessionRuntime } from '../runtime.ts';
import { ALWAYS_COMMAND, ALWAYS_FOLDER } from '@kestrel/agent-contract';
import { MOVE_DECLINED } from '../shared/session-move.ts';
import { ASIDE_REFUSAL, BYPASS_FROM_ELSEWHERE, COMPLETE_KEPT_OFF, CONNECT_OP_NAMES, CONNECT_PROTOCOL_VERSION, deskOnly, NEVER_REMOTE, phoneRefusal, type ConnectResponse, type Envelope } from '@kestrel/agent-contract/connect';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { sessionRoutes } from '../session-routes.ts';
import { noSuchItem } from '@kestrel/agent-contract/core';
import { detailsSources } from '../details-api.ts';
import { ready } from '@kestrel/agent-contract/core';
import { openSuggestions } from '@kestrel/agent-contract/core';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { REDRAW_TEXT } from '@kestrel/factories';
import { COMPACTION, FakeAgents, type Quiescent, until, whenQuiet } from '../test-agent.ts';
import type { ContextUsage } from '@kestrel/agent-contract';
import { makeRepo } from '../test-repo.ts';
import { Workspace } from '../workspace.ts';
import { archivedField } from '@kestrel/agent-contract/sidebar';
import { setBack } from '@kestrel/agent-contract/sidebar';
import { ConnectDispatcher, type ConnectDeps, type ConnectPush } from './dispatcher.ts';
import { ReviewRequestStore } from '../review-requests/store.ts';
import type { StartReviewOptions } from '../review-requests/start.ts';
import { TicketStore } from '../tickets/store.ts';
import { syncTickets } from '../tickets/sync.ts';
import type { TicketSource } from '../tickets/source.ts';
import { remoteStartsOff } from '../remote-starts/prefs.ts';
import { MODEL_WITHOUT_AGENT, noSuchPreset, notAModel } from '@kestrel/agent-contract/delegation';
import { connectLists, PULL_REQUESTS_LOOK_MS } from './lists.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import { workflowSteps } from '@kestrel/agent-contract/reviews';
import { DEFAULT_ATTENTION_PREFS } from '@kestrel/agent-contract/sessions';
import { REQUEST_KIND } from '../suggestions/request-kind.ts';
import { ARCHIVE_KIND } from '@kestrel/agent-contract/sidebar';
import { reviewRequestKey } from '@kestrel/agent-contract/reviews';
import { FINDING_ACTIONS } from '../finding-actions.ts';
import { REVIEW_END_ACTIONS } from '../review-end.ts';
import { shownReviewEnd, type RoundFindings } from '@kestrel/agent-contract/reviews';
import { NO_REVIEW_REQUESTS, type ReviewRequest, type ReviewRequestsView } from '@kestrel/agent-contract/reviews';
import { REVIEWS_OFF_REASON } from '@kestrel/agent-contract/reviews';
import { NO_TICKETS, TICKETS_OFF_REASON, type Ticket, type TicketsView } from '@kestrel/agent-contract/tickets';
import { turnFactoriesOn } from '../test-factories.ts';
import { CARD_KEPT_OFF } from '@kestrel/agent-contract/factories';
import { scopeAction } from '../scope-of-work/routes.ts';
import { addedChange, OUT_OF_SCOPE_CHANGED, OUT_OF_SCOPE_STALE } from '@kestrel/agent-contract/delegation';
import { outOfScopeRev } from '../scope-of-work/phone-rev.ts';
import { recordScopeChanges } from '../scope-of-work/recorded.ts';
import { followupId } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import { NotAnswered } from '@kestrel/held';
import { FOLLOWUP_EDIT_HOLDS_KEY, FOLLOWUP_KEPT_OFF, FOLLOWUP_STAYS, type PhoneFollowup } from '../followups/over-connect.ts';
import { FollowupRuns } from '../followups/runs.ts';
import { FollowupsService } from '../followups/service.ts';

/** Every server and agent of the test: what `quiet` waits out. */
let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

type LivePush = Extract<ConnectPush, { type: 'live' }>;

/** A store as the dispatcher sees one: its view, and a change heard by whoever listens. */
class FakeStore<T> {
  private readonly listeners = new Set<(view: T) => void>();
  constructor(private current: T) {}
  view(): T {
    return this.current;
  }
  set(view: T): void {
    this.current = view;
    for (const l of this.listeners) l(view);
  }
  onChange(listener: (view: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

const MAC = 'mac-1';
const PHONE = 'phone-1';
/** A 1×1 PNG: what a phone's photo looks like to the attachment store. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let open: ConnectDispatcher[] = [];
afterEach(() => {
  for (const d of open) d.close();
  open = [];
});

/** A desktop with one fake agent per provider, one registered project, and a phone talking to it. */
async function desk(extra: (workspace: Workspace, runtime: SessionRuntime) => Partial<ConnectDeps> = () => ({}), withGuide = false) {
  const db = memoryPersistence();
  const workspace = new Workspace(db, Date.now, withGuide);
  if (withGuide) await workspace.onboarding.read();
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-connect-')));
  const fakes = Object.fromEntries(SELECTABLE_AGENTS.map((a) => [a, new FakeAgents()])) as Record<Agent, FakeAgents>;
  /** What each agent was answered, as the runtime passed it on. */
  const answered: InputAnswer[] = [];
  const adapters = Object.fromEntries(
    SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => {
      const base = fakes[a].adapter();
      return [a, { ...base, agent: a, start: (o, p, e, att) => ({ ...base.start(o, p, e, att), answer: (_id, answer) => void answered.push(answer) }) }];
    }),
  );
  const runtime = new SessionRuntime(workspace, adapters, data);
  quiets.push(workspace, ...Object.values(fakes));
  const project: Project = await createProject(workspace, { name: 'Shop' });
  const sent: Envelope<ConnectPush | ConnectResponse>[] = [];
  const reviewStore = new FakeStore<ReviewRequestsView>(NO_REVIEW_REQUESTS);
  const ticketStore = new FakeStore<TicketsView>(NO_TICKETS);
  const lists = connectLists(runtime.reviewPrefs, reviewStore, ticketStore);
  const extras = extra(workspace, runtime);
  // As start-server.ts does: the session page's routes are the runtime's, which the funnel's session operations call.
  runtime.sessionRoute = extras.sessionRoute ?? null;
  // As start.ts does: the funnel's handlers judge what is kept off Kestrel Connect by the same rule as the dispatcher.
  if (extras.projectKeptOff) runtime.connectKeptOff = (id) => extras.projectKeptOff!(id);
  const dispatcher = new ConnectDispatcher({ workspace, runtime, deviceId: MAC, here: 'your Mac', send: (f) => sent.push(f), lists, keptOff: () => [], ...extras });
  open.push(dispatcher);
  let n = 0;
  /** The phone asks; the answer's body comes back. */
  const ask = async (op: string, args: Record<string, unknown> = {}): Promise<ConnectResponse> => {
    const answer = await dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'request', id: `q${++n}`, body: { op, args } });
    expect(answer).toMatchObject({ v: CONNECT_PROTOCOL_VERSION, from: MAC, to: PHONE, kind: 'response', replyTo: `q${n}` });
    return answer!.body;
  };
  const ok = async (op: string, args: Record<string, unknown> = {}): Promise<any> => {
    const body = await ask(op, args);
    if (!body.ok) throw new Error(`${op} refused: ${body.reason}`);
    return body.result;
  };
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      for (const f of Object.values(fakes)) await f.settled();
      for (const s of (await workspace.state()).sessions) await runtime.idle(s.id);
    }
  };
  /** Live output pushed to a phone. */
  const pushes = () => sent.filter((f): f is Envelope<LivePush> => f.kind === 'push' && (f.body as ConnectPush).type === 'live');
  /** The Code reviews and Tickets lists pushed to a device. */
  const listPushes = () => sent.filter((f): f is Envelope<ConnectPush> => f.kind === 'push' && (f.body as ConnectPush).type !== 'live');
  /** A session started at the desk: a phone does not start one. */
  const start = (agent: Agent, prompt = 'go', projectId: string | null = project.id) => runtime.start({ agent, projectId, prompt });
  /** The card waiting in a session, once it is there. */
  const waiting = async (sessionId: string) => {
    await until(() => runtime.overlay(sessionId)?.messages.some((m) => m.input && !m.input.resolved) ?? false, 'a card');
    return runtime.overlay(sessionId)!.messages.find((m) => m.input && !m.input.resolved)!.input!;
  };
  return { db, workspace, runtime, fakes, answered, project, dispatcher, sent, ask, ok, settle, pushes, listPushes, start, waiting, reviewStore, ticketStore };
}
type Desk = Awaited<ReturnType<typeof desk>>;

it('a phone can confirm usage on the holder without changing model or permission', async () => {
  const d = await desk(undefined, true);
  await d.workspace.onboarding.save('complete');
  const guide = (await d.workspace.state()).sessions.find(s => s.purpose === 'onboarding')!;
  const reply = { sessionId: guide.id, text: 'Tell me more', agent: 'codex' };
  expect(await d.ask('session.reply', { ...reply, confirmUsage: false })).toMatchObject({ ok: false, reason: expect.stringMatching(/Confirm provider usage/) });
  expect(d.fakes.codex.starts).toHaveLength(0);
  expect(await d.ok('session.reply', { ...reply, confirmUsage: true })).toEqual({ outcome: 'sent' });
  await d.settle();
  expect(d.fakes.codex.starts).toHaveLength(1);
  expect(d.fakes.codex.starts[0]!.prompt).toContain('Example assistant');
});

describe.each(SELECTABLE_AGENTS)('every operation, for a %s session', (agent) => {
  it('reads, pages, watches, replies with a photo, answers, stops and marks seen', async () => {
    const d = await desk();
    const fake = d.fakes[agent];
    // First turn: says something. Second: asks for approval and waits.
    fake.script = (turn) => {
      if (turn.n === 1) return turn.emit({ type: 'message', id: `a${turn.n}`, text: 'on it', delta: 'on it', done: true });
      d.fakes[agent].hold = true;
      turn.emit({ type: 'needs-input', request: { id: 'ask-1', kind: 'approval', title: 'Run a command', detail: 'make', tool: 'Bash', options: [{ id: 'allow', label: 'Allow', role: 'allow' }, { id: 'deny', label: 'Deny', role: 'deny' }] } });
    };

    const session = await d.start(agent, 'fix the build');
    await d.settle();

    const state = await d.ok('state.read');
    expect(state).toEqual({ ...(await d.workspace.state()), seen: await d.workspace.seen.view(), orders: await d.workspace.arrangement.orders(), colours: await d.runtime.colours.current(), accountArchive: { archived: [], restored: [], refused: [] } });
    // With Factories switched on (Settings → Experimental), the phone's state carries the workflows too.
    await turnFactoriesOn(d.runtime);
    expect(((await d.ok('state.read')) as { workflows?: unknown }).workflows).toEqual({ factories: [{ id: 'nest', name: 'The Nest', missed: 0 }], workflows: [], runs: [], arrivals: [], questions: [] });

    const first = await d.ok('session.read', { sessionId: session.id, last: 1 });
    expect(first.total).toBe(2);
    expect(first.messages.map((m: ChatMessage) => m.text)).toEqual(['on it']);
    const earlier = await d.ok('session.read', { sessionId: session.id, before: first.before, limit: 5 });
    expect(earlier.messages.map((m: ChatMessage) => m.text)).toEqual(['fix the build']);
    expect(earlier.before).toBeNull();

    expect(await d.ok('session.watch', { sessionId: session.id })).toEqual({ watching: true });
    const photo = await d.ok('session.attach', { draftId: 'draft-1', name: 'screen.png', mediaType: 'image/png', data: PNG });
    expect(await d.ok('session.reply', { sessionId: session.id, text: 'and this', draftId: 'draft-1', attachments: [photo.id] })).toEqual({ outcome: 'sent' });
    await d.settle();
    expect(fake.turns.at(-1)!.attachments).toHaveLength(1);

    // The card reaches the phone live, as the window shows it; the terminal-side panes do not.
    d.dispatcher.flush();
    expect(d.pushes().flatMap((p) => p.body.patch.messages ?? []).some((m) => m.input?.id === 'ask-1')).toBe(true);
    expect(d.pushes().every((p) => p.to === PHONE && p.body.patch.agentOutput === undefined && p.body.patch.commands === undefined)).toBe(true);
    const read = await d.ok('session.read', { sessionId: session.id });

    const sentPhoto = read.messages.find((m: ChatMessage) => m.attachments?.length).attachments[0];
    expect(await d.ok('attachment.read', { sessionId: session.id, attachmentId: sentPhoto.id })).toMatchObject({ type: 'image/png', data: PNG });

    expect(await d.ask('session.answer', { sessionId: session.id, requestId: 'ask-1', optionId: 'yes-please' })).toEqual({ ok: false, reason: "That is not one of the card's choices." });
    expect(await d.ok('session.answer', { sessionId: session.id, requestId: 'ask-1', optionId: 'allow' })).toEqual({ answered: true });
    expect(await d.ask('session.answer', { sessionId: session.id, requestId: 'ask-1', optionId: 'allow' })).toEqual({ ok: false, reason: 'That card is no longer waiting for an answer.' });

    expect(await d.ok('session.stop', { sessionId: session.id })).toEqual({ stopped: true });
    await d.settle();

    // Seen from the phone is seen everywhere: the one record the server keeps, not the window's ui-state.
    const pushed: unknown[] = [];
    d.workspace.seen.onChange((seen) => pushed.push(seen));
    await d.workspace.seen.markUnread([session.id]);
    expect(await d.ok('session.seen', { sessionId: session.id })).toEqual({ seen: true });
    expect((await d.workspace.seen.view())[session.id]).toBeGreaterThan(0);
    expect(pushed).toHaveLength(2);
    expect(JSON.parse((await d.workspace.getUiState()) ?? '{}').seen).toBeUndefined();

    expect(await d.ok('session.unwatch', { sessionId: session.id })).toEqual({ watching: false });
    expect(await d.ask('media.read', { sessionId: session.id, name: 'nothing.png' })).toEqual({ ok: false, reason: 'That picture is no longer there.' });
  });

  it('refuses what a phone never does', async () => {
    const d = await desk();
    const session = await d.start(agent, 'hello');
    await d.settle();
    for (const [op, reason] of Object.entries(NEVER_REMOTE)) expect(await d.ask(op, { sessionId: session.id })).toEqual({ ok: false, reason });
    // No mode or model rides on a phone's message, Bypass least of all.
    expect(await d.ask('session.reply', { sessionId: session.id, text: 'go', permission: 'bypass' })).toEqual({ ok: false, reason: BYPASS_FROM_ELSEWHERE });
    expect(await d.ask('session.reply', { sessionId: session.id, text: 'go', permission: 'auto' })).toEqual({ ok: false, reason: NEVER_REMOTE['session.permission'] });
    expect(await d.ask('session.reply', { sessionId: session.id, text: 'go', model: 'opus' })).toEqual({ ok: false, reason: NEVER_REMOTE['session.model'] });
    // What a desktop of the account may now ask of a session here is refused to a phone, as before (Matt, 2026-11-27).
    for (const op of CONNECT_OP_NAMES.filter(deskOnly)) expect(await d.ask(op, { sessionId: session.id })).toEqual({ ok: false, reason: phoneRefusal(op) });
    expect(await d.ask('session.read', { sessionId: 'nope' })).toEqual({ ok: false, reason: noSuchItem('session') });
    expect(await d.ask('session.read', { sessionId: session.id, before: 'gone', limit: 5 })).toMatchObject({ ok: false, reason: expect.stringMatching(/no longer in the conversation/) });
    expect(await d.ask('session.attach', { draftId: 'd1', name: 'a.sh', mediaType: 'text/x-sh', data: 'ZWNobw==' })).toMatchObject({ ok: false, reason: expect.stringMatching(/Only photos/) });
    expect(await d.ask('session.attach', { draftId: '..', name: 'a.png', mediaType: 'image/png', data: PNG })).toMatchObject({ ok: false });
    expect((await d.workspace.state()).sessions).toHaveLength(1);
  });
});

// ---- every card, every choice ----------------------------------------------------------------

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-connect-allow-')));
const OPTIONS = {
  sandbox: [
    { id: 'allow', label: 'Allow', role: 'allow' },
    { id: ALWAYS_COMMAND, label: 'Always allow this command: make', role: 'allow' },
    { id: ALWAYS_FOLDER, label: 'Always allow this folder', role: 'allow' },
    { id: 'allow-outside', label: 'Allow all outside the sandbox', role: 'allow' },
    { id: 'deny', label: 'Deny', role: 'deny' },
  ],
  plan: [
    { id: 'approve-edits', label: 'Approve, accept edits', role: 'allow' },
    { id: 'approve-ask', label: 'Approve, ask before edits', role: 'allow' },
    { id: 'deny', label: 'Keep planning', role: 'deny' },
  ],
} as const;
/** The cards an agent raises, as each adapter builds them, with every choice on each. */
const AGENT_CARDS: { name: string; request: InputRequest; choices: InputAnswer[] }[] = [
  {
    name: 'a command outside the sandbox',
    request: { id: 'c1', kind: 'approval', tool: 'Bash', title: 'Run make (outside the sandbox)', detail: 'make', options: [...OPTIONS.sandbox], sandboxOffer: { command: ['make'], folder: { path: folder, access: 'read' } } },
    choices: OPTIONS.sandbox.map((o) => ({ optionId: o.id })),
  },
  {
    name: 'a plan',
    request: { id: 'c1', kind: 'approval', tool: 'ExitPlanMode', title: 'Plan', detail: '1. Do it', markdown: true, options: [...OPTIONS.plan] },
    choices: OPTIONS.plan.map((o) => ({ optionId: o.id })),
  },
  {
    name: 'a question',
    request: { id: 'c1', kind: 'question', tool: '', title: 'A question', detail: 'Which?', options: [], questions: [{ question: 'Which?', options: [{ label: 'This' }, { label: 'That' }] }] },
    choices: [{ answers: { 'Which?': 'That' } }, { text: 'Neither: something else' }],
  },
];

it('cancels an approval without forwarding the affirmative choice or confirmation', async () => {
  const d = await desk();
  const fake = d.fakes.claude;
  fake.hold = true;
  fake.script = turn => turn.emit({ type: 'needs-input', request: AGENT_CARDS[0]!.request });
  const session = await d.start('claude');
  const card = await d.waiting(session.id);
  expect(await d.ok('session.answer', {
    sessionId: session.id, requestId: card.id, optionId: ALWAYS_COMMAND, confirmed: true, cancelled: true,
  })).toEqual({ answered: true });
  expect(d.answered).toEqual([{ optionId: 'deny', text: 'Cancelled', cancelled: true }]);
  fake.turns.at(-1)!.done();
  await d.settle();
});

it('routes a desktop’s workflow cancellation to its owner and rejects a stale workflow ID', async () => {
  const d = await desk();
  const session = await d.start('claude');
  await d.settle();
  d.runtime.watchRequestAttention(new PullRequestStore(() => 0));
  try {
    await d.workspace.setPRWorkflow(session.id, {
      id: 'current', index: 0, status: 'working', line: 'Choose a plan', awaitingStart: true,
      choices: { order: 'skip', ci: false, merge: false, complete: false, pipeline: false },
    });
    const { route } = sessionRoutes({ workspace: d.workspace, runtime: d.runtime, details: { sources: detailsSources(true), sample: true } });
    const cancel = (workflowId: string) => deskSessionOp({ op: 'pr.cancelWorkflow', args: { sessionId: session.id, workflowId } }, route, d.runtime, 'owner');
    await expect(cancel('older')).rejects.toThrow('changed');
    expect(await cancel('current')).toEqual({});
    expect((await d.workspace.prWorkflowRecords())[session.id]).toMatchObject({ cancelled: true, terminal: true });
  } finally {
    await d.runtime.shutdown();
  }
});

describe('a pull request workflow and Mark complete from a phone (2026-12-10)', () => {
  /** A desk whose dispatcher has the session page's routes, as start-server.ts gives it. */
  const withPage = () => desk((workspace, runtime) => ({ sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route }));
  const SKIP_ONLY = { order: 'skip', ci: false, merge: false, pipeline: false, complete: false } as const;

  it('starts, skips, restores and cancels a session\'s workflow as the composer card does, refusing one not that session\'s in the desk\'s words', async () => {
    const d = await withPage();
    const session = await d.start('claude');
    const other = await d.start('claude');
    await d.settle();
    d.runtime.watchRequestAttention(new PullRequestStore(() => 0));
    try {
      const offer = { id: 'offer', index: 0, status: 'working', line: 'Choose how to run this workflow.', awaitingStart: true, choices: SKIP_ONLY } as const;
      await d.workspace.setPRWorkflow(session.id, offer);
      // Skip, and the offer back: the route's own answer, its workflowId.
      expect(await d.ok('pr.skipWorkflow', { sessionId: session.id, skip: true, workflowId: 'offer' })).toEqual({ workflowId: 'offer' });
      expect((await d.workspace.prWorkflowRecords())[session.id]).toMatchObject({ id: 'offer', skipped: true, awaitingStart: false });
      // What a phone offers Start from rides on the session's row in its state, as the window's card reads it.
      await d.workspace.setPRWorkflow(other.id, { id: 'row', index: 0, status: 'working', line: 'Choose how to run this workflow.', awaitingStart: true, existing: 'open', canReview: false, number: 7, choices: SKIP_ONLY });
      expect((await d.ok('state.read')).sessions.find((s: Session) => s.id === other.id).prWorkflows.at(-1)).toMatchObject({ id: 'row', awaitingStart: true, existing: 'open', canReview: false, number: 7, choices: SKIP_ONLY });
      expect(await d.ok('pr.skipWorkflow', { sessionId: other.id, skip: true, number: 7, workflowId: 'row' })).toEqual({ workflowId: 'row' });
      expect(await d.ok('pr.skipWorkflow', { sessionId: session.id, skip: false, workflowId: 'offer' })).toEqual({});
      expect((await d.workspace.prWorkflowRecords())[session.id]).toMatchObject({ id: 'offer', awaitingStart: true });
      expect((await d.workspace.prWorkflowRecords())[session.id]?.skipped).toBeUndefined();

      // A workflow that is not that session's is refused as the window's Start is.
      expect(await d.ask('pr.startWorkflow', { sessionId: other.id, workflow: SKIP_ONLY, workflowId: 'offer' })).toEqual({ ok: false, reason: 'This pull request workflow is no longer available.' });
      expect(await d.ask('pr.skipWorkflow', { sessionId: other.id, skip: true, workflowId: 'offer' })).toEqual({ ok: false, reason: 'This pull request workflow is no longer available.' });
      // Choices the route's reader would not take never reach it.
      expect(await d.ask('pr.startWorkflow', { sessionId: session.id, workflow: { ...SKIP_ONLY, merge: true }, workflowId: 'offer' })).toMatchObject({ ok: false, reason: expect.stringContaining('workflow must be') });

      expect(await d.ok('pr.startWorkflow', { sessionId: session.id, workflow: { ...SKIP_ONLY, complete: true }, workflowId: 'offer' })).toEqual({});
      expect((await d.workspace.prWorkflowRecords())[session.id]).toMatchObject({ id: 'offer', awaitingStart: false, choices: { order: 'skip', complete: true } });
      expect((await d.runtime.completionPrefs.prefs()).lastPRWorkflow).toMatchObject({ order: 'skip', complete: true });
      // Started once: a second Start finds no offer.
      expect(await d.ask('pr.startWorkflow', { sessionId: session.id, workflow: SKIP_ONLY, workflowId: 'offer' })).toEqual({ ok: false, reason: 'This pull request workflow is no longer available.' });

      await d.workspace.setPRWorkflow(other.id, { id: 'other-flow', index: 0, status: 'working', line: 'Choose how to run this workflow.', awaitingStart: true, choices: SKIP_ONLY });
      expect(await d.ask('pr.cancelWorkflow', { sessionId: other.id, workflowId: 'older' })).toEqual({ ok: false, reason: 'This workflow has changed.' });
      expect(await d.ok('pr.cancelWorkflow', { sessionId: other.id, workflowId: 'other-flow' })).toEqual({});
      expect((await d.workspace.prWorkflowRecords())[other.id]).toMatchObject({ cancelled: true });

      expect(await d.ask('pr.startWorkflow', { sessionId: 'nope', workflow: SKIP_ONLY })).toEqual({ ok: false, reason: noSuchItem('session') });
      // Merging stays at a computer.
      expect(await d.ask('pr.merge', { sessionId: session.id, number: 12, sha: 'a'.repeat(40), base: 'main', method: 'squash' })).toEqual({ ok: false, reason: phoneRefusal('pr.merge') });
      expect(await d.ask('pr.mergePreview', { sessionId: session.id, number: 12 })).toEqual({ ok: false, reason: phoneRefusal('pr.mergePreview') });
    } finally {
      await d.runtime.shutdown();
    }
  });

  it('resumes a stopped step, and refuses a step that has moved on', async () => {
    const d = await withPage();
    const session = await d.start('claude');
    await d.settle();
    d.runtime.watchRequestAttention(new PullRequestStore(() => 0));
    try {
      const choices = { order: 'skip', ci: true, merge: false, pipeline: false, complete: false } as const;
      const index = workflowSteps(choices, 'open').indexOf('ci');
      await d.workspace.setPRWorkflow(session.id, { id: 'flow', existing: 'open', number: 12, host: 'github', index, status: 'failed', line: 'Checks failed', choices });
      expect(await d.ask('pr.resumeWorkflow', { sessionId: session.id, index: index + 1, number: 12, workflowId: 'flow' })).toEqual({ ok: false, reason: 'This workflow step has changed.' });
      expect(await d.ok('pr.resumeWorkflow', { sessionId: session.id, index, number: 12, workflowId: 'flow' })).toEqual({});
      // Resumed from a phone, its Mark session complete keeps to what a phone may change, as one it started does.
      expect((await d.workspace.prWorkflowRecords())[session.id]).toMatchObject({ id: 'flow', retry: true, connectGuard: true });
    } finally {
      await d.runtime.shutdown();
    }
  });

  it('reads the sessions under a session when the phone opens it, as the window does', async () => {
    const d = await desk();
    try {
      const parent = await d.start('claude');
      await d.settle();
      const child = (await d.workspace.delegate(parent.id, [{ projectId: d.project.id, brief: 'Part' }])).children[0]!;
      await d.workspace.setState(child.id, 'done', 'Finished');
      await d.workspace.seen.markUnread([parent.id, child.id]);

      expect(await d.ok('session.seen', { sessionId: parent.id })).toEqual({ seen: true });

      const seen = await d.workspace.seen.view();
      expect(seen[parent.id]).toBeGreaterThan(0);
      expect(seen[child.id]).toBeGreaterThan(0);
    } finally {
      await d.runtime.shutdown();
    }
  });

  it('leaves a session under it that is kept off Kestrel Connect unread when the phone opens the lead', async () => {
    let hidden = '';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    try {
      const away = await createProject(d.workspace, { name: 'Private' });
      hidden = away.id;
      const parent = await d.start('claude');
      await d.settle();
      const child = (await d.workspace.delegate(parent.id, [{ projectId: away.id, brief: 'Secret part' }])).children[0]!;
      await d.workspace.setState(child.id, 'done', 'Finished');
      await d.workspace.seen.markUnread([parent.id, child.id]);

      expect(await d.ok('session.seen', { sessionId: parent.id })).toEqual({ seen: true });

      const seen = await d.workspace.seen.view();
      expect(seen[parent.id]).toBeGreaterThan(0);
      expect(seen[child.id]).toBe(0);
    } finally {
      await d.runtime.shutdown();
    }
  });

  it('marks a session and the sessions under it complete as the window does, unpinning them, and opens it again', async () => {
    const d = await desk();
    const parent = await d.start('claude');
    await d.settle();
    const child = (await d.workspace.delegate(parent.id, [{ projectId: d.project.id, brief: 'Part' }])).children[0]!;
    await d.workspace.setState(child.id, 'done', 'Finished');
    await d.workspace.setPinned('session', parent.id, true);
    await d.runtime.completionPrefs.change({ unpinOnComplete: true });

    const done = await d.ok('session.complete', { sessionId: parent.id, complete: true });
    expect([...done.changed].sort()).toEqual([parent.id, child.id].sort());
    expect(done.unpinned).toEqual([parent.id]);
    const state = await d.ok('state.read');
    for (const id of [parent.id, child.id]) expect(state.sessions.find((s: Session) => s.id === id)).toMatchObject({ markedComplete: true });
    // The phone's state carries what the window draws a completed row with: markedComplete, and completedAt once a turn finished.
    expect(state.sessions.find((s: Session) => s.id === parent.id)).toMatchObject({ completedAt: expect.any(Number) });

    expect(await d.ok('session.complete', { sessionId: parent.id, complete: false })).toEqual({ changed: [parent.id], unpinned: [] });
    expect(await d.ok('session.complete', { sessionId: child.id, complete: false })).toEqual({ changed: [child.id], unpinned: [] });
    // Refused in the workspace's words, as the window is.
    expect(await d.ask('session.complete', { sessionId: 'nope', complete: true })).toEqual({ ok: false, reason: 'No such session.' });
    expect(await d.ask('session.complete', { sessionId: parent.id })).toEqual({ ok: false, reason: 'complete must be true or false.' });
  });
});

describe('Mark complete from a phone: what it touches and its Undo (2026-12-10)', () => {
  it('refuses a tree with a session kept off Kestrel Connect, changing and naming nothing', async () => {
    let hidden = '';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    const away = await createProject(d.workspace, { name: 'Private' });
    hidden = away.id;
    const parent = await d.start('claude');
    await d.settle();
    const child = (await d.workspace.delegate(parent.id, [{ projectId: away.id, brief: 'Secret part' }])).children[0]!;
    await d.workspace.setPinned('session', child.id, true);

    expect(await d.ask('session.complete', { sessionId: parent.id, complete: true })).toEqual({ ok: false, reason: COMPLETE_KEPT_OFF });
    // Still working or not, the refusal is the same and names no title.
    await d.workspace.setState(child.id, 'running', 'Busy');
    expect(await d.ask('session.complete', { sessionId: parent.id, complete: true })).toEqual({ ok: false, reason: COMPLETE_KEPT_OFF });
    expect(await d.ask('session.complete', { sessionId: parent.id, complete: false, only: [child.id] })).toEqual({ ok: false, reason: COMPLETE_KEPT_OFF });
    const view = await d.workspace.view();
    for (const id of [parent.id, child.id]) expect(view.sessions.find((s) => s.id === id)?.markedComplete).toBeFalsy();
    expect(view.pins.map((p) => p.id)).toEqual([child.id]);
  });

  it('answers a retry only as far as the phone may still see it: a child kept off since is refused, not named or unpinned', async () => {
    let hidden = '';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    const away = await createProject(d.workspace, { name: 'Private' });
    const parent = await d.start('claude');
    await d.settle();
    const child = (await d.workspace.delegate(parent.id, [{ projectId: away.id, brief: 'Part' }])).children[0]!;
    await d.workspace.setState(child.id, 'done', 'Finished');
    const first = await d.ok('session.complete', { sessionId: parent.id, complete: true, requestId: 'phone-2' });
    expect([...first.changed].sort()).toEqual([parent.id, child.id].sort());
    // Its project is kept off afterwards, and the child pinned again.
    hidden = away.id;
    await d.workspace.setPinned('session', child.id, true);
    expect(await d.ask('session.complete', { sessionId: parent.id, complete: true, requestId: 'phone-2' })).toEqual({ ok: false, reason: COMPLETE_KEPT_OFF });
    expect((await d.workspace.view()).pins.map((p) => p.id)).toEqual([child.id]);
  });

  it('refuses a sidebar named in only, as it refuses one named directly', async () => {
    const d = await desk();
    const repo = await d.runtime.registerProject(makeRepo(), 'repo');
    const main = await d.start('claude', 'Build it', repo.id);
    await d.settle();
    d.runtime.showCard(main.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
    const aside = await d.runtime.asides.open(main.id, { at: 'round-1', key: 'round-1/f1', subject: { name: 'Finding #1', summary: 'Drafts are deleted after a week.' } });
    await d.workspace.setSessionComplete(aside.id, true, [aside.id]);
    expect(await d.ask('session.complete', { sessionId: aside.id, complete: false })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    expect(await d.ask('session.complete', { sessionId: main.id, complete: false, only: [main.id, aside.id] })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    expect(await d.ask('session.complete', { sessionId: main.id, complete: true, only: [aside.id] })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    expect((await d.db.getSession(aside.id))?.markedComplete).toBe(true);
  });

  describe('a workflow\'s Mark session complete, started over Kestrel Connect', () => {
    const COMPLETE_ONLY = { order: 'skip', ci: false, merge: false, pipeline: false, complete: true } as const;
    /** A visible parent with a finished, pinned child in a second project, and a workflow offer on the parent. */
    const setUp = async (keptOff: boolean) => {
      let hidden = '';
      const d = await desk((workspace, runtime) => ({ projectKeptOff: (id) => id === hidden, sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route }));
      const away = await createProject(d.workspace, { name: 'Private' });
      if (keptOff) hidden = away.id;
      d.runtime.connectKeptOff = (id) => id === hidden;
      const parent = await d.start('claude');
      await d.settle();
      const child = (await d.workspace.delegate(parent.id, [{ projectId: away.id, brief: 'Part' }])).children[0]!;
      await d.workspace.setState(child.id, 'done', 'Finished');
      await d.workspace.setPinned('session', child.id, true);
      d.runtime.watchRequestAttention(new PullRequestStore(() => 0));
      // As a linked request's offer is made (runtime.ts): its request already open, so the next step is Mark complete.
      await d.workspace.setPRWorkflow(parent.id, { id: 'flow', existing: 'open', number: 12, host: 'github', index: 1, status: 'working', line: 'Choose how to run this workflow.', awaitingStart: true, choices: COMPLETE_ONLY });
      const flow = async () => (await d.workspace.prWorkflowRecords())[parent.id]!;
      const marked = async (id: string) => !!(await d.workspace.view()).sessions.find((s) => s.id === id)?.markedComplete;
      return { d, parent, child, flow, marked };
    };

    it('touches nothing kept off when its step runs, and names none', async () => {
      const { d, parent, child, flow, marked } = await setUp(true);
      try {
        expect(await d.ok('pr.startWorkflow', { sessionId: parent.id, number: 12, workflow: COMPLETE_ONLY, workflowId: 'flow' })).toEqual({});
        await quiet(async () => (await flow()).line === COMPLETE_KEPT_OFF, 'the completion step refused');
        expect(await flow()).toMatchObject({ status: 'needs your input', connectGuard: true });
        expect([await marked(parent.id), await marked(child.id)]).toEqual([false, false]);
        expect((await d.workspace.view()).pins.map((p) => p.id)).toEqual([child.id]);
      } finally {
        await d.runtime.shutdown();
      }
    });

    it('after the step was refused, Resume at this computer completes the tree; Resume from a phone is refused again', async () => {
      const { d, parent, child, flow, marked } = await setUp(true);
      try {
        expect(await d.ok('pr.startWorkflow', { sessionId: parent.id, number: 12, workflow: COMPLETE_ONLY, workflowId: 'flow' })).toEqual({});
        await quiet(async () => (await flow()).line === COMPLETE_KEPT_OFF, 'the completion step refused');
        const index = (await flow()).index;
        // From a phone: the same refusal.
        expect(await d.ok('pr.resumeWorkflow', { sessionId: parent.id, index, number: 12, workflowId: 'flow' })).toEqual({});
        await quiet(async () => (await flow()).status === 'needs your input', 'the step refused again');
        expect(await flow()).toMatchObject({ line: COMPLETE_KEPT_OFF, connectGuard: true });
        // The workflow card's Resume at this computer: the window's own route, with no viaConnect.
        const { route } = sessionRoutes({ workspace: d.workspace, runtime: d.runtime, details: { sources: detailsSources(true), sample: true } });
        const url = new URL(`http://kestrel/api/sessions/${parent.id}/pr-workflow`);
        expect(await route(['api', 'sessions', parent.id, 'pr-workflow'], 'POST', url, async () => ({ action: 'resume', index, number: 12, workflowId: 'flow' }))).toEqual({ status: 204 });
        await quiet(async () => !!(await flow()).completion, 'the completion step');
        expect(await flow()).toMatchObject({ line: 'Workflow complete' });
        expect((await flow()).connectGuard).toBeUndefined();
        expect([await marked(parent.id), await marked(child.id)]).toEqual([true, true]);
      } finally {
        await d.runtime.shutdown();
      }
    });

    it('started at this computer, and set going again by a check skipped from a phone, is refused; skipped here, it completes', async () => {
      const { d, parent, child, flow, marked } = await setUp(true);
      const commit = 'a'.repeat(40);
      const check = { id: 'check-1', name: 'the pre-push hook', commit };
      // Its question stands at the last step, so that what the answer sets going is the completion itself.
      const ask = async () => d.workspace.setPRWorkflow(parent.id, { ...(await flow()), awaitingStart: false, retry: undefined, status: 'needs your input', line: 'Skip it once?', repair: { step: 'complete', failure: 'check', line: 'Refused', tries: {}, rounds: 1, failures: 1, since: 0, question: { text: 'Skip it once?', check }, check: { by: 'hook', commit, hook: { path: '.git/hooks/pre-push', hash: 'b'.repeat(40) } } } as never });
      try {
        await ask();
        expect((await flow()).connectGuard).toBeUndefined();
        expect(await d.ok('pr.skipCheck', { sessionId: parent.id, workflowId: 'flow', check: check.id, commit })).toEqual({});
        await quiet(async () => (await flow()).line === COMPLETE_KEPT_OFF, 'the completion step refused');
        expect(await flow()).toMatchObject({ connectGuard: true });
        expect([await marked(parent.id), await marked(child.id)]).toEqual([false, false]);
        await ask();
        const { route } = sessionRoutes({ workspace: d.workspace, runtime: d.runtime, details: { sources: detailsSources(true), sample: true } });
        const url = new URL(`http://kestrel/api/sessions/${parent.id}/pr-workflow`);
        expect(await route(['api', 'sessions', parent.id, 'pr-workflow'], 'POST', url, async () => ({ action: 'skipCheck', workflowId: 'flow', check: check.id, commit }))).toEqual({ status: 204 });
        await quiet(async () => !!(await flow()).completion, 'the completion step');
        expect([await marked(parent.id), await marked(child.id)]).toEqual([true, true]);
      } finally {
        await d.runtime.shutdown();
      }
    });

    it('completes the tree as the desk does when nothing in it is kept off', async () => {
      const { d, parent, child, flow, marked } = await setUp(false);
      try {
        expect(await d.ok('pr.startWorkflow', { sessionId: parent.id, number: 12, workflow: COMPLETE_ONLY, workflowId: 'flow' })).toEqual({});
        await quiet(async () => !!(await flow()).completion, 'the completion step');
        expect([...(await flow()).completion!.changed].sort()).toEqual([parent.id, child.id].sort());
        expect([await marked(parent.id), await marked(child.id)]).toEqual([true, true]);
      } finally {
        await d.runtime.shutdown();
      }
    });

    it('completes nothing when this computer has no Connect to say what is kept off', async () => {
      const { d, parent, flow, marked } = await setUp(false);
      d.runtime.connectKeptOff = null;
      try {
        expect(await d.ok('pr.startWorkflow', { sessionId: parent.id, number: 12, workflow: COMPLETE_ONLY, workflowId: 'flow' })).toEqual({});
        await quiet(async () => (await flow()).line === COMPLETE_KEPT_OFF, 'the completion step refused');
        expect(await marked(parent.id)).toBe(false);
      } finally {
        await d.runtime.shutdown();
      }
    });

    it('a workflow started at the desk completes it all, and the phone\'s state names only what it is shown', async () => {
      const { d, parent, child, flow, marked } = await setUp(true);
      try {
        await d.runtime.startLinkedPRWorkflow(parent.id, 12, COMPLETE_ONLY, undefined, 'flow');
        await quiet(async () => !!(await flow()).completion, 'the completion step');
        expect([await marked(parent.id), await marked(child.id)]).toEqual([true, true]);
        expect([...(await flow()).completion!.changed].sort()).toEqual([parent.id, child.id].sort());
        const row = (await d.ok('state.read')).sessions.find((s: Session) => s.id === parent.id);
        for (const shown of [row.prWorkflow, row.prWorkflows.at(-1)]) {
          expect(shown.completion.changed).toEqual([parent.id]);
          expect(shown.completion.unpinned).not.toContain(child.id);
        }
      } finally {
        await d.runtime.shutdown();
      }
    });
  });

  it('undoes a tree completion as the window does: exactly what it changed, and the pins it took off', async () => {
    const d = await desk();
    const parent = await d.start('claude');
    await d.settle();
    const [fresh, earlier] = (await d.workspace.delegate(parent.id, [{ projectId: d.project.id, brief: 'One' }, { projectId: d.project.id, brief: 'Two' }])).children;
    for (const c of [fresh!, earlier!]) await d.workspace.setState(c.id, 'done', 'Finished');
    await d.workspace.setSessionComplete(earlier!.id, true);
    await d.workspace.setPinned('session', parent.id, true);
    await d.workspace.setPinned('session', fresh!.id, true);

    const first = await d.ok('session.complete', { sessionId: parent.id, complete: true, requestId: 'phone-1' });
    expect([...first.changed].sort()).toEqual([parent.id, fresh!.id].sort());
    expect([...first.unpinned].sort()).toEqual([parent.id, fresh!.id].sort());
    // The first answer was lost: a retry of the same request answers the same, the pins it took off included.
    const done = await d.ok('session.complete', { sessionId: parent.id, complete: true, requestId: 'phone-1' });
    expect(done).toEqual(first);

    // Undo from the retry's answer alone: the window's own two steps.
    expect(await d.ok('session.complete', { sessionId: parent.id, complete: false, only: done.changed })).toMatchObject({ unpinned: [] });
    for (const id of done.unpinned) await d.ok('pins.set', { kind: 'session', id, pinned: true });
    const view = await d.workspace.view();
    const marked = (id: string) => !!view.sessions.find((s) => s.id === id)?.markedComplete;
    expect([marked(parent.id), marked(fresh!.id), marked(earlier!.id)]).toEqual([false, false, true]);
    expect(view.pins.map((p) => p.id).sort()).toEqual([parent.id, fresh!.id].sort());
  });
});

describe.each(SELECTABLE_AGENTS)('archiving from a phone, for a %s session (Matt, 2026-11-27: "Archive should be allowed from anywhere")', (agent) => {
  /** A desk whose dispatcher has the session page's routes, as index.ts gives it. */
  const withPage = () => desk((workspace, runtime) => ({ sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route }));

  it('archives and restores a session as the window does, and refuses one still at work in the workspace’s words', async () => {
    const d = await withPage();
    const session = await d.start(agent, 'hello');
    await d.settle();
    expect(await d.ok('session.archive', { sessionId: session.id, archived: true })).toEqual({});
    expect((await d.workspace.state()).archived.sessions.map((s) => s.id)).toEqual([session.id]);
    expect(await d.ok('session.archive', { sessionId: session.id, archived: false })).toEqual({});
    expect((await d.workspace.state()).sessions.map((s) => s.id)).toEqual([session.id]);

    // At work: the same refusal the window gets.
    const fake = d.fakes[agent];
    fake.hold = true;
    await d.runtime.reply(session.id, 'more');
    await until(() => fake.turns.length >= 2, 'the second turn');
    const refusal = await d.workspace.setArchived('session', session.id, true).then(() => null, (e: Error) => e.message);
    expect(refusal).not.toBeNull();
    expect(await d.ask('session.archive', { sessionId: session.id, archived: true })).toEqual({ ok: false, reason: refusal });
    fake.turns.at(-1)!.done();
    await d.settle();
    expect(await d.ask('session.archive', { sessionId: 'nope', archived: true })).toEqual({ ok: false, reason: 'That session is no longer in Kestrel.' });
  });
});

describe.each(SELECTABLE_AGENTS)('every card a %s agent raises, answered from a phone', (agent) => {
  for (const card of AGENT_CARDS) {
    it.each(card.choices)(`${card.name}: %o`, async (choice) => {
      const d = await desk();
      d.fakes[agent].hold = true;
      d.fakes[agent].script = (turn) => turn.emit({ type: 'needs-input', request: card.request });
      const session = await d.start(agent);
      await d.waiting(session.id);
      // The phone sees the card as the window does: every choice on it.
      const shown = (await d.ok('session.read', { sessionId: session.id })).messages.find((m: ChatMessage) => m.input?.id === 'c1').input;
      expect(shown.options).toEqual(card.request.options);
      expect(await d.ok('session.answer', { sessionId: session.id, requestId: 'c1', ...choice })).toEqual({ answered: true });
      // The agent is answered as from the desk: an "Always allow" adds the card's offer and allows.
      const always = choice.optionId === ALWAYS_COMMAND || choice.optionId === ALWAYS_FOLDER;
      expect(d.answered).toEqual([always ? { optionId: 'allow' } : choice]);
      const entries = await d.runtime.sandboxAllow.entries();
      if (choice.optionId === ALWAYS_COMMAND) expect(entries).toEqual([{ kind: 'command', words: ['make'] }]);
      else if (choice.optionId === ALWAYS_FOLDER) expect(entries).toEqual([{ kind: 'folder', path: folder, access: 'read' }]);
      else expect(entries).toEqual([]);
    });
  }
});

/** A session whose agent calls one of Kestrel's tools on its first turn, and the card that raises. */
async function asked(d: Desk, agent: Agent, use: (tools: KestrelToolHost) => Promise<unknown>, projectId: string | null) {
  let result: unknown;
  d.fakes[agent].script = async (turn) => {
    if (turn.n === 1) result = await use(turn.options.tools);
  };
  const session = await d.start(agent, 'go', projectId);
  const card = await d.waiting(session.id);
  return { session, card, result: () => result };
}

describe.each(SELECTABLE_AGENTS)("Kestrel's own cards in a %s session, answered from a phone", (agent) => {
  it.each(['allow', 'deny'])('add_project: %s', async (optionId) => {
    const d = await desk();
    const { session, card, result } = await asked(d, agent, (t) => t.addProject({ path: makeRepo(), name: 'Found' }), d.project.id);
    expect(await d.ok('session.answer', { sessionId: session.id, requestId: card.id, optionId })).toEqual({ answered: true });
    await until(() => result() !== undefined, 'the tool to return');
    const names = (await d.workspace.state()).projects.map((p) => p.name);
    expect(names.includes('Found')).toBe(optionId === 'allow');
  });

  it.each(['allow', 'deny'])('move_to_project: %s', async (optionId) => {
    const d = await desk();
    await createProject(d.workspace, { name: 'Repo', folders: [makeRepo()] });
    const { session, card, result } = await asked(d, agent, (t) => t.moveToProject({ project: 'Repo' }), null);
    expect(await d.ok('session.answer', { sessionId: session.id, requestId: card.id, optionId })).toEqual({ answered: true });
    await until(() => result() !== undefined, 'the tool to return');
    const said = (result() as { text: string }).text;
    if (optionId === 'allow') expect(said).not.toBe(MOVE_DECLINED);
    else expect(said).toBe(MOVE_DECLINED);
  });

  it.each(['allow', 'deny'])('spawn: %s', async (optionId) => {
    const d = await desk();
    const { session, card, result } = await asked(d, agent, (t) => t.spawn({ project: 'Shop', brief: 'look into it' }), d.project.id);
    expect(await d.ok('session.answer', { sessionId: session.id, requestId: card.id, optionId })).toEqual({ answered: true });
    await until(() => result() !== undefined, 'the tool to return');
    expect((await d.workspace.state()).sessions).toHaveLength(optionId === 'allow' ? 2 : 1);
  });

  it('next_step: cancelling closes only that question without sending a turn', async () => {
    const d = await desk();
    d.fakes[agent].script = async (turn) => {
      await turn.options.tools.nextStep({ recap: 'Ready.', ask: 'Go on?', replies: ['Go'] });
    };
    const { id: sessionId } = await d.start(agent);
    await d.settle();
    const read = async () => (await d.ok('session.read', { sessionId })).messages.find((m: ChatMessage) => m.next);
    const requestId = (await read()).id;
    await d.ok('session.answer', { sessionId, requestId, cancelled: true, text: 'Go' });
    await d.settle();
    expect((await read()).next).toMatchObject({ done: true, cancelled: true });
    expect((await d.workspace.storedDetail(sessionId))?.messages.find(m => m.id === requestId)?.next?.cancelled).toBe(true);
    expect(d.fakes[agent].turns).toHaveLength(1);
  });

  it('next_step: the phone reads the card and sends one of its replies', async () => {
    const d = await desk();
    d.fakes[agent].script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.nextStep({ recap: 'Done the first half.', ask: 'Go on?', replies: ['Yes, go on'] });
    };
    const session = await d.start(agent);
    await d.settle();
    const next = (await d.ok('session.read', { sessionId: session.id })).messages.find((m: ChatMessage) => m.next)?.next;
    expect(next).toMatchObject({ ask: 'Go on?', replies: ['Yes, go on'] });
    expect(await d.ok('session.reply', { sessionId: session.id, text: next.replies[0] })).toEqual({ outcome: 'sent' });
    await d.settle();
    expect(d.fakes[agent].turns.at(-1)!.text).toBe('Yes, go on');
  });
});

// ---- posting a review --------------------------------------------------------------------------

describe.each(SELECTABLE_AGENTS)('a suggestion card answered from a phone, for a %s session', (agent) => {
  /** A session whose agent suggested a tag on its first turn: the card waits in the conversation. */
  async function suggested(d: Desk) {
    d.fakes[agent].script = async (turn) => {
      await turn.options.tools.suggest({ kind: 'tag', tag: 'PROJ-482', category: 'ticket', source: 'Jira', reason: 'The task names PROJ-482.' } as never);
    };
    const session = await d.start(agent, 'Fix the upload hang for PROJ-482');
    await d.settle();
    const [card] = openSuggestions(d.runtime.recordOf(session.id)!.messages);
    return { sessionId: session.id, card: card! };
  }

  it('answers a button and undoes it, as the desk does', async () => {
    const d = await desk();
    const { sessionId, card } = await suggested(d);
    const answered = await d.ok('suggestion.answer', { sessionId, suggestionId: card.id, button: 'tag' });
    expect(answered.suggestion).toMatchObject({ id: card.id, state: 'answered', answer: 'tag' });
    expect((await d.workspace.state()).sessions.find((s) => s.id === sessionId)!.tags).toContain('PROJ-482');
    expect(await d.ask('suggestion.answer', { sessionId, suggestionId: card.id, button: 'tag' })).toMatchObject({ ok: false, reason: expect.any(String) });
    const undone = await d.ok('suggestion.undo', { sessionId, suggestionId: card.id });
    expect(undone.suggestion.undo).toBeUndefined();
    expect((await d.workspace.state()).sessions.find((s) => s.id === sessionId)!.tags).not.toContain('PROJ-482');
    expect(await d.ask('suggestion.undo', { sessionId, suggestionId: card.id })).toEqual({ ok: false, reason: 'There is nothing to undo there.' });
  });

  it('takes the tags chosen on a tag card with the answer, as the desk does: an existing tag in its own writing, a new one as typed, Undo for all', async () => {
    const d = await desk();
    const other = await d.workspace.addSession({ title: 'Deploys', agent, startedIn: null });
    await d.workspace.tagSession(other.id, 'Argus');
    const { sessionId, card } = await suggested(d);
    expect(card.picks).toEqual({ of: 'tag', chosen: ['PROJ-482'], offered: ['Argus'], buttons: ['tag', 'always'] });
    const tagsOf = async () => (await d.workspace.state()).sessions.find((s) => s.id === sessionId)!.tags;
    // What the desk refuses, a phone is refused, with the reason; the card stays.
    expect(await d.ask('suggestion.answer', { sessionId, suggestionId: card.id, button: 'tag', picks: [] })).toEqual({ ok: false, reason: 'Choose at least one tag.' });
    expect(await d.ask('suggestion.answer', { sessionId, suggestionId: card.id, button: 'tag', picks: 'Argus' as never })).toEqual({ ok: false, reason: 'picks must be a short list of names.' });
    expect(await d.ask('suggestion.answer', { sessionId, suggestionId: card.id, button: 'tag', picks: Array.from({ length: 9 }, (_, i) => `t${i}`) })).toEqual({ ok: false, reason: 'At most 8 tags at a time.' });
    expect(await tagsOf()).toEqual([]);
    const answered = await d.ok('suggestion.answer', { sessionId, suggestionId: card.id, button: 'tag', picks: ['argus', 'Upload  hang'] });
    expect(answered.suggestion).toMatchObject({ state: 'answered', line: 'Tagged Argus, Upload hang' });
    expect(await tagsOf()).toEqual(['Argus', 'Upload hang']);
    expect((await d.ok('suggestion.undo', { sessionId, suggestionId: card.id })).suggestion.line).toBe('Untagged Argus, Upload hang');
    expect(await tagsOf()).toEqual([]);
  });

  it('refuses picks for a button or a card that takes none', async () => {
    const d = await desk();
    const { sessionId, card } = await suggested(d);
    expect(await d.ask('suggestion.answer', { sessionId, suggestionId: card.id, button: 'never', picks: ['Argus'] })).toEqual({ ok: false, reason: 'That button does not take a choice.' });
    expect(openSuggestions(d.runtime.recordOf(sessionId)!.messages)).toHaveLength(1);
  });

  it('pushes a card settled while the session is idle to a device watching it, and the x on a settled card is not refused', async () => {
    const d = await desk();
    const { sessionId, card } = await suggested(d);
    await d.ok('session.watch', { sessionId });
    d.dispatcher.flush();
    const before = d.pushes().length;
    // Answered at the desk, with the session at rest: the watching device gets the settled card.
    await d.runtime.suggestions.answer(sessionId, card.id, 'tag');
    d.dispatcher.flush();
    const live = d.pushes().slice(before).flatMap((p) => p.body.patch.messages ?? []);
    expect(live.find((m) => m.suggestion?.id === card.id)?.suggestion).toMatchObject({ state: 'answered', line: expect.any(String) });
    // Its x, from a device whose copy still showed it open: answered with the card as it is, not refused.
    expect((await d.ok('suggestion.dismiss', { sessionId, suggestionId: card.id })).suggestion).toMatchObject({ state: 'answered' });
  });

  it('dismisses with the x, and refuses a card or session that is not there', async () => {
    const d = await desk();
    const { sessionId, card } = await suggested(d);
    expect((await d.ok('suggestion.dismiss', { sessionId, suggestionId: card.id })).suggestion).toMatchObject({ state: 'dismissed' });
    expect(await d.ask('suggestion.dismiss', { sessionId: 'gone', suggestionId: card.id })).toEqual({ ok: false, reason: noSuchItem('session') });
    expect(await d.ask('suggestion.answer', { sessionId, suggestionId: 'nope', button: 'tag' })).toMatchObject({ ok: false, reason: expect.any(String) });
  });
});

describe('a review card posted from a phone', () => {
  const SHA = 'a'.repeat(40);
  /** The runtime's ReviewReplies, over a host whose pull request is at `head`: gh and glab are never called. */
  async function reviewDesk(head: string) {
    const d = await desk();
    // A session this computer runs, so the funnel finds it here; its review card is the fake host's.
    const { id: r1 } = await d.start('claude', 'review it');
    await d.settle();
    const calls: string[][] = [];
    let messages: ChatMessage[] = [];
    const session = { id: r1, startedIn: d.project.id, worktreePath: '/w', worktreeDiscarded: false, review: { key: 'k', host: 'github', number: 12, sha: SHA, url: 'u' } } as Session;
    const replies = new ReviewReplies({
      session: async (id) => (id === r1 ? session : undefined),
      messages: () => messages,
      showCard: (_id, card) => void (messages = [...messages.filter((m) => m.id !== card.id), { id: card.id, author: 'agent', time: '', text: '', review: card.review } as ChatMessage]),
      notice: () => undefined,
      settings: async () => ({ mode: 'list', projects: 'all' }),
      byNumber: () => ({ pullRequestByNumber: async () => ready({ number: 12, state: 'open', headSha: head } as PullRequest) }),
      run: async (_bin, args) => (calls.push([...args]), { stdout: '' }),
      now: () => 1000,
    });
    Object.defineProperty(d.runtime, 'reviewReplies', { value: replies });
    await replies.hostFor(r1).postReview({ verdict: 'approve', summary: 'Good.', findings: [{ brief: 'Nit.', priority: 'low', blocking: false }] });
    return { ...d, r1, calls, cardId: messages[0]!.id };
  }

  it('posts it with the edits made on the phone, as Post does at the desk', async () => {
    const d = await reviewDesk(SHA);
    const result = await d.ok('review.post', { sessionId: d.r1, cardId: d.cardId, verdict: 'comment', summary: 'Edited on the phone.' });
    expect(result.review).toMatchObject({ verdict: 'comment', summary: 'Edited on the phone.', posted: { verdict: 'comment' } });
    expect(d.calls).toHaveLength(1);
    expect(await d.ask('review.post', { sessionId: d.r1, cardId: d.cardId })).toEqual({ ok: false, reason: 'This review was already posted.' });
  });

  it('never posts an approval for a commit other than the one reviewed', async () => {
    const d = await reviewDesk('b'.repeat(40));
    expect(await d.ask('review.post', { sessionId: d.r1, cardId: d.cardId })).toMatchObject({ ok: false, reason: expect.stringMatching(/new commits since this review/) });
    expect(d.calls).toEqual([]);
  });

  it('gives the desk\'s reasons for edits it cannot use', async () => {
    const d = await reviewDesk(SHA);
    expect(await d.ask('review.post', { sessionId: d.r1, cardId: d.cardId, verdict: 'lgtm' })).toMatchObject({ ok: false, reason: expect.stringMatching(/verdict must be one of/) });
    expect(await d.ask('review.post', { sessionId: d.r1, cardId: d.cardId, verdict: 'comment', withoutComment: true })).toMatchObject({ ok: false, reason: expect.stringMatching(/Only an approval/) });
    expect(await d.ask('review.post', { sessionId: d.r1, cardId: 'nope' })).toEqual({ ok: false, reason: 'There is no such review in this session.' });
    expect(d.calls).toEqual([]);
  });
});

describe('frames', () => {
  it('answers a refusal with what it is about, and an outcome it cannot tell as failed, never as a refusal', async () => {
    const d = await desk();
    const run = vi.spyOn(d.dispatcher as unknown as { run(): Promise<unknown> }, 'run');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const answer = async (error: Error) => {
      run.mockRejectedValueOnce(error);
      return (await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'request', id: 'x1', body: { op: 'state.read' } }))?.body;
    };
    expect(await answer(new Refused('Choose another.', 'version'))).toEqual({ ok: false, reason: 'Choose another.', field: 'version' });
    expect(await answer(new NotAnswered('The host does not answer.', true))).toEqual({ ok: false, reason: 'The host does not answer.', failed: true });
    expect(await answer(new Error('broke'))).toEqual({ ok: false, reason: expect.stringMatching(/Something went wrong/), failed: true });
    logged.mockRestore();
  });

  it('answers a frame of another version, or for another device, with the reason', async () => {
    const d = await desk();
    const newer = await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION + 1, from: PHONE, to: MAC, kind: 'request', id: 'x1', body: { op: 'state.read' } });
    expect(newer?.body).toEqual({ ok: false, reason: expect.stringMatching(/^Update Kestrel on your Mac/) });
    const elsewhere = await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: 'mac-2', kind: 'request', id: 'x2', body: { op: 'state.read' } });
    expect(elsewhere?.body).toEqual({ ok: false, reason: 'That was meant for another device, not your Mac.' });
    const push = await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'push', id: 'x3', body: {} });
    expect(push?.body).toMatchObject({ ok: false });
  });

  it('answers a malformed frame it can address, and drops one it cannot', async () => {
    const d = await desk();
    expect((await d.dispatcher.receive({ from: PHONE, id: 'x1', kind: 'request' }))?.body).toMatchObject({ ok: false, reason: expect.stringMatching(/protocol version/) });
    expect(await d.dispatcher.receive({ v: 1, kind: 'request' })).toBeNull();
    expect(await d.dispatcher.receive('garbage')).toBeNull();
  });

  it('stops pushing to a device that said bye', async () => {
    const d = await desk();
    d.fakes.claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: `turn ${turn.n}`, delta: '', done: true });
    const session = await d.start('claude');
    await d.settle();
    await d.ok('session.watch', { sessionId: session.id });
    await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'bye', id: 'b1', body: null });
    await d.ok('session.reply', { sessionId: session.id, text: 'again' });
    await d.settle();
    d.dispatcher.flush();
    expect(d.pushes()).toEqual([]);
  });
});

describe.each(SELECTABLE_AGENTS)('the context window and Compact, for a %s session (Matt, 2026-11-24)', (agent) => {
  const usage = (used: number): ContextUsage => ({ model: 'fake', usedTokens: used, windowTokens: 100_000, rows: [{ name: 'Conversation', tokens: used, kind: 'used' }, { name: 'Free space', tokens: 100_000 - used, kind: 'free' }], at: 7 });

  it('reads how full the window is with the conversation, and gets each new measurement live', async () => {
    const d = await desk();
    const fake = d.fakes[agent];
    fake.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'context', usage: usage(30_000 + turn.n) });
    };
    const session = await d.start(agent, 'look around');
    await d.settle();
    // Nothing measured yet: the words the window's ring shows in its place.
    expect(await d.ok('session.read', { sessionId: session.id })).toMatchObject({ context: null, contextNote: 'Not measured yet. It is measured each time a turn ends.' });
    await d.ok('session.watch', { sessionId: session.id });
    await d.ok('session.reply', { sessionId: session.id, text: 'more' });
    await d.settle();
    d.dispatcher.flush();
    expect(d.pushes().map((p) => p.body.patch.context).filter(Boolean)).toEqual([usage(30_002)]);
    const read = await d.ok('session.read', { sessionId: session.id });
    expect(read.context).toEqual(usage(30_002));
    expect(read.contextNote).toBeUndefined();
    // The same measurement the window's ring is given, through the same call.
    expect(read.context).toEqual(await d.runtime.contextUsage(session.id));
    // An earlier page is the conversation only.
    const first = await d.ok('session.read', { sessionId: session.id, last: 1 });
    expect((await d.ok('session.read', { sessionId: session.id, before: first.before, limit: 1 })).context).toBeUndefined();
  });

  it('compacts by the agent\'s own means as a turn, measured again at its end', async () => {
    const d = await desk();
    const fake = d.fakes[agent];
    fake.script = (turn) => {
      if (turn.text === COMPACTION) turn.emit({ type: 'context', usage: usage(1_000) });
    };
    const session = await d.start(agent, 'a long conversation');
    await d.settle();
    expect(await d.ok('session.compact', { sessionId: session.id })).toEqual({ compacting: true });
    await d.settle();
    expect(fake.compactions).toEqual([fake.starts[0]!.handle.agentSessionId()]);
    const read = await d.ok('session.read', { sessionId: session.id });
    expect(read.messages.map((m: ChatMessage) => m.text)).toContain('Compacting the conversation');
    expect(read.context).toEqual(usage(1_000));
    expect((await d.workspace.state()).sessions.find((s) => s.id === session.id)?.state).toBe('done');
  });

  it('is refused while the agent works, while a card waits, and for an agent that cannot', async () => {
    const d = await desk();
    const fake = d.fakes[agent];
    fake.hold = true;
    const session = await d.start(agent, 'busy');
    await d.settle();
    expect(await d.ask('session.compact', { sessionId: session.id })).toEqual({ ok: false, reason: 'The agent is working. Compact once this turn ends, or stop it first.' });
    fake.turns.at(-1)!.emit({ type: 'needs-input', request: { id: 'ask-1', kind: 'approval', title: 'Run a command', detail: 'make', tool: 'Bash', options: [{ id: 'allow', label: 'Allow', role: 'allow' }] } });
    await d.waiting(session.id);
    expect(await d.ask('session.compact', { sessionId: session.id })).toEqual({ ok: false, reason: 'This session is waiting on your answer to a card. Answer it first, then compact.' });
    await d.ok('session.answer', { sessionId: session.id, requestId: 'ask-1', optionId: 'allow' });
    fake.turns.at(-1)!.done();
    await d.settle();
    expect(fake.compactions).toEqual([]);

    // An agent with no way to compact from Kestrel says so (none of the three today).
    fake.hold = false;
    fake.canCompact = false;
    const other = await d.start(agent, 'another');
    await d.settle();
    expect(await d.ask('session.compact', { sessionId: other.id })).toEqual({ ok: false, reason: expect.stringMatching(/cannot compact a conversation from Kestrel\.$/) });
    expect(await d.ask('session.compact', { sessionId: 'no-such-session' })).toEqual({ ok: false, reason: noSuchItem('session') });
  });
});

describe('the dispatcher stays in process', () => {
  it('imports no listener, socket or HTTP route, and nothing from security.ts', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of readdirSync(here).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from '(node:)?(http|https|net)'|from '\.\.\/(http|security|kestrel-mcp)\.ts'|from 'ws'/);
      // What the user may open to read from anywhere on this computer is the window's alone (file-to-read.ts).
      expect(source).not.toMatch(/file-to-read|fileToRead/);
    }
  });
});

// Matt, 2026-11-24: "please add the code review and tickets pages" (kestrel-connect.md, "The Code reviews and
// Tickets pages on a phone"). Reads only, the window's views, kept current by push.
describe('the Code reviews and Tickets lists on a phone', () => {
  const request = (n: number, projectId: string | null = null): ReviewRequest => ({ host: 'github', hostName: 'github.com', repository: 'acme/shop', number: n, title: `Change ${n}`, author: 'sam', url: `https://github.com/acme/shop/pull/${n}`, updatedAt: n, key: `github.com/acme/shop#${n}`, projectId });
  const ticket = (n: number, source = 'github'): Ticket => ({ key: `${source}:acme/shop#${n}`, source, tracker: 'GitHub', ref: `shop#${n}`, title: `Bug ${n}`, status: { name: 'Open', category: 'todo' }, project: 'acme/shop', url: `https://github.com/acme/shop/issues/${n}`, openedAt: n, updatedAt: n });
  const reviews = (...rs: ReviewRequest[]): ReviewRequestsView => ({ ...NO_REVIEW_REQUESTS, requests: rs, unread: rs.map((r) => r.key) });
  const tickets = (ts: Ticket[], off: TicketsView['settings']['off'] = []): TicketsView => ({ ...NO_TICKETS, tickets: ts, unread: [ts[0]!.key], settings: { on: true, off, show: 'page' } });

  it('reads the review requests as the window has them, and Off in the desk words', async () => {
    const d = await desk();
    const view = reviews(request(1), request(2));
    d.reviewStore.set(view);
    expect(await d.ok('reviews.read')).toEqual({ on: true, view });
    await d.runtime.reviewPrefs.set({ mode: 'off' });
    expect(await d.ok('reviews.read')).toEqual({ on: false, reason: REVIEWS_OFF_REASON });
  });

  it('reads the tickets as the window has them, off in the desk words, and says which source is off', async () => {
    const d = await desk();
    expect(await d.ok('tickets.read')).toEqual({ on: false, reason: TICKETS_OFF_REASON });
    const view = tickets([ticket(1)], ['jira', 'github']);
    d.ticketStore.set({
      ...view,
      tickets: view.tickets.map((ticket) => ({ ...ticket, labels: ['triage only'] })),
    });
    expect(await d.ok('tickets.read')).toEqual({ on: true, view, sourcesOff: ['Jira Cloud is switched off in Settings → Tickets.', 'GitHub issues are switched off in Settings → Tickets.'] });
  });

  it('sends a phone no end of a worker’s reply', async () => {
    const d = await desk();
    const session = await d.start('claude', 'fix the build');
    await d.settle();
    const state = await d.workspace.state();
    vi.spyOn(d.workspace, 'state').mockResolvedValue({ ...state, sessions: state.sessions.map((s) => ({ ...s, lastReply: { id: 'm', text: 'Which bucket?' } })) });
    const read = await d.ok('state.read');
    expect(read.sessions.map((s: { id: string }) => s.id)).toEqual([session.id]);
    expect(JSON.stringify(read)).not.toContain('Which bucket?');
  });

  it('sends the state again, seen and all, when the seen record changes, only to a device that read the state', async () => {
    const d = await desk();
    const session = await d.start('claude', 'fix the build');
    await d.settle();
    const statePushes = () => d.listPushes().filter((p) => p.body.type === 'state') as Envelope<Extract<ConnectPush, { type: 'state' }>>[];

    // Not read yet: a seen change sends nothing.
    await d.workspace.seen.mark([session.id]);
    d.dispatcher.flush();
    await Promise.resolve();
    expect(statePushes()).toHaveLength(0);

    const read = await d.ok('state.read');
    expect(read.seen[session.id]).toBeGreaterThan(0);

    // A burst of changes (unread on another window, then read again) is one push, with the record as it ends.
    await d.workspace.seen.markUnread([session.id]);
    await d.workspace.seen.mark([session.id]);
    d.dispatcher.flush();
    await quiet(() => statePushes().length > 0, 'a state push');
    expect(statePushes().map((p) => p.to)).toEqual([PHONE]);
    expect(statePushes()[0]!.body.state).toEqual({ ...(await d.workspace.state()), seen: await d.workspace.seen.view(), orders: await d.workspace.arrangement.orders(), colours: await d.runtime.colours.current(), accountArchive: { archived: [], restored: [], refused: [] } });

    await d.workspace.seen.markUnread([session.id]);
    d.dispatcher.flush();
    await quiet(() => statePushes().length > 1, 'a second state push');
    expect(statePushes()[1]!.body.state.seen?.[session.id]).toBe(0);

    await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'bye', id: 'b1', body: null });
    await d.workspace.seen.mark([session.id]);
    d.dispatcher.flush();
    await Promise.resolve();
    expect(statePushes()).toHaveLength(2);
  });

  it('pins and unpins from a phone as the window does, and sends the state again with the pins in order (Matt, 2026-11-29)', async () => {
    const d = await desk();
    const first = await d.start('claude', 'fix the build');
    const second = await d.start('claude', 'write the docs');
    await d.settle();
    const statePushes = () => d.listPushes().filter((p) => p.body.type === 'state') as Envelope<Extract<ConnectPush, { type: 'state' }>>[];
    expect((await d.ok('state.read')).pins).toEqual([]);

    expect(await d.ok('pins.set', { kind: 'session', id: second.id, pinned: true })).toEqual({});
    expect(await d.ok('pins.set', { kind: 'project', id: d.project.id, pinned: true })).toEqual({});
    expect(await d.ok('pins.set', { kind: 'session', id: first.id, pinned: true })).toEqual({});
    d.dispatcher.flush();
    await quiet(() => statePushes().length > 0, 'a state push');
    const order = [['session', second.id], ['project', d.project.id], ['session', first.id]];
    expect(statePushes().at(-1)!.body.state.pins.map((p) => [p.kind, p.id])).toEqual(order);
    expect((await d.ok('state.read')).pins.map((p: Pin) => [p.kind, p.id])).toEqual(order);
    // The window's own list is the same one.
    expect((await d.workspace.view()).pins.map((p) => [p.kind, p.id])).toEqual(order);

    expect(await d.ok('pins.set', { kind: 'project', id: d.project.id, pinned: false })).toEqual({});
    d.dispatcher.flush();
    await quiet(() => statePushes().at(-1)!.body.state.pins.length === 2, 'the unpin pushed');
    // Refused in the workspace's words, as the window is.
    expect(await d.ask('pins.set', { kind: 'session', id: 'nope', pinned: true })).toEqual({ ok: false, reason: 'No such session.' });
    expect(await d.ask('pins.set', { kind: 'tag', id: 'x', pinned: true })).toMatchObject({ ok: false });
  });

  it('tags a session and moves it into a group from a phone, and its state carries the sidebar’s orders and colours (Matt, 2026-11-29: "one account, one view")', async () => {
    const d = await desk((workspace, runtime) => ({ sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route }));
    const session = await d.start('claude', 'fix the build');
    await d.settle();
    const group = await d.workspace.addGroup('Release');

    expect(await d.ok('session.tag', { sessionId: session.id, tag: 'release', on: true })).toEqual({ tags: ['release'] });
    expect(await d.ok('session.group', { sessionId: session.id, groupId: group.id })).toEqual({ moved: [session.id] });
    const view = await d.workspace.view();
    expect(view.sessions.find((s) => s.id === session.id)).toMatchObject({ groupId: group.id, tags: ['release'] });
    expect(await d.ok('session.tag', { sessionId: session.id, tag: 'release', on: false })).toEqual({ tags: [] });
    expect(await d.ok('session.group', { sessionId: session.id, groupId: null })).toEqual({ moved: [session.id] });
    expect(await d.ask('session.group', { sessionId: session.id, groupId: 'nope' })).toMatchObject({ ok: false });
    // Renaming stays at the desk.
    expect(await d.ask('session.rename', { sessionId: session.id, title: 'x' })).toEqual({ ok: false, reason: phoneRefusal('session.rename') });

    const state = await d.ok('state.read');
    expect(state.orders).toEqual(await d.workspace.arrangement.orders());
    expect(state.colours).toEqual(await d.runtime.colours.current());
  });

  it('tags a session another computer runs, and moves it into a group, from a phone: the account’s arrangement, nothing asked of that computer', async () => {
    const d = await desk();
    const head = { id: 'far', runsOn: 'mini', title: 'On the mini', agent: 'claude' as const, state: 'done' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 };
    await d.db.putAccountSessions([head]);
    const group = await d.workspace.addGroup('Release');

    expect(await d.ok('session.tag', { sessionId: 'far', tag: 'release', on: true })).toEqual({ tags: ['release'] });
    expect(await d.ok('session.group', { sessionId: 'far', groupId: group.id })).toEqual({ moved: ['far'] });
    expect((await d.workspace.view()).sessions.find((s) => s.id === 'far')).toMatchObject({ groupId: group.id, tags: ['release'] });
    expect(await d.ok('session.tag', { sessionId: 'far', tag: 'release', on: false })).toEqual({ tags: [] });
    expect(await d.ok('session.group', { sessionId: 'far', groupId: null })).toEqual({ moved: ['far'] });
    expect((await d.workspace.view()).sessions.find((s) => s.id === 'far')).toMatchObject({ groupId: null, tags: [] });
    // Refused in the window's words; and a session nowhere in the account is still refused as before.
    expect(await d.ask('session.group', { sessionId: 'far', groupId: 'nope' })).toEqual({ ok: false, reason: 'No such group.' });
    expect(await d.ask('session.tag', { sessionId: 'nowhere', tag: 'x', on: true })).toMatchObject({ ok: false });
  });

  it('archives and restores a session another computer runs, from a phone: the account’s archive, nothing asked of that computer, and the phone’s state carries it (issue 123)', async () => {
    const d = await desk();
    const head = { id: 'far', runsOn: 'mini', title: 'On the mini', agent: 'claude' as const, state: 'done' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 };
    await d.db.putAccountSessions([head]);
    expect((await d.ok('state.read')).accountArchive).toEqual({ archived: [], restored: [], refused: [] });

    // Archived here: drawn archived at once, and a phone that reads the desk learns it though the Mac mini still lists it.
    expect(await d.ok('session.archive', { sessionId: 'far', archived: true })).toEqual({});
    expect((await d.workspace.arrangement.book())?.[archivedField('far')]?.[1]).toBe(true);
    expect((await d.workspace.view()).archived.sessions.map((s) => s.id)).toEqual(['far']);
    expect((await d.ok('state.read')).accountArchive).toEqual({ archived: ['far'], restored: [], refused: [] });

    // Undo, the same field the other way.
    expect(await d.ok('session.archive', { sessionId: 'far', archived: false })).toEqual({});
    expect((await d.workspace.view()).sessions.some((s) => s.id === 'far')).toBe(true);
    expect((await d.ok('state.read')).accountArchive).toEqual({ archived: [], restored: [], refused: [] });

    // Restored here while the Mac mini still lists it archived: a phone is told it is back.
    await d.db.putAccountSessions([{ ...head, archived: true }]);
    await d.workspace.arrangement.setElsewhere({ [archivedField('far')]: true });
    expect(await d.ok('session.archive', { sessionId: 'far', archived: false })).toEqual({});
    expect((await d.ok('state.read')).accountArchive).toMatchObject({ archived: [], restored: ['far'] });

    // Set back by the Mac mini: the reason, the computer and the stamp, for the phone and on the view.
    const book = (await d.workspace.arrangement.book())!;
    await d.workspace.arrangement.saveBook(setBack(book, archivedField('far'), 'A session under it is still working.', 'Mac mini', Date.now()));
    const refused = (await d.ok('state.read')).accountArchive.refused;
    expect(refused).toEqual([{ sessionId: 'far', title: 'On the mini', reason: 'A session under it is still working.', by: 'Mac mini', at: expect.any(Number) }]);
    expect((await d.workspace.view()).sessions.find((s) => s.id === 'far')?.archiveRefused).toEqual({ reason: 'A session under it is still working.', by: 'Mac mini', at: refused[0].at });
  });

  it('a phone archiving a session of this computer’s keeps its own archive; a session nowhere is refused as before', async () => {
    const d = await desk((workspace, runtime) => ({ sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route }));
    const session = await d.start('claude');
    await d.settle();
    expect(await d.ok('session.archive', { sessionId: session.id, archived: true })).toEqual({});
    expect((await d.workspace.state()).archived.sessions.map((s) => s.id)).toEqual([session.id]);
    expect(await d.workspace.arrangement.book()).toBeNull();
    expect(await d.ask('session.archive', { sessionId: 'nowhere', archived: true })).toEqual({ ok: false, reason: 'That session is no longer in Kestrel.' });
  });

  it('pushes a changed list, once per burst, only to a device that read it, until it says bye', async () => {
    const d = await desk();
    await d.ok('reviews.read');
    d.reviewStore.set(reviews(request(1)));
    d.reviewStore.set(reviews(request(1), request(2)));
    d.ticketStore.set(tickets([ticket(1)]));
    d.dispatcher.flush();
    await quiet(() => d.listPushes().length > 0, 'a push');
    expect(d.listPushes().map((p) => [p.to, p.body])).toEqual([[PHONE, { type: 'reviews', reviews: { on: true, view: reviews(request(1), request(2)) } }]]);

    await d.dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'bye', id: 'b1', body: null });
    d.reviewStore.set(reviews(request(3)));
    d.dispatcher.flush();
    await Promise.resolve();
    expect(d.listPushes()).toHaveLength(1);
  });
});

// Matt, 2026-11-24: "1. Yep, it's the same seen 2. Yes, agree 3. Yes, agree 4. Also agree 5. Let's allow it to
// start a review / work a ticket." Each is the desk's button; the two starts follow A8 (kestrel-connect.md, "Actions").
const GH_TICKET = (n: number): Ticket => ({ key: `github:acme/shop#${n}`, source: 'github', tracker: 'GitHub', ref: `shop#${n}`, title: `Bug ${n}`, status: { name: 'Open', category: 'todo' }, project: 'acme/shop', url: `https://github.com/acme/shop/issues/${n}`, openedAt: n, updatedAt: n, sprint: null });

/** A desk with real review and ticket stores, a scripted GitHub tracker, and the Tickets routes the window uses. */
async function pagesDesk() {
  const tracker = { moved: [] as string[], comments: [] as string[], reads: 0 };
  const source: TicketSource = {
    kind: 'github',
    name: 'GitHub',
    assignedToMe: async () => ready([GH_TICKET(1), GH_TICKET(2)]),
    status: async (t) => ready(t.status),
    read: async () => {
      tracker.reads++;
      return ready({ description: 'Steps to reproduce', criteria: [], comments: [] });
    },
    statuses: async () => ready([{ name: 'In review', category: 'in-review' as const }]),
    move: async (t, to) => {
      tracker.moved.push(`${t.ref}→${to}`);
      return { name: to, category: 'in-review' as const };
    },
    comment: async (_t, body) => void tracker.comments.push(body),
    create: async () => Promise.reject(new Error('no')),
  };
  const reviewRequests = new ReviewRequestStore();
  const ticketStore = new TicketStore({ settings: { on: true, off: [], show: 'page' } });
  const sync = syncTickets(async () => [source], ticketStore, () => true, Date.now, false);
  await sync.check();
  const d = await desk((workspace, runtime) => ({
    reviewRequests,
    tickets: {
      store: ticketStore,
      sync,
      work: {
        projects: async () => (await workspace.state()).projects,
        sessions: async () => (await workspace.state()).sessions,
        originOf: async () => null,
        start: (req) => runtime.start(req),
        tag: (id, tag) => workspace.tagSession(id, tag),
      },
    },
  }));
  const request = (n: number, projectId: string | null = d.project.id): ReviewRequest => ({ host: 'github', hostName: 'github.com', repository: 'acme/shop', number: n, title: `Change ${n}`, author: 'sam', url: `https://github.com/acme/shop/pull/${n}`, updatedAt: n, key: `github.com/acme/shop#${n}`, projectId });
  return { ...d, tracker, reviewRequests, ticketStore, request };
}

describe('the Code reviews and Tickets buttons on a phone', () => {
  it('marks read and unread, and dismisses and restores, in the one record every device shows', async () => {
    const d = await pagesDesk();
    const r = d.request(1);
    d.reviewRequests.set('github.com', ready([r]));
    expect(d.reviewRequests.view().unread).toEqual([r.key]);
    expect(await d.ok('reviews.seen', { keys: [r.key], seen: true })).toEqual({ ok: true });
    expect(d.reviewRequests.view().unread).toEqual([]);
    expect(await d.ok('reviews.dismiss', { keys: [r.key], dismissed: true })).toEqual({ ok: true });
    expect(d.reviewRequests.view().dismissed.map((x) => x.key)).toEqual([r.key]);
    // Undo is the same call the other way.
    await d.ok('reviews.dismiss', { keys: [r.key], dismissed: false });
    await d.ok('reviews.seen', { keys: [r.key], seen: false });
    expect(d.reviewRequests.view()).toMatchObject({ requests: [r], unread: [r.key], dismissed: [] });

    const key = GH_TICKET(1).key;
    await d.ok('tickets.seen', { keys: [key], seen: true });
    expect(d.ticketStore.view().unread).not.toContain(key);
    await d.ok('tickets.dismiss', { keys: [key], dismissed: true });
    expect(d.ticketStore.view().dismissed.map((t) => t.key)).toEqual([key]);
  });

  it('moves a ticket by hand, comments on it and asks for its page, through the desk\'s own functions', async () => {
    const d = await pagesDesk();
    const key = GH_TICKET(1).key;
    expect(await d.ok('tickets.statuses', { key })).toEqual(ready([{ name: 'In review', category: 'in-review' }]));
    await d.ok('tickets.move', { key, to: 'In review' });
    expect(d.tracker.moved).toEqual(['shop#1→In review']);
    await d.ok('tickets.comment', { key, body: '  Seen from my phone.  ' });
    expect(d.tracker.comments).toEqual(['Seen from my phone.']);
    expect(await d.ok('tickets.detail', { key })).toEqual({ ok: true });
    await quiet(() => d.tracker.reads > 0, 'the tracker is asked');
  });

  it('refuses each in the desk\'s words: tickets off, a source off, a ticket not held, a request no longer waiting', async () => {
    const d = await pagesDesk();
    expect(await d.ask('tickets.comment', { key: 'github:acme/shop#99', body: 'hi' })).toEqual({ ok: false, reason: 'Kestrel does not hold that ticket.' });
    expect(await d.ask('reviews.start', { key: 'github.com/acme/shop#404' })).toEqual({ ok: false, reason: 'This review is no longer waiting on you: it was reviewed, merged, closed, or the request was taken back.' });
    d.ticketStore.setSettings({ on: true, off: ['github'], show: 'page' });
    expect(await d.ask('tickets.move', { key: GH_TICKET(1).key, to: 'In review' })).toMatchObject({ ok: false, reason: expect.stringMatching(/not connected or is switched off/) });
    d.ticketStore.setSettings({ on: false, off: [], show: 'page' });
    for (const [op, args] of [['tickets.seen', { keys: ['k'], seen: true }], ['tickets.work', { key: GH_TICKET(1).key }], ['tickets.comment', { key: GH_TICKET(1).key, body: 'hi' }]] as const) {
      expect(await d.ask(op, args)).toEqual({ ok: false, reason: TICKETS_OFF_REASON });
    }
  });

  it('refuses a review of a repository that is no project, in the desk\'s words', async () => {
    const d = await pagesDesk();
    d.reviewRequests.set('github.com', ready([d.request(5, null)]));
    expect(await d.ask('reviews.start', { key: d.request(5).key })).toEqual({ ok: false, reason: 'acme/shop is not a project in Kestrel. Add it as a project, then start the review.' });
  });

  it('refuses both starts while this computer\'s switch is off (A8)', async () => {
    const d = await pagesDesk();
    d.reviewRequests.set('github.com', ready([d.request(1)]));
    await d.runtime.remoteStarts.setAllowed(false);
    for (const [op, args] of [['reviews.start', { key: d.request(1).key }], ['tickets.work', { key: GH_TICKET(1).key }]] as const) {
      expect(await d.ask(op, args)).toEqual({ ok: false, reason: remoteStartsOff('your Mac') });
    }
    expect((await d.workspace.state()).sessions).toEqual([]);
  });

  it('a phone can never ask for a mode: Bypass is chosen at the desk', async () => {
    const d = await pagesDesk();
    expect(await d.ask('tickets.work', { key: GH_TICKET(1).key, permission: 'bypass' })).toEqual({ ok: false, reason: 'tickets.work takes no permission.' });
  });
});

describe.each(SELECTABLE_AGENTS)('starting from a phone, for a %s lead (A8)', (agent) => {
  it('works a ticket with the choices the desk\'s button sends, and gives the lead back the second time', async () => {
    const d = await pagesDesk();
    await d.workspace.setUiState(JSON.stringify({ remembered: { agent, projectId: null, byAgent: { [agent]: { model: '', effort: '', fast: false, permission: 'ask' } } } }));
    const first = await d.ok('tickets.work', { key: GH_TICKET(2).key });
    expect(first.started).toBe(true);
    const session = (await d.workspace.state()).sessions.find((s) => s.id === first.sessionId)!;
    expect(session.agent).toBe(agent);
    await quiet(() => d.fakes[agent].starts.length > 0, 'the lead starts');
    expect(d.fakes[agent].starts[0]!.options.permission).toBe('ask');
    expect(await d.ok('tickets.work', { key: GH_TICKET(2).key })).toEqual({ sessionId: first.sessionId, started: false });
    await d.settle();
  });

  it('starts a review as the desk\'s button does, marked as from another device, and gives it back the second time', async () => {
    const d = await pagesDesk();
    const r = d.request(3);
    d.reviewRequests.set('github.com', ready([r]));
    d.reviewRequests.dismiss([r.key], true);
    // Fetching the request's head needs its host, so the runtime's start is stood in for; start.test.ts covers it.
    const asked: StartReviewOptions[] = [];
    d.runtime.startReview = async (request, opts = {}) => {
      asked.push(opts);
      const existing = (await d.workspace.state()).sessions.find((s) => s.title === request.title);
      return existing ?? d.runtime.start({ agent, projectId: request.projectId, prompt: `review ${request.key}`, title: request.title } as never);
    };
    const first = await d.ok('reviews.start', { key: r.key });
    expect(first.started).toBe(true);
    expect(asked).toEqual([{ remote: true }]);
    // As the desk's button: the request is restored and read.
    expect(d.reviewRequests.view()).toMatchObject({ requests: [r], dismissed: [], unread: [] });
    expect(await d.ok('reviews.start', { key: r.key })).toEqual({ sessionId: first.sessionId, started: false });
    await d.settle();
  });
});


describe('the day’s desk changes on a phone (2026-11-24)', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const failing = (): PullRequest => ({ number: 431, title: 'Polish the sign-in form', state: 'open', checks: 'failing', review: 'none', url: 'https://github.com/o/r/pull/431', headSha: SHA, baseBranch: 'main', failedChecks: [{ name: 'lint', url: 'https://github.com/o/r/actions/runs/1/job/2' }] });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** A desk whose phone reads pull requests from a real PR store. */
  async function prDesk() {
    const store = new PullRequestStore(() => 0);
    const d = await desk((workspace, runtime) => ({ lists: connectLists(runtime.reviewPrefs, null, null, { store, prefs: runtime.gitPrefs, workspace }) }));
    let n = 0;
    const answer = (id: string, prs: PullRequest[]) => store.get(id, `k${++n}`, async () => ready({ host: 'github' as const, pullRequests: prs }));
    return { ...d, store, answer };
  }

  it('pullRequests.read gives the store’s answers, the desk’s fact of what needs the user, and the Settings → Git choices', async () => {
    const d = await prDesk();
    const session = await d.start('claude');
    await d.settle();
    await d.answer(session.id, [failing()]);
    const result = await d.ok('pullRequests.read');
    expect(result.prefs).toEqual(DEFAULT_ATTENTION_PREFS);
    expect(result.pullRequests[session.id]).toMatchObject({ state: 'ready', value: { host: 'github', pullRequests: [{ number: 431, failedChecks: [{ name: 'lint' }] }] } });
    expect(result.attention[session.id]).toMatchObject({ number: 431, commit: SHA, reasons: [{ reason: 'checks-failed', checks: [{ name: 'lint' }] }] });
    // A reason switched off in Settings → Git is not watched: the fact goes, the request stays.
    await d.runtime.gitPrefs.setAttention({ reason: 'checks-failed', watch: false });
    const after = await d.ok('pullRequests.read');
    expect(after.attention).toEqual({});
    expect(after.pullRequests[session.id]).toBeDefined();
  });

  it('is pushed again to a device that read it, once per real change, and only then', async () => {
    const d = await prDesk();
    const session = await d.start('claude');
    await d.settle();
    await sleep(PULL_REQUESTS_LOOK_MS * 2);
    await d.ok('pullRequests.read');
    await d.answer(session.id, [failing()]);
    // The look is on a timer and reads the answer; how long that takes is the machine's, so this waits for the push, not a time.
    const pushes = () => d.listPushes().filter((f) => (f.body as ConnectPush).type === 'pull-requests');
    await until(() => (d.dispatcher.flush(), pushes().length > 0), 'the changed answer is pushed');
    await sleep(PULL_REQUESTS_LOOK_MS * 2);
    d.dispatcher.flush();
    const pushed = pushes();
    expect(pushed).toHaveLength(1);
    expect((pushed[0]!.body as Extract<ConnectPush, { type: 'pull-requests' }>).pullRequests.attention[session.id]).toBeDefined();
    // A workspace change that does not change the answer is not pushed.
    await d.workspace.seen.mark([session.id]);
    await sleep(PULL_REQUESTS_LOOK_MS * 2);
    d.dispatcher.flush();
    expect(d.listPushes().filter((f) => (f.body as ConnectPush).type === 'pull-requests')).toHaveLength(1);
  });

  describe.each(SELECTABLE_AGENTS)('a %s session', (agent) => {
    it('answers the “pull request needs you” card from a phone: its main button sends the agent a turn, and Dismiss leaves the next', async () => {
      const d = await prDesk();
      const session = await d.start(agent);
      await d.settle();
      const watch = d.runtime.watchRequestAttention(d.store);
      await d.answer(session.id, [failing()]);
      await watch.look();
      const card = openSuggestions(d.runtime.recordOf(session.id)?.messages ?? []).find((s) => s.kind === REQUEST_KIND)!;
      expect(card.buttons.map((b) => b.label)).toEqual(['Fix them', 'Dismiss', 'Don’t ask again']);
      const turns = d.fakes[agent].turns.length;
      expect(await d.ok('suggestion.answer', { sessionId: session.id, suggestionId: card.id, button: 'fix' })).toMatchObject({ suggestion: { state: 'answered' } });
      await d.settle();
      expect(d.fakes[agent].turns.length).toBe(turns + 1);
      expect(d.fakes[agent].turns.at(-1)!.text).toContain('lint');

      // Conflicts on the next look: dismissed from the phone, nothing sent.
      await d.answer(session.id, [{ ...failing(), checks: 'passing', failedChecks: undefined, readiness: 'conflicts' }]);
      await watch.look();
      const conflicts = openSuggestions(d.runtime.recordOf(session.id)?.messages ?? []).find((s) => s.kind === REQUEST_KIND)!;
      expect(await d.ok('suggestion.dismiss', { sessionId: session.id, suggestionId: conflicts.id })).toMatchObject({ suggestion: { state: 'dismissed' } });
      expect(d.fakes[agent].turns.length).toBe(turns + 1);
    });

    it('answers the offer to archive a review session after an approval, and Undo brings the session back', async () => {
      const d = await desk();
      const base = { host: 'github' as const, hostName: 'github.com', repository: 'acme/app', number: 12, title: 'Fix the cache', author: 'sam', url: 'https://github.com/acme/app/pull/12', updatedAt: 1, projectId: null };
      const key = reviewRequestKey(base);
      const session = await d.runtime.start({ agent, projectId: null, prompt: 'Review it', title: 'Review: Fix the cache', review: { key, host: 'github', number: 12, sha: 'a'.repeat(40), url: base.url } });
      await d.settle();
      await d.runtime.approvalPosted(session.id, '#12');
      const offer = openSuggestions(d.runtime.recordOf(session.id)?.messages ?? []).find((s) => s.kind === ARCHIVE_KIND)!;
      expect(offer.buttons.map((b) => b.label)).toEqual(['Archive', 'Always archive', 'Not now', "Don't ask again"]);
      expect(await d.ok('suggestion.answer', { sessionId: session.id, suggestionId: offer.id, button: 'archive' })).toMatchObject({ suggestion: { state: 'answered' } });
      expect((await d.workspace.state()).archived.sessions.map((s) => s.id)).toContain(session.id);
      await d.ok('suggestion.undo', { sessionId: session.id, suggestionId: offer.id });
      expect((await d.workspace.state()).sessions.map((s) => s.id)).toContain(session.id);
    });

    it('acts on a finding and on the card left when the review ended, as the desk’s buttons do', async () => {
      const d = await desk();
      const session = await d.start(agent);
      await d.settle();
      d.runtime.showCard(session.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
      const answered = await d.ok('findings.act', { sessionId: session.id, cardId: 'round-1', findingId: 'f1', action: 'answer', text: 'Archive them.' });
      expect(answered.finding).toMatchObject({ id: 'f1', answer: 'Archive them.' });
      expect(await d.ask('findings.act', { sessionId: session.id, cardId: 'round-1', findingId: 'f2', action: 'answer', text: 'x' })).toEqual({ ok: false, reason: 'This finding asks no question.' });
      expect(await d.ok('findings.act', { sessionId: session.id, cardId: 'round-1', findingId: 'f2', action: 'dismiss' })).toMatchObject({ finding: { id: 'f2', dismissed: true } });
      expect(await d.ask('findings.act', { sessionId: session.id, cardId: 'nope', findingId: 'f1', action: 'fix' })).toEqual({ ok: false, reason: 'There is no such review card in this session.' });
      await d.settle();

      d.runtime.showCard(session.id, { type: 'card', id: 'end-1', reviewEnd: { reviewer: 'Astra', reviewerId: 'reviewer', rounds: 2, card: 'round-1', state: 'open' } });
      expect(await d.ok('reviewEnd.act', { sessionId: session.id, cardId: 'end-1', action: 'close' })).toMatchObject({ reviewEnd: { state: 'closed' } });
      expect(await d.ok('reviewEnd.act', { sessionId: session.id, cardId: 'end-1', action: 'reopen' })).toMatchObject({ reviewEnd: { state: 'open' } });
      const turns = d.fakes[agent].turns.length;
      // f2 was dismissed, so asking for f1 leaves nothing to decide: the card leaves by itself there (Matt, 2026-11-28).
      expect(await d.ok('reviewEnd.act', { sessionId: session.id, cardId: 'end-1', action: 'fix', findingIds: ['f1'] })).toMatchObject({ reviewEnd: { state: 'closed' } });
      await d.settle();
      expect(d.fakes[agent].turns.length).toBe(turns + 1);
    });

    it('puts the card left when the review ended away once a fix is asked for, though a finding was not chosen (issue 138)', async () => {
      const d = await desk();
      const session = await d.start(agent);
      await d.settle();
      d.runtime.showCard(session.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
      d.runtime.showCard(session.id, { type: 'card', id: 'end-1', reviewEnd: { reviewer: 'Astra', reviewerId: 'reviewer', rounds: 2, card: 'round-1', state: 'open' } });
      const messages = () => d.runtime.overlay(session.id)!.messages;
      const turns = d.fakes[agent].turns.length;
      expect(await d.ok('reviewEnd.act', { sessionId: session.id, cardId: 'end-1', action: 'fix', findingIds: ['f1'] })).toMatchObject({ reviewEnd: { state: 'closed' } });
      expect(shownReviewEnd(messages())).toBeNull();
      // The one not chosen stays open on the round's card.
      expect(messages().find((m) => m.id === 'round-1')!.roundFindings!.findings.map((f) => [f.id, f.fixAsked ?? false, f.dismissed ?? false])).toEqual([['f1', true, false], ['f2', false, false]]);
      // The fix's turn runs and ends: the card stays gone.
      await d.settle();
      expect(d.fakes[agent].turns.length).toBe(turns + 1);
      expect(shownReviewEnd(messages())).toBeNull();
    });

    it('asks for several findings of a round card to be fixed in one message, with no review-end card (2026-11-29)', async () => {
      const d = await desk();
      const session = await d.start(agent);
      await d.settle();
      const findings = [...ROUND.findings, { id: 'f3', brief: 'A log line says too much.', priority: 'medium' as const, blocking: false, refs: [] }];
      d.runtime.showCard(session.id, { type: 'card', id: 'round-1', roundFindings: { ...ROUND, verdict: 'clean', findings } });
      const turns = d.fakes[agent].turns.length;
      // An unknown id, and a request naming its findings wrongly, send nothing.
      expect(await d.ask('findings.act', { sessionId: session.id, cardId: 'round-1', findingIds: ['f1', 'f9'], action: 'fix' })).toEqual({ ok: false, reason: 'That card has no such finding.' });
      expect(await d.ask('findings.act', { sessionId: session.id, cardId: 'round-1', findingIds: ['f1'], action: 'dismiss' })).toEqual({ ok: false, reason: 'Only a fix can name several findings: name one with findingId.' });
      // f2 dismissed: passed over; f1 and f3 go in one message.
      await d.ok('findings.act', { sessionId: session.id, cardId: 'round-1', findingId: 'f2', action: 'dismiss' });
      const answer = await d.ok('findings.act', { sessionId: session.id, cardId: 'round-1', findingIds: ['f1', 'f2', 'f3'], action: 'fix' });
      expect(answer.findings.map((f: { id: string; fixAsked?: boolean; dismissed?: boolean }) => [f.id, f.fixAsked ?? false, f.dismissed ?? false])).toEqual([['f1', true, false], ['f2', false, true], ['f3', true, false]]);
      await d.settle();
      expect(d.fakes[agent].turns.length).toBe(turns + 1);
      expect(d.fakes[agent].turns.at(-1)!.text).toContain("Please fix these 2 findings from Astra's review");
      // One alone, as before; and all already asked for is refused with the reason.
      expect(await d.ask('findings.act', { sessionId: session.id, cardId: 'round-1', findingIds: ['f1', 'f3'], action: 'fix' })).toEqual({ ok: false, reason: 'A fix was asked for already for each of those.' });
      await d.settle();
      expect(d.fakes[agent].turns.length).toBe(turns + 1);
    });
  });

  it('the action lists are the routes’ own', () => {
    expect(FINDING_ACTIONS).toEqual(['answer', 'fix', 'dismiss', 'restore', 'close']);
    expect(REVIEW_END_ACTIONS).toEqual(['fix', 'close', 'cancel', 'reopen']);
  });

  it('refuses every op on a sidebar, which a phone leaves out by its mark', async () => {
    const d = await desk();
    const repo = await d.runtime.registerProject(makeRepo(), 'repo');
    const main = await d.start('claude', 'Build it', repo.id);
    await d.settle();
    d.runtime.showCard(main.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
    const aside = await d.runtime.asides.open(main.id, { at: 'round-1', key: 'round-1/f1', subject: { name: 'Finding #1', summary: 'Drafts are deleted after a week.' } });
    const state = await d.ok('state.read');
    expect(state.sessions.find((s: Session & { aside?: unknown }) => s.id === aside.id)?.aside).toBeTruthy();
    for (const [op, args] of [
      ['session.read', {}],
      ['session.watch', {}],
      ['session.reply', { text: 'hi' }],
      ['session.stop', {}],
      ['session.seen', {}],
      ['findings.act', { cardId: 'round-1', findingId: 'f1', action: 'fix' }],
    ] as const) {
      expect(await d.ask(op, { sessionId: aside.id, ...args })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    }
    expect(await d.ask('pins.set', { kind: 'session', id: aside.id, pinned: true })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    expect(await d.ok('session.read', { sessionId: main.id })).toMatchObject({ sessionId: main.id });
  });

  it('a desktop of the account uses a sidebar as one here, and starts one; never pins or completes it (Matt, 2026-12-20)', async () => {
    // The asking device is a desktop by the keyring, not by anything it says.
    const d = await desk(() => ({ desk: { kindOf: (id: string) => (id === PHONE ? 'desktop' : null) } }));
    const repo = await d.runtime.registerProject(makeRepo(), 'repo');
    const main = await d.start('claude', 'Build it', repo.id);
    await d.settle();
    d.runtime.showCard(main.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
    const made = await d.ok('session.aside', { sessionId: main.id, at: 'round-1', key: 'round-1/f1', subject: { name: 'Finding #1', summary: 'Drafts are deleted after a week.' } });
    const aside = made.session as Session;
    expect(aside.aside).toMatchObject({ sessionId: main.id, key: 'round-1/f1', name: 'Finding #1' });
    // Asked again with the same key: the same one.
    expect((await d.ok('session.aside', { sessionId: main.id, at: 'round-1', key: 'round-1/f1' })).session.id).toBe(aside.id);
    expect(await d.ok('session.read', { sessionId: aside.id, last: 10 })).toMatchObject({ sessionId: aside.id });
    expect(await d.ok('session.watch', { sessionId: aside.id })).toEqual({ watching: true });
    d.fakes.claude.hold = true;
    expect(await d.ok('session.reply', { sessionId: aside.id, text: 'Is it right?' })).toMatchObject({ outcome: 'sent' });
    await until(async () => (await d.workspace.state()).sessions.find((s) => s.id === aside.id)?.state === 'running', 'its turn runs');
    expect(d.fakes.claude.turns.at(-1)!.text).toContain('Is it right?');
    expect(await d.ok('session.stop', { sessionId: aside.id })).toEqual({ stopped: true });
    d.fakes.claude.hold = false;
    await d.settle();
    expect(await d.ok('session.seen', { sessionId: aside.id })).toEqual({ seen: true });
    // It is in no list, so nothing arranges it.
    expect(await d.ask('pins.set', { kind: 'session', id: aside.id, pinned: true })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    expect(await d.ask('session.complete', { sessionId: aside.id, complete: true })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
  });

  it('a sidebar follows its parent’s project, where the parent landed: switched off mid-turn, its live output and requests stop', async () => {
    let off = false;
    let landed = '';
    const d = await desk(() => ({ desk: { kindOf: (id: string) => (id === PHONE ? 'desktop' : null) }, projectKeptOff: (id) => off && id === landed }));
    const repo = await d.runtime.registerProject(makeRepo(), 'repo');
    const other = await d.runtime.registerProject(makeRepo(), 'other');
    landed = other.id;
    const main = await d.start('claude', 'Build it', repo.id);
    await d.settle();
    d.runtime.showCard(main.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
    const aside = (await d.ok('session.aside', { sessionId: main.id, at: 'round-1' })).session as Session;
    // The parent's work landed in the other project; the sidebar's own row still names the first.
    await d.workspace.setLandedIn(main.id, other.id);
    expect((await d.workspace.state()).sessions.find((s) => s.id === aside.id)?.landedIn ?? null).toBeNull();
    expect(await d.ok('session.watch', { sessionId: aside.id })).toEqual({ watching: true });
    d.fakes.claude.hold = true;
    expect(await d.ok('session.reply', { sessionId: aside.id, text: 'Is it right?' })).toMatchObject({ outcome: 'sent' });
    await until(async () => (await d.workspace.state()).sessions.find((s) => s.id === aside.id)?.state === 'running', 'its turn runs');
    d.dispatcher.flush();
    // Switched off while it answers: nothing more of it leaves, though its own project is still shared.
    off = true;
    const before = d.pushes().length;
    const turn = d.fakes.claude.turns.at(-1)!;
    turn.emit({ type: 'message', id: 'secret', text: 'kept here', delta: 'kept here', done: true });
    d.fakes.claude.hold = false;
    turn.done();
    await d.settle();
    d.dispatcher.flush();
    await new Promise((r) => setTimeout(r, 50));
    expect(d.pushes().slice(before).filter((p) => p.body.sessionId === aside.id)).toEqual([]);
    expect(await d.ask('session.read', { sessionId: aside.id, last: 10 })).toMatchObject({ ok: false, reason: expect.stringMatching(/kept off/) });
    expect(await d.ask('session.reply', { sessionId: aside.id, text: 'more' })).toMatchObject({ ok: false, reason: expect.stringMatching(/kept off/) });
  });

  it('a phone is refused a sidebar held by another computer too, by the mark its head carries, and cannot start one', async () => {
    const d = await desk();
    const head = { id: 'remote-aside', runsOn: 'mini-1', title: 'Sidebar: Finding #1', agent: 'claude' as const, state: 'done' as const, note: '', project: null, repos: [], filing: 'hidden' as const, branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0, hostId: 'remote-main', aside: { sessionId: 'remote-main', at: 'm1', key: 'point:m1', summary: 'a point' } };
    await d.workspace.account.started({ id: 'mini-1', name: 'Mac mini' }, head);
    expect((await d.workspace.view()).sessions.some((s) => s.id === 'remote-aside' && s.aside)).toBe(true);
    for (const [op, args] of [['session.read', {}], ['session.reply', { text: 'hi' }], ['session.stop', {}], ['session.watch', {}]] as const) {
      expect(await d.ask(op, { sessionId: 'remote-aside', ...args })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    }
    expect(await d.ask('session.aside', { sessionId: 'remote-main', at: 'm1' })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
  });
});

const ROUND: RoundFindings = {
  reviewer: 'Astra',
  reviewerId: 'reviewer',
  round: 2,
  rounds: 2,
  verdict: 'findings',
  summary: 'Two things.',
  findings: [
    { id: 'f1', brief: 'Drafts are deleted after a week.', priority: 'high', blocking: true, refs: [], question: 'Should they be archived instead?' },
    { id: 'f2', brief: 'A name is unclear.', priority: 'low', blocking: false, refs: [] },
  ],
};

describe.each(SELECTABLE_AGENTS)('a new session from a blank page on a phone, on %s (A8, Matt 2026-11-24)', (agent) => {
  const remembered = (permission: string) => JSON.stringify({ remembered: { agent, projectId: null, byAgent: { [agent]: { model: 'm-desk', effort: '', fast: false, permission } } } });

  it('starts with the New session box\'s choices here, the typed message first', async () => {
    const d = await desk();
    await d.workspace.setUiState(remembered('auto'));
    const { sessionId } = await d.ok('session.start', { projectId: d.project.id, text: 'Fix the checkout' });
    const session = (await d.workspace.state()).sessions.find((s) => s.id === sessionId)!;
    expect(session.agent).toBe(agent);
    await quiet(() => d.fakes[agent].starts.length > 0, 'the session starts');
    expect(d.fakes[agent].starts[0]!.prompt).toContain('Fix the checkout');
    expect(d.fakes[agent].starts[0]!.options.permission).toBe('auto');
    await d.settle();
  });

  it('takes the agent and the mode the phone picked', async () => {
    const d = await desk();
    await d.workspace.setUiState(remembered('auto'));
    const { sessionId } = await d.ok('session.start', { projectId: d.project.id, agent, mode: 'ask', text: 'go' });
    await quiet(() => d.fakes[agent].starts.length > 0, 'the session starts');
    expect(d.fakes[agent].starts[0]!.options.permission).toBe('ask');
    expect((await d.workspace.state()).sessions.find((s) => s.id === sessionId)!.agent).toBe(agent);
    await d.settle();
  });

  it('takes a preset\'s agent and model', async () => {
    const d = await desk();
    await d.runtime.whoDoesWhat.set({ ...(await d.runtime.whoDoesWhat.current()), presets: [{ id: 'quick', name: 'Quick', agent, model: 'm-preset', effort: '', fast: false }] });
    const choices = await d.ok('session.startChoices');
    expect(choices).toMatchObject({ here: 'your Mac', allowed: true, agents: [...SELECTABLE_AGENTS], presets: [expect.objectContaining({ id: 'quick' })] });
    await d.ok('session.start', { projectId: d.project.id, presetId: 'quick', text: 'go' });
    await quiet(() => d.fakes[agent].starts.length > 0, 'the session starts');
    expect(d.fakes[agent].starts[0]!.options.model).toBe('m-preset');
    await d.settle();
  });

  it('never starts in Bypass, even when the desk\'s box would', async () => {
    const d = await desk();
    await d.workspace.setUiState(remembered('bypass'));
    expect((await d.ok('session.startChoices')).start.permission).not.toBe('bypass');
    expect(await d.ask('session.start', { projectId: d.project.id, mode: 'bypass', text: 'go' })).toEqual({ ok: false, reason: BYPASS_FROM_ELSEWHERE });
    await d.ok('session.start', { projectId: d.project.id, text: 'go' });
    await quiet(() => d.fakes[agent].starts.length > 0, 'the session starts');
    expect(d.fakes[agent].starts[0]!.options.permission).not.toBe('bypass');
    await d.settle();
  });
});

describe.each(SELECTABLE_AGENTS)('a provider and a model by name on a phone, on %s (Matt, 2026-11-25)', (agent) => {
  const listed: ModelOption[] = [
    { id: '', label: 'Default', description: 'Use the default model (currently Wren 3)', resolves: 'wren-3' },
    { id: 'wren-3', label: 'Wren 3', resolves: 'wren-3', efforts: ['low', 'high'], fast: true },
    { id: 'wren-2', label: 'Wren 2' },
    { id: 'kite-1', label: 'Kite 1', efforts: ['low'] },
  ];
  const remembered = (model: string) => JSON.stringify({ remembered: { agent, projectId: null, byAgent: { [agent]: { model, effort: 'high', fast: true, permission: 'auto' } } } });
  const withModels = async () => {
    const d = await desk();
    d.runtime.knownModels = async (a) => ({ models: a === agent ? listed : [{ id: '', label: 'Default' }], fromSdk: true });
    return d;
  };

  it('lists each connected provider with the desk\'s own menu rows, their efforts and fast mode, and the box\'s model as the default', async () => {
    const d = await withModels();
    await d.workspace.setUiState(remembered('wren-2'));
    const { providers, missing } = await d.ok('session.startChoices');
    expect(missing).toEqual([]);
    expect(providers.map((p: { agent: Agent }) => p.agent)).toEqual([...SELECTABLE_AGENTS]);
    expect(providers.find((p: { agent: Agent }) => p.agent === agent)).toEqual({
      agent,
      name: AGENT_LABEL[agent],
      models: [
        { id: 'wren-3', name: 'Wren 3', efforts: ['low', 'high'], fast: true },
        { id: 'kite-1', name: 'Kite 1', efforts: ['low'] },
        { id: 'wren-2', name: 'Wren 2', more: true },
      ],
      default: 'wren-2',
      also: [{ id: '', name: 'Default', resolves: 'wren-3' }],
      listed: true,
    });
  });

  it('starts on the model picked, with the box\'s effort and fast mode fitted to it', async () => {
    const d = await withModels();
    await d.workspace.setUiState(remembered('wren-3'));
    await d.ok('session.start', { projectId: d.project.id, agent, model: 'kite-1', text: 'go' });
    await quiet(() => d.fakes[agent].starts.length > 0, 'the session starts');
    const { options } = d.fakes[agent].starts[0]!;
    expect(options.model).toBe('kite-1');
    expect(options.effort ?? '').toBe('');
    expect(options.permission).toBe('auto');
    await d.settle();
  });

  it('starts the saved model as preselected, and Default when Default is picked, though they share the row', async () => {
    const d = await desk();
    const models: ModelOption[] = [{ id: '', label: 'Default', resolves: 'wren-3' }, { id: 'kite-1', label: 'Kite 1' }, { id: 'wren', label: 'Wren 3', resolves: 'wren-3', former: true }];
    d.runtime.knownModels = async (a) => ({ models: a === agent ? models : [{ id: '', label: 'Default' }], fromSdk: true });
    await d.workspace.setUiState(remembered('wren'));
    const { providers } = await d.ok('session.startChoices');
    const { saved, default: row } = providers.find((p: { agent: Agent }) => p.agent === agent);
    expect([saved, row]).toEqual(['wren', '']);
    // As preselected by a phone that reads `saved`, by one that knows only the menu, and Default picked by the user.
    for (const [model, picked, started] of [[saved, {}, 'wren'], [row, {}, 'wren'], [row, { modelPicked: true }, '']] as const) {
      const before = d.fakes[agent].starts.length;
      await d.ok('session.start', { projectId: d.project.id, agent, model, ...picked, text: 'go' });
      await quiet(() => d.fakes[agent].starts.length > before, 'the session starts');
      expect(d.fakes[agent].starts.at(-1)!.options.model ?? '').toBe(started);
      await d.settle();
    }
  });

  it('refuses a model the agent does not offer here, and an agent that cannot start', async () => {
    const d = await withModels();
    expect(await d.ask('session.start', { projectId: d.project.id, agent, model: 'nope-9', text: 'go' })).toEqual({ ok: false, reason: notAModel(agent, 'your Mac') });
    d.runtime.agentAvailability = async () => ({ available: SELECTABLE_AGENTS.filter((a) => a !== agent), notes: { [agent]: `${AGENT_LABEL[agent]} is not signed in.` }, signIn: [] });
    const { providers, missing } = await d.ok('session.startChoices');
    expect(providers.map((p: { agent: Agent }) => p.agent)).not.toContain(agent);
    expect(missing).toEqual([{ agent, name: AGENT_LABEL[agent], reason: `${AGENT_LABEL[agent]} is not signed in.` }]);
    expect(await d.ask('session.start', { projectId: d.project.id, agent, model: 'wren-3', text: 'go' })).toEqual({ ok: false, reason: `${AGENT_LABEL[agent]} is not signed in.` });
    expect((await d.workspace.state()).sessions).toEqual([]);
  });

  it('refuses a model without its agent, and a preset with one', async () => {
    const d = await withModels();
    expect(await d.ask('session.start', { projectId: d.project.id, model: 'wren-3', text: 'go' })).toEqual({ ok: false, reason: MODEL_WITHOUT_AGENT });
    expect(await d.ask('session.start', { projectId: d.project.id, presetId: 'quick', agent, model: 'wren-3', text: 'go' })).toEqual({ ok: false, reason: 'Give a preset or an agent, not both.' });
  });
});

describe('a new session from a phone is refused, with the reason', () => {
  it('while this computer\'s switch is off, and says so in its choices', async () => {
    const d = await desk();
    await d.runtime.remoteStarts.setAllowed(false);
    expect(await d.ok('session.startChoices')).toMatchObject({ allowed: false, refusal: remoteStartsOff('your Mac') });
    expect(await d.ask('session.start', { projectId: d.project.id, text: 'go' })).toEqual({ ok: false, reason: remoteStartsOff('your Mac') });
    expect((await d.workspace.state()).sessions).toEqual([]);
  });

  it('for a preset no longer here, or a project that is not', async () => {
    const d = await desk();
    expect(await d.ask('session.start', { projectId: d.project.id, presetId: 'gone', text: 'go' })).toEqual({ ok: false, reason: noSuchPreset('your Mac') });
    expect(await d.ask('session.start', { projectId: 'nope', text: 'go' })).toMatchObject({ ok: false, reason: expect.any(String) });
    expect((await d.workspace.state()).sessions).toEqual([]);
  });
});

describe('a design card answered from a phone (issue 145)', () => {
  /** A host session with a design card about its designer, as Kestrel raises one when a Design part ends. */
  async function designCard(shots = true) {
    const d = await desk();
    const host = await d.start('claude', 'Make the checkout');
    const designer = await d.start('codex', 'Draw the checkout');
    await d.settle();
    const result = {
      designerId: designer.id,
      title: 'Draw the checkout',
      agent: 'codex',
      designer: 'Astra',
      model: 'gpt-6.2-astra',
      starterId: host.id,
      shots: shots ? [{ name: 'checkout-light.png', sessionId: designer.id, kind: 'raw', ref: 'checkout-light.png' }] : [],
      live: null,
      spend: { pass: 1234, total: 1234 },
    };
    const card = (await d.runtime.suggestions.raise(host.id, designer.id, { kind: DESIGN_KIND, ...result }))!;
    return { ...d, host, designer, card };
  }

  it('Looks right: the card is answered and the session that started the design is told', async () => {
    const d = await designCard();
    expect(await d.ok('suggestion.answer', { sessionId: d.host.id, suggestionId: d.card.id, button: 'approve' })).toMatchObject({ suggestion: { state: 'answered', answer: 'approve' } });
    await d.settle();
    expect(d.fakes.claude.turns.at(-1)!.text).toContain('answered “Looks right”: build on it.');
  });

  it('Send back with a note: the note reaches the designer verbatim, after Kestrel’s sentence', async () => {
    const d = await designCard();
    expect(await d.ask('suggestion.answer', { sessionId: d.host.id, suggestionId: d.card.id, button: 'return' })).toEqual({ ok: false, reason: 'Say what should change: a design is sent back with a note.' });
    expect(await d.ok('suggestion.answer', { sessionId: d.host.id, suggestionId: d.card.id, button: 'return', text: 'Calmer, please.' })).toMatchObject({ suggestion: { state: 'answered', answer: 'return' } });
    await d.settle();
    expect(d.fakes.codex.turns.at(-1)!.text).toBe(`${REDRAW_TEXT}\n\nCalmer, please.`);
  });

  it('Talk to the designer: answers with the designer’s session to open, and leaves the card open', async () => {
    const d = await designCard();
    expect(await d.ok('suggestion.answer', { sessionId: d.host.id, suggestionId: d.card.id, button: 'talk' })).toMatchObject({ suggestion: { state: 'open', opens: d.designer.id } });
  });

  it('refuses Looks right on a card that could show nothing, and a relayed reply', async () => {
    const d = await designCard(false);
    expect(await d.ask('suggestion.answer', { sessionId: d.host.id, suggestionId: d.card.id, button: 'approve' })).toMatchObject({ ok: false, reason: expect.stringContaining('cannot be signed off from this card') });
    expect(await d.ask('session.reply', { sessionId: d.designer.id, text: 'x', relay: true })).toMatchObject({ ok: false });
    expect(await d.ask('session.reply', { sessionId: d.designer.id, text: 'x', relayId: 'r1' })).toMatchObject({ ok: false });
  });
});

it('a kept-off project and its local sessions stay out of phone state and direct reads', async () => {
  let shared = true;
  const d = await desk(() => ({ projectKeptOff: (projectId) => projectId !== null && !shared }));
  const session = await d.workspace.addSession({ id: 'private-session', title: 'Private session', agent: 'claude', startedIn: d.project.id });
  expect((await d.ok('state.read')).sessions.map((s: { id: string }) => s.id)).toContain(session.id);
  shared = false;
  const result = await d.ok('state.read');
  expect(result.projects).toEqual([]);
  expect(result.sessions).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(session.id);
  expect(await d.ask('session.read', { sessionId: session.id, last: 10 })).toMatchObject({ ok: false, reason: expect.stringMatching(/kept off/) });
});

describe('a Factory Card about a run kept off Kestrel Connect, raised in a shared conversation', () => {
  it('goes to another device withheld, live and when read, and nothing done to it from there is carried out', async () => {
    const hidden = 'p-private';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    await turnFactoriesOn(d.runtime);
    // The run is in a kept-off project; the conversation its card shows in is shared.
    const runs = d.runtime.workflows.runs;
    const realGet = runs.get.bind(runs);
    runs.get = (async (id: string) => (id === 'run-off' ? ({ id, project: hidden } as never) : realGet(id))) as typeof runs.get;
    d.fakes.claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'on it', delta: '', done: true });
    const session = await d.start('claude');
    await d.settle();
    await d.ok('session.watch', { sessionId: session.id });
    const secret = 'synthetic-target-7 would rotate 3 files';
    const card = await d.runtime.suggestions.raise(session.id, session.id, {
      kind: 'factory-card', v: 1, mode: 'decision', revision: `sha256:${'c'.repeat(64)}`, complete: true, runId: 'run-off', workflow: 'Ops', stage: 'authorize', stageName: 'Authorize', visit: 1, raise: 1,
      title: 'Plan', plan: { label: 'Plan', digest: `sha256:${'a'.repeat(64)}` }, expiresAt: null,
      decisions: [{ id: 'to:execute', label: 'Approve', role: 'approve', note: 'none', primary: true }], blocks: [{ type: 'text', text: secret }],
    });
    expect(card).not.toBeNull();
    d.dispatcher.flush();
    await until(() => d.pushes().some((p) => p.body.patch.messages?.some((m) => m.suggestion?.id === card!.id)), 'the card pushed');
    const pushed = JSON.stringify(d.pushes());
    expect(pushed).not.toContain(secret);
    expect(pushed).toContain('Kept off Kestrel Connect');
    const read = await d.ok('session.read', { sessionId: session.id });
    expect(JSON.stringify(read)).not.toContain(secret);
    for (const [op, args] of [['suggestion.answer', { button: 'to:execute', revision: `sha256:${'c'.repeat(64)}` }], ['suggestion.dismiss', {}]] as const) {
      expect(await d.ask(op, { sessionId: session.id, suggestionId: card!.id, ...args })).toEqual({ ok: false, reason: CARD_KEPT_OFF });
    }
    expect((await d.runtime.suggestions.cardsIn(session.id)).find((c) => c.id === card!.id)?.state).toBe('open');
  });

  // A composed card's title, summary and expiry are what a stage reported, as much as its blocks are.
  it.each(['decision', 'report'] as const)('withholds a composed %s card\'s title, summary, expiry and answered line too', async (mode) => {
    const hidden = 'p-private';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    await turnFactoriesOn(d.runtime);
    const runs = d.runtime.workflows.runs;
    const realGet = runs.get.bind(runs);
    runs.get = (async (id: string) => (id === 'run-off' ? ({ id, project: hidden } as never) : realGet(id))) as typeof runs.get;
    d.fakes.claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'on it', delta: '', done: true });
    const session = await d.start('claude');
    await d.settle();
    await d.ok('session.watch', { sessionId: session.id });
    const title = 'Breach on intranet-db-7';
    const summary = 'Incident 4411 at the payroll host';
    const card = await d.runtime.suggestions.raise(session.id, session.id, {
      kind: 'factory-card', v: 1, mode, revision: `sha256:${'e'.repeat(64)}`, complete: true, runId: 'run-off', workflow: 'Scan', stage: mode === 'decision' ? 'review' : 'scan', stageName: 'Review', visit: 1, raise: mode === 'decision' ? 1 : 0,
      title, summary, plan: null, expiresAt: '2099-03-04T05:06:07.000Z',
      decisions: mode === 'decision' ? [{ id: 'to:end', label: 'Dismiss', role: 'decline', note: 'optional' }] : [], blocks: [{ type: 'text', text: 'x' }],
    });
    d.dispatcher.flush();
    await until(() => d.pushes().some((p) => p.body.patch.messages?.some((m) => m.suggestion?.id === card!.id)), 'the card pushed');
    // A report card put away at the desk leaves a line that names its title.
    if (mode === 'report') {
      await d.runtime.suggestions.dismiss(session.id, card!.id);
      d.dispatcher.flush();
      await d.dispatcher.livePushed();
    }
    const seen = JSON.stringify([d.pushes(), await d.ok('session.read', { sessionId: session.id })]);
    for (const leak of [title, summary, '2099-03-04']) expect(seen).not.toContain(leak);
    expect(seen).toContain('Kept off Kestrel Connect');
  });
});

describe('live pushes with Factory Cards, in the order they were gathered', () => {
  it('a batch whose card lookup is slow is never sent after a newer one', async () => {
    const d = await desk(() => ({ projectKeptOff: () => false }));
    await turnFactoriesOn(d.runtime);
    // The first lookup of the card's run waits until released; later ones answer at once.
    let release: () => void = () => {};
    let calls = 0;
    const runs = d.runtime.workflows.runs;
    runs.get = (async (id: string) => {
      calls += 1;
      if (calls === 1) await new Promise<void>((r) => (release = r));
      return { id, project: d.project.id } as never;
    }) as typeof runs.get;
    d.fakes.claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'on it', delta: '', done: true });
    const session = await d.start('claude');
    await d.settle();
    await d.ok('session.watch', { sessionId: session.id });
    const card = await d.runtime.suggestions.raise(session.id, session.id, {
      kind: 'factory-card', v: 1, mode: 'report', revision: `sha256:${'d'.repeat(64)}`, complete: true, runId: 'run-slow', workflow: 'Ops', stage: 'inspect', stageName: 'Inspect', visit: 1, raise: 0,
      title: 'Plan', plan: null, expiresAt: null, decisions: [], blocks: [{ type: 'text', text: 'Two targets.' }],
    });
    d.dispatcher.flush();
    await until(() => calls === 1, 'the first lookup');
    // A newer batch: the card put away at the desk.
    await d.runtime.suggestions.dismiss(session.id, card!.id);
    d.dispatcher.flush();
    await new Promise((r) => setTimeout(r, 20));
    release();
    await d.dispatcher.livePushed();
    const states = d.pushes().flatMap((p) => p.body.patch.messages ?? []).filter((m) => m.suggestion?.id === card!.id).map((m) => m.suggestion!.state);
    expect(states[0]).toBe('open');
    expect(states.at(-1)).not.toBe('open');
  });
});

describe('the Scope of Work from a phone answers only what the phone may see (2026-12-17)', () => {
  it('answers every scope operation with the phone projection, never the raw book', async () => {
    let hidden = '';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    const away = await createProject(d.workspace, { name: 'Private' });
    hidden = away.id;
    const shown = await d.start('claude');
    const kept = await d.start('claude', 'go', away.id);
    await d.settle();
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    const long = 'L'.repeat(400) + 'TAIL';
    const part = (id: string, brief: string, title = `Part ${id}`) => ({ id, title, role: 'build', brief, project: 'Shop', at: 1 });
    await d.workspace.scopes.queue(shown.id, part('p1', long));
    await d.workspace.scopes.queue(shown.id, part('p2', `push with ${key}`, `Use ${key}`));
    await d.workspace.scopes.queue(shown.id, part('p3', 'plain'));
    await d.workspace.scopes.queue(kept.id, part('k1', 'Secret part brief', 'Secret part'));
    await d.workspace.scopes.outOfScope(shown.id, ['Parallel stages']);

    const state = (await d.ok('state.read')) as { scopes?: unknown };
    const answers = [
      await d.ok('scope.move', { sessionId: shown.id, part: 'p3', by: -1 }),
      await d.ok('scope.remove', { sessionId: shown.id, parts: ['p3'] }),
      await d.ok('scope.restore', { sessionId: shown.id, parts: ['p3'] }),
      await d.ok('scope.outOfScope', { sessionId: shown.id, lines: ['Parallel stages', 'Not this'], rev: outOfScopeRev(['Parallel stages']) }),
    ];
    for (const answer of answers) {
      const text = JSON.stringify(answer);
      expect(text).not.toContain(kept.id);
      expect(text).not.toContain('Secret part');
      expect(text).not.toContain(key);
      expect(text).not.toContain('TAIL');
      expect(text).not.toContain('"project"');
      expect(answer.scopes).toHaveLength(1);
      expect(answer.scopes[0].sessionId).toBe(shown.id);
      const p1 = answer.scopes[0].queued.find((q: { id: string }) => q.id === 'p1');
      expect(p1.brief.length).toBeLessThanOrEqual(280);
    }
    expect(answers[1].removed).toEqual(['p3']);
    expect(answers[2].restored).toEqual(['p3']);
    expect(answers[3].lines).toEqual(['Parallel stages', 'Not this']);
    // The state's own scopes are the same projection, kept-off and key-shaped text left out alike.
    expect(JSON.stringify(state.scopes)).not.toContain(key);
    expect(JSON.stringify(state.scopes)).not.toContain(kept.id);
    const after = (await d.ok('state.read')) as { scopes?: unknown };
    expect(answers[3].scopes).toEqual(after.scopes);
  });
});

describe('a phone never saves an out-of-scope edit made from lines that have changed since (2026-12-17)', () => {
  it('refuses a stale edit, keeps the line added at the desk meanwhile, and takes the edit made again from the lines as they are', async () => {
    const d = await desk();
    const lead = await d.start('claude');
    await d.settle();
    const book = d.workspace.scopes;
    await book.outOfScope(lead.id, ['A', 'B']);
    const read = (await d.ok('state.read')) as { scopes: { outOfScope: string[]; outOfScopeRev: string }[] };
    const opened = read.scopes[0]!;
    expect(opened.outOfScope).toEqual(['A', 'B']);
    // While the phone's editor is open, a line is added at the desk.
    await scopeAction(book, lead.id, 'out-of-scope', { lines: ['A', 'B', 'Added at the desk'], from: ['A', 'B'] });
    const stale = await d.ask('scope.outOfScope', { sessionId: lead.id, lines: ['A'], rev: opened.outOfScopeRev });
    expect(stale).toMatchObject({ ok: false, reason: OUT_OF_SCOPE_STALE });
    expect((await book.scope(lead.id)).outOfScope).toEqual(['A', 'B', 'Added at the desk']);
    // An edit with no mark at all is refused before it reaches the book: it cannot say what it was made from.
    expect(await d.ask('scope.outOfScope', { sessionId: lead.id, lines: ['A'] })).toMatchObject({ ok: false });
    expect((await book.scope(lead.id)).outOfScope).toEqual(['A', 'B', 'Added at the desk']);
    const again = (await d.ok('state.read')) as { scopes: { outOfScopeRev: string }[] };
    await d.ok('scope.outOfScope', { sessionId: lead.id, lines: ['A', 'Added at the desk'], rev: again.scopes[0]!.outOfScopeRev });
    expect((await book.scope(lead.id)).outOfScope).toEqual(['A', 'Added at the desk']);
    // Two lists a short checksum took for one (review, 2026-12-17): opened on the first, replaced at the desk by the second.
    await book.outOfScope(lead.id, ['Exclude item 1bj6wqb']);
    const first = ((await d.ok('state.read')) as { scopes: { outOfScopeRev: string }[] }).scopes[0]!.outOfScopeRev;
    await book.outOfScope(lead.id, ['Exclude item 13bpjkp']);
    expect(await d.ask('scope.outOfScope', { sessionId: lead.id, lines: ['From the phone'], rev: first })).toMatchObject({ ok: false, reason: OUT_OF_SCOPE_STALE });
    expect((await book.scope(lead.id)).outOfScope).toEqual(['Exclude item 13bpjkp']);
  });

  it('marks only the lines the phone is shown: a withheld line changing does not make its edit stale', async () => {
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    expect(outOfScopeRev(['A', `Hidden ${key}`, 'B'])).toBe(outOfScopeRev(['A', 'B']));
    expect(outOfScopeRev(['A', 'B'])).not.toBe(outOfScopeRev(['B', 'A']));
    expect(outOfScopeRev(['A', 'B'])).not.toBe(outOfScopeRev(['A', 'B', 'C']));
    expect(outOfScopeRev(['Exclude item 1bj6wqb'])).not.toBe(outOfScopeRev(['Exclude item 13bpjkp']));
  });
});

describe('a Scope of Work card leaves this computer with nothing of a key shape (review, 2026-12-17)', () => {
  const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
  it.each([false, true])('withholds a key-shaped title or line, live and when read (sharing checked: %s)', async (sharing) => {
    const d = await desk(() => (sharing ? { projectKeptOff: () => false } : {}));
    const lead = await d.start('claude');
    await d.settle();
    await d.ok('session.watch', { sessionId: lead.id });
    await d.workspace.scopes.queue(lead.id, { id: 'p1', title: 'Part p1', role: 'build', brief: 'plain', project: 'Shop', at: 1 });
    await d.workspace.scopes.queue(lead.id, { id: 'p2', title: `Use ${key}`, role: 'build', brief: 'plain', project: 'Shop', at: 2 });
    // A change from the window that names the key-shaped part and adds a key-shaped line: its card is drawn at the desk in full.
    await d.runtime.scopeReceipt(lead.id, async () => {
      await d.workspace.scopes.move(lead.id, 'p2', -1);
      await d.workspace.scopes.outOfScope(lead.id, [`Never ${key}`, 'Docs']);
    });
    const card = d.runtime.overlay(lead.id)?.messages.find((m) => m.scope)?.scope;
    expect(JSON.stringify(card)).toContain(key);
    d.dispatcher.flush();
    await until(() => d.pushes().some((p) => p.body.patch.messages?.some((m) => m.scope)), 'the card pushed');
    const pushed = JSON.stringify(d.pushes());
    expect(pushed).not.toContain(key);
    expect(pushed).toContain('moved-earlier');
    const read = await d.ok('session.read', { sessionId: lead.id });
    expect(JSON.stringify(read)).not.toContain(key);
    expect(read.messages.find((m: { scope?: unknown }) => m.scope).scope.changes).toEqual([
      { action: 'moved-earlier', subject: 'A part' }, { action: 'out-of-scope', subject: 'A line' }, { action: 'out-of-scope', subject: 'Docs' },
    ]);
    // A plain title whose row a phone does not see (its brief holds the key) is not named off this computer either.
    await d.runtime.scopeReceipt(lead.id, () => d.workspace.scopes.queue(lead.id, { id: 'p3', title: 'Deploy the edge', role: 'build', brief: `push with ${key}`, project: 'Shop', at: 3 }));
    expect(d.runtime.overlay(lead.id)?.messages.filter((m) => m.scope).at(-1)?.scope?.changes).toEqual([{ action: 'queued', subject: 'Deploy the edge', withheld: true }]);
    const again = await d.ok('session.read', { sessionId: lead.id });
    expect(JSON.stringify(again)).not.toContain('Deploy the edge');
    expect(again.messages.filter((m: { scope?: unknown }) => m.scope).at(-1).scope.changes).toEqual([{ action: 'queued', subject: 'A part' }]);
  });
});

describe('live batches keep their order while a Scope of Work card is checked (review, 2026-12-17)', () => {
  it('sends a later batch that needs no check only after an earlier one still being checked', async () => {
    const d = await desk();
    const lead = await d.start('claude');
    await d.settle();
    await d.ok('session.watch', { sessionId: lead.id });
    await d.workspace.scopes.queue(lead.id, { id: 'p1', title: 'Part p1', role: 'build', brief: 'plain', project: 'Shop', at: 1 });
    // The first batch carries a card, whose check waits on the workspace; that lookup is held.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const realState = d.workspace.state.bind(d.workspace);
    let first = true;
    d.workspace.state = (async () => {
      if (first) { first = false; await held; }
      return realState();
    }) as typeof d.workspace.state;
    const before = d.pushes().length;
    await d.runtime.scopeReceipt(lead.id, () => d.workspace.scopes.outOfScope(lead.id, ['Card line']));
    d.dispatcher.flush();
    d.runtime.notice(lead.id, 'A later line', 'info');
    d.dispatcher.flush();
    expect(d.pushes().length).toBe(before);
    release();
    await until(() => d.pushes().slice(before).some((p) => JSON.stringify(p).includes('A later line')), 'the later batch');
    const sent = d.pushes().slice(before).map((p) => JSON.stringify(p));
    const card = sent.findIndex((p) => p.includes('Card line'));
    const later = sent.findIndex((p) => p.includes('A later line'));
    expect(card).toBeGreaterThanOrEqual(0);
    expect(card).toBeLessThan(later);
    d.workspace.state = realState;
  });
});

describe('a Scope of Work card in a shared conversation names no session kept off Kestrel Connect (review, 2026-12-17)', () => {
  it('withholds a part started into a kept-off project, live and when read, and names one shared', async () => {
    let hidden = '';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    const away = await createProject(d.workspace, { name: 'Private' });
    hidden = away.id;
    const lead = await d.start('claude');
    const shared = await d.workspace.addSession({ id: 'shared-child', title: 'Shared child part', agent: 'claude', startedIn: lead.startedIn });
    const kept = await d.workspace.addSession({ id: 'kept-child', title: 'Private child part', agent: 'claude', startedIn: away.id });
    await d.settle();
    await d.ok('session.watch', { sessionId: lead.id });
    // What a delegate call records for parts it started directly (delegation.ts, startHere).
    await d.runtime.scopeReceipt(lead.id, async () => recordScopeChanges(lead.id, [addedChange(shared.title, shared.id), addedChange(kept.title, kept.id)]));
    d.dispatcher.flush();
    await until(() => d.pushes().some((p) => p.body.patch.messages?.some((m) => m.scope)), 'the card pushed');
    const pushed = JSON.stringify(d.pushes());
    expect(pushed).not.toContain('Private child part');
    expect(pushed).not.toContain(kept.id);
    expect(pushed).toContain('Shared child part');
    const read = await d.ok('session.read', { sessionId: lead.id });
    expect(JSON.stringify(read)).not.toContain('Private child part');
    expect(read.messages.find((m: { scope?: unknown }) => m.scope).scope.changes).toEqual([
      { action: 'added', subject: 'Shared child part', session: shared.id }, { action: 'added', subject: 'A part' },
    ]);
  });
});

describe('a phone changes only the part of a Scope of Work it was shown (2026-12-17)', () => {
  const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
  const part = (id: string, brief = 'plain', title = `Part ${id}`) => ({ id, title, role: 'build', brief, project: 'Shop', at: 1 });

  it('keeps the out-of-scope lines it was not shown, in their places, while the window replaces the list', async () => {
    const d = await desk();
    const lead = await d.start('claude');
    await d.settle();
    const book = d.workspace.scopes;
    await book.outOfScope(lead.id, [`Hidden one ${key}`, 'A', `Hidden two ${key}`, 'B']);
    const answer = await d.ok('scope.outOfScope', { sessionId: lead.id, lines: ['B', 'A', 'C'], rev: outOfScopeRev(['A', 'B']) });
    expect((await book.scope(lead.id)).outOfScope).toEqual([`Hidden one ${key}`, 'B', 'A', `Hidden two ${key}`, 'C']);
    expect(answer.lines).toEqual(['B', 'A', 'C']);
    expect(JSON.stringify(answer)).not.toContain(key);
    // The answer carries the mark of the lines as they are now, for the next edit.
    expect(answer.scopes[0].outOfScopeRev).toBe(outOfScopeRev(['B', 'A', 'C']));
    await d.ok('scope.outOfScope', { sessionId: lead.id, lines: ['B', 'C'], rev: answer.scopes[0].outOfScopeRev });
    expect((await book.scope(lead.id)).outOfScope).toEqual([`Hidden one ${key}`, 'B', `Hidden two ${key}`, 'C']);
    // The window sees every line, so its route replaces the list, from the lines it began from, every one of them.
    const now = (await book.scope(lead.id)).outOfScope;
    await expect(scopeAction(book, lead.id, 'out-of-scope', { lines: ['Only this'] })).rejects.toThrow(/as from/);
    await expect(scopeAction(book, lead.id, 'out-of-scope', { lines: ['Only this'], from: ['B', 'C'] })).rejects.toThrow(OUT_OF_SCOPE_CHANGED);
    // Two lists whose 32-bit marks collide (review, 2026-12-17) are still two lists: compared line for line.
    await book.outOfScope(lead.id, ['Exclude item 13bpjkp']);
    await expect(scopeAction(book, lead.id, 'out-of-scope', { lines: ['Mine'], from: ['Exclude item 1bj6wqb'] })).rejects.toThrow(OUT_OF_SCOPE_CHANGED);
    expect((await book.scope(lead.id)).outOfScope).toEqual(['Exclude item 13bpjkp']);
    await book.outOfScope(lead.id, now);
    expect((await book.scope(lead.id)).outOfScope).toEqual(now);
    expect(await scopeAction(book, lead.id, 'out-of-scope', { lines: ['Only this'], from: now })).toEqual({ lines: ['Only this'] });
    expect((await book.scope(lead.id)).outOfScope).toEqual(['Only this']);
  });

  it('acts on a withheld row by its id, and touches nothing of a scope kept off Kestrel Connect', async () => {
    let hidden = '';
    const d = await desk(() => ({ projectKeptOff: (id) => id === hidden }));
    const away = await createProject(d.workspace, { name: 'Private' });
    hidden = away.id;
    const lead = await d.start('claude');
    const kept = await d.start('claude', 'go', away.id);
    await d.settle();
    const book = d.workspace.scopes;
    await book.queue(lead.id, part('p1'));
    await book.queue(lead.id, part('p2', `with ${key}`));
    await book.queue(lead.id, part('p3'));
    await book.queue(kept.id, part('k1'));
    await book.queue(kept.id, part('k2'));

    const moved = await d.ok('scope.move', { sessionId: lead.id, part: 'p2', by: -1 });
    expect((await book.scope(lead.id)).queued.map((p) => p.id)).toEqual(['p2', 'p1', 'p3']);
    expect(moved.scopes[0].queued.map((q: { id: string; title: string }) => [q.id, q.title])).toEqual([['p2', 'A queued part'], ['p1', 'Part p1'], ['p3', 'Part p3']]);
    // A drop moves a part as far as it was dragged (2026-12-17, pane.md).
    await d.ok('scope.move', { sessionId: lead.id, part: 'p3', by: -2 });
    expect((await book.scope(lead.id)).queued.map((p) => p.id)).toEqual(['p3', 'p2', 'p1']);
    await d.ok('scope.move', { sessionId: lead.id, part: 'p3', by: 2 });
    expect((await d.ok('scope.remove', { sessionId: lead.id, parts: ['p2'] })).removed).toEqual(['p2']);
    expect((await book.scope(lead.id)).queued.map((p) => p.id)).toEqual(['p1', 'p3']);
    expect((await d.ok('scope.restore', { sessionId: lead.id, parts: ['p2'] })).restored).toEqual(['p2']);

    for (const [op, args] of [
      ['scope.move', { sessionId: kept.id, part: 'k2', by: -1 }],
      ['scope.remove', { sessionId: kept.id, parts: ['k1'] }],
      ['scope.restore', { sessionId: kept.id, parts: ['k1'] }],
      ['scope.outOfScope', { sessionId: kept.id, lines: ['x'], rev: 'x' }],
    ] as const) expect((await d.ask(op, args)).ok).toBe(false);
    expect((await book.scope(kept.id)).queued.map((p) => p.id)).toEqual(['k1', 'k2']);
    expect((await book.scope(kept.id)).outOfScope).toEqual([]);
  });
});

describe('a phone reads the artifacts and answers a held script\'s card (Kestrel Artifacts, step 5)', () => {
  it('lists them in its state, read only, and is pushed the state again when one is saved', async () => {
    const d = await desk();
    expect(((await d.ok('state.read')) as { artifacts?: unknown }).artifacts).toBeUndefined();
    const statePushes = () => d.listPushes().filter((p) => p.body.type === 'state') as Envelope<Extract<ConnectPush, { type: 'state' }>>[];
    const before = statePushes().length;
    await d.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'reports/week-51.md', bytes: Buffer.from('# Week 51\n'), by: { kind: 'user' } });
    d.dispatcher.flush();
    await until(() => statePushes().length > before, 'a state push');
    expect((statePushes().at(-1)!.body.state.artifacts ?? []).map((a) => a.name)).toEqual(['reports/week-51.md']);
    const state = (await d.ok('state.read')) as { artifacts?: { name: string; scope: string; opens: string; by: string; version: number }[] };
    expect(state.artifacts).toEqual([expect.objectContaining({ name: 'reports/week-51.md', scope: 'Account', opens: 'markdown', by: 'You', version: 1 })]);
    // Read only in version 1: no operation saves, renames or removes one from a phone.
    expect(CONNECT_OP_NAMES.filter((op) => op.startsWith('artifact'))).toEqual([]);
  });

  it('answers "Use version N" on a held script\'s card as the desk does', async () => {
    const d = await desk();
    const session = await d.start('claude');
    await d.settle();
    const first = await d.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'smoke.sh', bytes: Buffer.from('echo one\n'), by: { kind: 'user' }, runnable: true });
    const saved = await d.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'smoke.sh', bytes: Buffer.from('echo two\n'), by: { kind: 'session', session: session.id, agent: 'Claude', title: 'Fix' }, keepCurrent: true });
    expect(saved.pending).toBe(true);
    await (d.runtime as unknown as { proposeHeldArtifact(s: string, r: unknown, v: unknown): Promise<void> }).proposeHeldArtifact(session.id, saved.record, saved.version);
    const card = openSuggestions(d.runtime.recordOf(session.id)!.messages).find((c) => c.kind === 'artifact-proposal')!;
    expect(card.buttons.map((b) => b.label)).toEqual(['Not now', 'Use version 2']);
    expect(((await d.ok('state.read')) as { artifacts: { awaiting?: number; version: number }[] }).artifacts[0]).toMatchObject({ version: 1, awaiting: 2 });
    const answered = await d.ok('suggestion.answer', { sessionId: session.id, suggestionId: card.id, button: card.buttons[1]!.id });
    expect(answered.suggestion).toMatchObject({ state: 'answered', line: 'smoke.sh · Version 2 approved for future runs' });
    const now = (await d.runtime.artifacts.get(first.record.id))!;
    expect(now.fields.current?.[1]).toBe(saved.version.id);
  });
});

describe('followups from a phone, as the window changes them (Matt, 2026-12-23)', () => {
  const KEY = `ghp_${'a1B2'.repeat(9)}`;
  /** A session whose reply offered a two-item checklist, on a desk with the page's routes and the followups running, as start-server.ts has them. */
  const offered = async (extra: Partial<ConnectDeps> = {}) => {
    const d = await desk((workspace, runtime) => ({ sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route, ...extra }));
    const lists = (d.runtime.followups = new FollowupsService({ book: d.workspace.followups, workspace: d.workspace, runtime: d.runtime }));
    lists.runs = d.runtime.followupRuns = new FollowupRuns(d.db, d.workspace, d.runtime, lists);
    const session = await d.start('claude');
    await d.settle();
    const turn = d.runtime.recordOf(session.id)!.messages.find((m) => m.author === 'you')!.id!;
    const offer = (title: string, items: string[], on = session, at = turn) => d.runtime.updateFollowup(on, at, () => ({ title, items: items.map((text) => ({ text, checked: false })) }));
    await offer('Release', ['Merge the schema', 'Merge the server']);
    const id = followupId(session.id, turn);
    const page = async () => (await d.ok('session.read', { sessionId: session.id })).followups as PhoneFollowup[];
    const items = async () => (await lists.view()).rows.find((r) => r.id === id)!.items.map((i) => [i.text, i.checked]);
    const pushed = () => d.pushes().filter((p) => p.body.patch.followups);
    return { ...d, lists, session, turn, id, offer, page, items, pushed, change: { sessionId: session.id, turn } };
  };
  const OUTLINE = [['Merge the schema', 0], ['Merge the server', 0]];

  it('checks and unchecks an item, and the page has the account\'s copy while the message keeps the one offered', async () => {
    const d = await offered();
    expect(await d.page()).toMatchObject([{ id: d.id, turn: d.turn, sessionId: d.session.id, title: 'Release', items: [{ text: 'Merge the schema', checked: false }, { checked: false }] }]);
    const answer = await d.ok('session.followupItem', { ...d.change, item: 1, checked: true, outline: OUTLINE });
    expect(answer.followup).toMatchObject({ id: d.id, items: [{ checked: false }, { checked: true }] });
    expect(answer.followup).not.toHaveProperty('sessionTitle');
    const read = await d.ok('session.read', { sessionId: d.session.id });
    expect(read.followups).toEqual([answer.followup]);
    expect(read.messages.find((m: ChatMessage) => m.followup).followup.items.map((i: { checked: boolean }) => i.checked)).toEqual([false, false]);
    await d.ok('session.followupItem', { ...d.change, item: 1, checked: false, outline: OUTLINE });
    expect((await d.page())[0]!.items.map((i) => i.checked)).toEqual([false, false]);
    // An earlier page is history: the followups go with the end only.
    expect(await d.ok('session.read', { sessionId: d.session.id, before: read.messages.at(-1).id })).not.toHaveProperty('followups');
  });

  it('adds, rewords, checks and removes items in one saved edit made from the page', async () => {
    const d = await offered();
    const [row] = await d.page();
    const saved = await d.ok('session.followupItem', {
      ...d.change, original: { title: row!.title, items: row!.items },
      edit: { title: 'Release 2', description: 'Before Friday', items: [{ text: 'Merge the server now', checked: true }, { text: 'Tag it', depth: 1, checked: false }] },
      itemOrigins: [1, null],
    });
    expect(saved.followup).toMatchObject({ title: 'Release 2', description: 'Before Friday', items: [{ text: 'Merge the server now', checked: true }, { text: 'Tag it', depth: 1, checked: false }] });
    // From the new copy, a description is part of what the edit was made from.
    const [next] = await d.page();
    await d.ok('session.followupItem', { ...d.change, original: { title: next!.title, description: next!.description, items: next!.items }, edit: { title: next!.title, description: '', items: next!.items.slice(0, 1) }, itemOrigins: [0] });
    expect(await d.items()).toEqual([['Merge the server now', true]]);
    expect((await d.page())[0]).not.toHaveProperty('description');
  });

  it('refuses what the window is refused, in its words, and writes nothing', async () => {
    const d = await offered();
    const [row] = await d.page();
    const original = { title: row!.title, items: row!.items };
    await d.lists.patch(row!, { item: 0, checked: true }, false);
    await d.lists.patch(row!, { original: { title: original.title, items: (await d.page())[0]!.items }, edit: { title: 'Launch day', items: (await d.page())[0]!.items }, itemOrigins: [0, 1] }, false);
    const edit = { title: 'Release day', items: [{ text: 'Only this', checked: false }] };
    expect(await d.ask('session.followupItem', { ...d.change, original, edit, itemOrigins: [0] })).toEqual({ ok: false, reason: expect.stringContaining('The title was changed while you were editing it.') });
    expect(await d.ask('session.followupItem', { ...d.change, item: 1, checked: true, outline: [['Merge the server', 0]] })).toEqual({ ok: false, reason: 'The checklist changed. Try again on the updated item.' });
    expect(await d.ask('session.followupItem', { ...d.change, turn: 'nope', item: 0, checked: true, outline: OUTLINE })).toEqual({ ok: false, reason: 'Followup not found.' });
    const now = (await d.page())[0]!;
    expect(await d.ask('session.followupItem', { ...d.change, original: { title: now.title, items: now.items }, edit: { title: 'Release', items: [{ text: 'x'.repeat(501), checked: false }] }, itemOrigins: [0] })).toMatchObject({ ok: false, reason: expect.stringMatching(/1–500 characters/) });
    expect(await d.items()).toEqual([['Merge the schema', true], ['Merge the server', false]]);
  });

  it('shows a phone no checklist with a key in it, and saves none', async () => {
    const d = await offered();
    const [row] = await d.page();
    const refused = await d.ask('session.followupItem', { ...d.change, original: { title: row!.title, items: row!.items }, edit: { title: 'Release', items: [{ text: `Use ${KEY}`, checked: false }] }, itemOrigins: [null] });
    expect(refused).toEqual({ ok: false, reason: FOLLOWUP_EDIT_HOLDS_KEY });
    await d.ok('session.watch', { sessionId: d.session.id });
    await d.lists.patch(row!, { original: { title: row!.title, items: row!.items }, edit: { title: 'Release', items: [{ text: `Use ${KEY}`, checked: false }] }, itemOrigins: [null] }, false);
    await until(() => { d.dispatcher.flush(); return d.pushed().length > 0; }, 'the followup leaving the phone');
    expect(d.pushed().at(-1)!.body.patch.followups).toEqual([]);
    expect(await d.page()).toEqual([]);
    expect(await d.ask('session.followupItem', { ...d.change, item: 0, checked: true, outline: [[`Use ${KEY}`, 0]] })).toEqual({ ok: false, reason: FOLLOWUP_STAYS });
    expect(await d.ask('followups.run', { id: d.id })).toEqual({ ok: false, reason: FOLLOWUP_STAYS });
    expect(await d.ask('followups.undoCompletion', { id: d.id, token: 't' })).toEqual({ ok: false, reason: FOLLOWUP_STAYS });
    expect(JSON.stringify(d.sent)).not.toContain(KEY);
  });

  it('leaves out of the conversation a checklist offered with a key in it, on the page and live', async () => {
    const d = await offered();
    const other = await d.start('codex');
    await d.settle();
    const at = d.runtime.recordOf(other.id)!.messages.find((m) => m.author === 'you')!.id!;
    await d.ok('session.watch', { sessionId: other.id });
    await d.offer('Deploy', [`Use ${KEY}`], other, at);
    await until(() => { d.dispatcher.flush(); return d.pushes().some((p) => p.body.patch.messages?.some((m) => m.id === at)); }, 'the message pushed');
    const page = await d.ok('session.read', { sessionId: other.id });
    expect(page.messages.find((m: ChatMessage) => m.id === at)).toMatchObject({ author: 'you' });
    expect(page.messages.find((m: ChatMessage) => m.id === at)).not.toHaveProperty('followup');
    expect(JSON.stringify([page, d.sent])).not.toContain(KEY);
    // Here it is as it was offered.
    expect(JSON.stringify(d.runtime.recordOf(other.id)!.messages)).toContain(KEY);
  });

  it('keeps sending the followups of a session archived while it is watched', async () => {
    const d = await offered({ projectKeptOff: () => false });
    const [row] = await d.page();
    await d.ok('session.watch', { sessionId: d.session.id });
    await d.workspace.setArchived('session', d.session.id, true);
    const last = () => d.pushed().at(-1)?.body.patch.followups?.[0];
    const flushed = async () => { d.dispatcher.flush(); await d.dispatcher.livePushed(); };
    await until(async () => { await flushed(); return last()?.archived === true; }, 'the archived followup pushed');
    await d.lists.patch(row!, { item: 0, checked: true }, false);
    await until(async () => { await flushed(); return last()?.items[0]!.checked === true; }, 'the check pushed');
  });

  it('pushes a watched session\'s followups to the phone when they change anywhere, once, and not another session\'s', async () => {
    const d = await offered();
    const other = await d.start('codex');
    await d.settle();
    const otherTurn = d.runtime.recordOf(other.id)!.messages.find((m) => m.author === 'you')!.id!;
    const [row] = await d.page();
    await d.ok('session.watch', { sessionId: d.session.id });
    // As the window or another computer's record changes the book: not through this dispatcher.
    await d.lists.patch(row!, { item: 0, checked: true }, false);
    await until(() => { d.dispatcher.flush(); return d.pushed().length > 0; }, 'the followups pushed');
    expect(d.pushed().map((p) => [p.to, p.body.sessionId, p.body.patch.followups!.map((f) => f.items.map((i) => i.checked))])).toEqual([[PHONE, d.session.id, [[true, false]]]]);
    await d.offer('Other', ['Elsewhere'], other, otherTurn);
    await quiet(async () => (await d.lists.view()).rows.length === 2, 'the other list');
    d.dispatcher.flush();
    expect(d.pushed()).toHaveLength(1);
  });

  it('sends another desktop no followups on a live patch: it holds the account\'s book itself', async () => {
    const d = await offered({ desk: { kindOf: () => 'desktop' } });
    const [row] = (await d.lists.view()).rows;
    await d.ok('session.watch', { sessionId: d.session.id });
    await d.lists.patch(row!, { item: 0, checked: true }, false);
    await d.runtime.reply(d.session.id, 'again');
    await until(() => { d.dispatcher.flush(); return d.pushes().length > 0; }, 'a live patch');
    await d.settle();
    d.dispatcher.flush();
    expect(d.pushed()).toEqual([]);
  });

  it('touches nothing of a project kept off Kestrel Connect, nor a sidebar\'s', async () => {
    let off = false;
    const d = await offered({ projectKeptOff: () => off });
    const repo = await d.runtime.registerProject(makeRepo(), 'repo');
    const main = await d.start('claude', 'Build it', repo.id);
    await d.settle();
    d.runtime.showCard(main.id, { type: 'card', id: 'round-1', roundFindings: ROUND });
    const aside = await d.runtime.asides.open(main.id, { at: 'round-1', key: 'round-1/f1', subject: { name: 'Finding #1', summary: 'Drafts are deleted after a week.' } });
    const asked: [string, Record<string, unknown>][] = [['session.followupItem', { ...d.change, item: 0, checked: true, outline: OUTLINE }], ['followups.run', { id: d.id }], ['followups.undoCompletion', { id: d.id, token: 't' }]];
    expect(await d.ask('session.followupItem', { ...d.change, sessionId: aside.id, item: 0, checked: true, outline: OUTLINE })).toEqual({ ok: false, reason: ASIDE_REFUSAL });
    off = true;
    for (const [op, args] of asked) expect(await d.ask(op, args), op).toEqual({ ok: false, reason: op === 'session.followupItem' ? 'That session is kept off Kestrel Connect.' : FOLLOWUP_KEPT_OFF });
    expect(await d.items()).toEqual([['Merge the schema', false], ['Merge the server', false]]);
    expect((await d.lists.view()).rows[0]).not.toHaveProperty('runSessionId');
  });

  it('runs the list: one orchestrator, in Auto, answered again when asked again', async () => {
    const d = await offered();
    d.runtime.startReceiver = { mayStart: async () => undefined } as unknown as NonNullable<typeof d.runtime.startReceiver>;
    const started = await d.ok('followups.run', { id: d.id });
    expect(started).toEqual({ sessionId: expect.any(String) });
    expect(await d.ok('followups.run', { id: d.id, machine: null })).toEqual(started);
    const sessions = (await d.workspace.state()).sessions;
    expect(sessions).toHaveLength(2);
    expect(d.fakes.claude.starts.at(-1)!.options.permission).toBe('auto');
    expect((await d.page())[0]).toMatchObject({ runSessionId: started.sessionId });
    expect(await d.ask('followups.run', { id: 'gone' })).toEqual({ ok: false, reason: 'Restore this followup before running it.' });
  });

  it('starts nothing for a phone while this computer takes no starts from other devices, and writes nothing', async () => {
    const d = await offered();
    d.runtime.startReceiver = { mayStart: async () => { throw new Refused(remoteStartsOff('your Mac')); } } as unknown as NonNullable<typeof d.runtime.startReceiver>;
    expect(await d.ask('followups.run', { id: d.id })).toEqual({ ok: false, reason: remoteStartsOff('your Mac') });
    expect((await d.workspace.state()).sessions).toHaveLength(1);
    expect((await d.page())[0]).not.toHaveProperty('runSessionId');
    // The window's own Run list is not a start from another device.
    expect(await d.runtime.held.perform('followups.run', { id: d.id })).toEqual({ sessionId: expect.any(String) });
  });

  it('undoes an item an agent completed, once', async () => {
    const d = await offered();
    d.runtime.startReceiver = { mayStart: async () => undefined } as unknown as NonNullable<typeof d.runtime.startReceiver>;
    await d.ok('followups.run', { id: d.id });
    const row = (await d.lists.view()).rows[0]!;
    const key = row.items[0]!.launchKey!;
    await d.lists.patch(row, { launchKey: key, launchedSessionId: 'worker-1' });
    await d.lists.patch(row, { completion: { key, worker: 'worker-1', title: 'Schema part' } });
    const item = (await d.page())[0]!.items[0]!;
    expect(item).toMatchObject({ checked: true, agentCompletion: { title: 'Schema part' } });
    expect(await d.ok('followups.undoCompletion', { id: d.id, token: item.agentCompletion!.token })).toEqual({});
    expect((await d.page())[0]!.items[0]!.checked).toBe(false);
  });
});

describe('the message waiting above the reply box, from a phone (Matt, 2026-12-23)', () => {
  /** A session at work with two messages waiting. */
  const waiting = async () => {
    const d = await desk((workspace, runtime) => ({ sessionRoute: sessionRoutes({ workspace, runtime, details: { sources: detailsSources(true), sample: true } }).route }));
    d.fakes.claude.hold = true;
    const session = await d.start('claude');
    await until(() => d.fakes.claude.turns.length === 1, 'the first turn');
    for (const text of ['first note', 'second note']) await d.runtime.reply(session.id, text);
    const items = () => d.runtime.recordOf(session.id)!.queue.items;
    expect(items().map((i) => i.text)).toEqual(['first note', 'second note']);
    return { d, session, items };
  };

  it('removes one, by the id the page gave it', async () => {
    const { d, session, items } = await waiting();
    const { queue } = await d.ok('session.read', { sessionId: session.id });
    expect(await d.ok('queue.remove', { sessionId: session.id, messageId: queue.items[0].id })).toEqual({});
    expect(items().map((i) => i.text)).toEqual(['second note']);
    d.fakes.claude.turns.at(-1)!.done();
  });

  it('sends what waits after a stop, and refuses while the agent works, in the window\'s words', async () => {
    const { d, session, items } = await waiting();
    expect(await d.ask('queue.send', { sessionId: session.id })).toEqual({ ok: false, reason: 'The agent is still working. Queued messages go when this turn ends.' });
    await d.ok('session.stop', { sessionId: session.id });
    await d.settle();
    expect(items()).toHaveLength(2);
    d.fakes.claude.hold = false;
    expect(await d.ok('queue.send', { sessionId: session.id })).toEqual({});
    await d.settle();
    expect(items()).toEqual([]);
    expect(d.fakes.claude.turns.at(-1)!.text).toMatch(/first note[^]*second note/);
    expect(await d.ask('queue.send', { sessionId: session.id })).toEqual({ ok: false, reason: 'Nothing is queued.' });
  });

  it('takes back nothing another session queued: that stays between computers', async () => {
    const { d, session, items } = await waiting();
    expect(await d.ask('session.unqueue', { fromId: session.id, fromTitle: 'x', toId: session.id })).toEqual({ ok: false, reason: phoneRefusal('session.unqueue') });
    expect(items()).toHaveLength(2);
    d.fakes.claude.turns.at(-1)!.done();
  });
});
