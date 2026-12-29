// The PR workflow scene (`pnpm demo --pr-workflow`, seed-pr-workflow.ts): workflows at each kind of step, read the way
// the card and the sidebar column read them.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PullRequestStore } from './pull-requests/store.ts';
import { SessionRuntime } from './runtime.ts';
import { expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { PR_WORKFLOW_FOLLOWUPS, seedPRWorkflow, seedPRWorkflowFollowups } from './seed-pr-workflow.ts';
import { FollowupsService } from './followups/service.ts';
import { childWorkflows, resumableStep, workflowStepStates, workflowViewRevision } from '@kestrel/agent-contract/reviews';
import { sanitize } from '@kestrel/agent-contract/sidebar';
import { workflowLive } from './pull-requests/workflow-records.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { Workspace } from './workspace.ts';

const critic = { id: 'critic', name: 'Critic', agent: 'codex' as const, model: 'm', effort: '', fast: false };

it('has one workflow asking, three under way at different steps, and one session with no request yet; the window opens on the one asking', async () => {
  const ws = new Workspace(memoryPersistence());
  await seedPRWorkflow(ws);
  const state = await ws.state();
  // The workflow each scene was made with: its session's first (two sessions run more than one, one per request).
  const of = (id: string) => state.sessions.find((s) => s.id === id)!.prWorkflows?.[0];
  expect(state.sessions.find((s) => s.id === 'working')!.prWorkflows!.map(flow => flow.number)).toEqual([408, 409, 411]);
  expect(of('asking')?.awaitingStart).toBe(true);
  const current = (id: string) => workflowStepStates(of(id)!).find((step) => step.state !== 'done')!;
  expect(current('working')).toMatchObject({ id: 'ci', state: 'working' });
  expect(current('needs-you')).toMatchObject({ id: 'ci', state: 'needs your input' });
  expect(current('pipeline')).toMatchObject({ id: 'pipeline', state: 'working' });
  expect(of('ready')).toBeUndefined();
  const childrenOf = (id: string) => childWorkflows(id, state.sessions, state.links, state.workstreams).map(child => child.id);
  expect(childrenOf('working')).toEqual(expect.arrayContaining(['needs-you', 'pipeline', 'previews']));
  expect(childrenOf('working').at(-1)).toBe('previews');
  expect(childrenOf('ready')).toEqual(expect.arrayContaining(['release', 'invoices']));
  expect(childrenOf('needs-you')).toEqual([]);
  const tabs = sanitize((JSON.parse((await ws.getUiState())!) as { tabs: unknown }).tabs);
  expect(tabs.tabs.find((t) => t.id === tabs.activeId)).toMatchObject({ kind: 'session', sessionId: 'asking' });
});

it('saves its followups as Bearings would, each in a project of the scene, with none left in the sidebar', async () => {
  const db = memoryPersistence();
  const ws = new Workspace(db);
  await seedPRWorkflow(ws);
  const followups = new FollowupsService({ book: ws.followups, workspace: ws, runtime: { onFollowup: () => () => undefined } });
  await seedPRWorkflowFollowups(followups);
  const view = await followups.view();
  // Saved within the same moment, so their order is not the point: each is there.
  expect(view.rows.map((row) => row.title).sort()).toEqual(PR_WORKFLOW_FOLLOWUPS.map((f) => f.title).sort());
  expect(view.rows.every((row) => ['app', 'api'].includes(row.projectId ?? ''))).toBe(true);
  expect(view.pinned).toBeNull();
});

it('remembers a skipped offer after reopening and can still start an offered workflow', async () => {
  const db = memoryPersistence();
  const ws = new Workspace(db);
  await seedPRWorkflow(ws);
  const runtime = new SessionRuntime(ws, {}, mkdtempSync(join(tmpdir(), 'kestrel-workflow-')));
  try {
    vi.spyOn(runtime.delegation, 'reviewerFor').mockResolvedValue({ reviewer: critic, reason: '' });
    const offered = (await ws.prWorkflowRecords()).asking!;
    await expect(runtime.skipLinkedPRWorkflow('asking', -1)).rejects.toThrow('no longer available');

    await runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, {});
    expect((await ws.prWorkflowRecords()).asking).toMatchObject({ awaitingStart: false, choices: offered.choices });

    await ws.setPRWorkflow('asking', offered);
    const prefs = await runtime.completionPrefs.prefs();
    await runtime.skipLinkedPRWorkflow('asking', offered.number);
    const reopened = new Workspace(db);
    expect((await reopened.state()).sessions.find(session => session.id === 'asking')?.prWorkflow).toBeUndefined();
    expect((await reopened.prWorkflowRecords()).asking).toMatchObject({ number: offered.number, host: offered.host, skipped: true, terminal: true });
    expect(await runtime.completionPrefs.prefs()).toEqual(prefs);
    await expect(runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, {})).rejects.toThrow('no longer available');
    await expect(runtime.restoreLinkedPROffer('asking', -1, offered.id)).rejects.toThrow('no longer available');
    await runtime.restoreLinkedPROffer('asking', offered.number, offered.id);
    const restored = (await ws.prWorkflowRecords()).asking!;
    expect(restored).toEqual({ ...offered, viewRevision: restored.viewRevision });
    expect(workflowViewRevision(restored)).toBeGreaterThan(workflowViewRevision(offered));
    await runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, {});
  } finally {
    await runtime.shutdown();
  }
});

it('saves only the parts whose Next time says to remember, and nothing on Skip', async () => {
  const ws = new Workspace(memoryPersistence());
  await seedPRWorkflow(ws);
  const runtime = new SessionRuntime(ws, {}, mkdtempSync(join(tmpdir(), 'kestrel-workflow-')));
  try {
    vi.spyOn(runtime.delegation, 'reviewerFor').mockResolvedValue({ reviewer: critic, reason: '' });
    const offered = (await ws.prWorkflowRecords()).asking!;
    const before = await runtime.completionPrefs.prefs();
    await runtime.skipLinkedPRWorkflow('asking', offered.number);
    expect(await runtime.completionPrefs.prefs()).toEqual(before);
    await runtime.restoreLinkedPROffer('asking', offered.number, offered.id);
    await expect(runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, { all: true })).rejects.toThrow('Next time');
    const choices = { ...offered.choices, order: 'review' as const, askBeforeFixing: true, ci: true, merge: true };
    await runtime.startLinkedPRWorkflow('asking', offered.number, choices, { route: false, findings: false, after: true });
    const prefs = await runtime.completionPrefs.prefs();
    expect(prefs.prWorkflowSaved).toEqual({ order: null, askBeforeFixing: null, after: { ci: true, merge: true, pipeline: choices.pipeline, complete: choices.complete } });
    // What was started with is where the asked parts begin next time.
    expect(prefs.lastPRWorkflow).toEqual(choices);
    expect(prefs.askBeforeFixing).toBe(true);
  } finally {
    await runtime.shutdown();
  }
});

it('switches a pending Skip offer to review after the previous review finished', async () => {
  const ws = new Workspace(memoryPersistence());
  const runtime = new SessionRuntime(ws, {}, mkdtempSync(join(tmpdir(), 'kestrel-workflow-')));
  try {
    await seedPRWorkflow(ws);
    vi.spyOn(runtime.delegation, 'reviewerFor').mockResolvedValue({ reviewer: critic, reason: '' });
    vi.spyOn(runtime.delegation, 'reviewOf').mockReturnValue({ reviewerId: 'previous', reviewer: 'Critic', round: 4, rounds: 4, status: 'done' });
    const original = (await ws.prWorkflowRecords()).asking!;
    const choices = { ...original.choices, order: 'review' as const };
    await ws.setPRWorkflow('ready', {
      choices: { ...choices, order: 'skip' }, index: 0, status: 'working', line: 'Choose how to open the pull request.', awaitingStart: true,
      canReview: false, form: { title: 'Pricing', body: '', base: 'main', draft: false }, branch: 'pricing',
    });
    const offer = (await ws.prWorkflowRecords()).ready!;
    await expect(runtime.startLinkedPRWorkflow('ready', undefined, choices, {}, 'stale')).rejects.toThrow('no longer available');
    vi.spyOn(runtime, 'reviewUnderWay').mockReturnValueOnce(true);
    await expect(runtime.startLinkedPRWorkflow('ready', undefined, choices, {}, offer.id)).rejects.toThrow('Finish the current review');
    await runtime.startLinkedPRWorkflow('ready', undefined, choices, {}, offer.id);
    const started = (await ws.prWorkflowRecords()).ready!;
    expect(started).toMatchObject({ awaitingStart: false, index: 0, line: 'Adversarial review', form: offer.form });
    expect(workflowStepStates(started).slice(0, 2)).toMatchObject([{ id: 'review', state: 'working' }, { id: 'open', state: 'queued' }]);
  } finally {
    await runtime.shutdown();
  }
});

it('says a workflow whose reviewer could not be started has stopped, and takes a new one once the user cancelled it and asked', { timeout: 30_000 }, async () => {
  const ws = new Workspace(memoryPersistence());
  const runtime = new SessionRuntime(ws, {}, mkdtempSync(join(tmpdir(), 'kestrel-workflow-')));
  const watch = runtime.watchRequestAttention(new PullRequestStore(() => 0));
  const offer = () => runtime['toolHost']('author').offerPRWorkflow({ title: 'Pricing', body: 'Explain pricing', base: 'main' });
  const record = async () => (await ws.prWorkflowRecords()).author!;
  try {
    vi.spyOn(runtime.delegation, 'reviewerFor').mockResolvedValue({ reviewer: critic, reason: '' });
    const start = vi.spyOn(runtime.delegation, 'startReview').mockRejectedValue(new Refused('The review could not start: no agent.'));
    vi.spyOn(runtime, 'reply').mockRejectedValue(new Error('its agent could not be started'));
    await ws.addSession({ id: 'author', agent: 'claude', title: 'Pricing', branch: 'pricing', startedIn: null, state: 'done' });
    await runtime.completionPrefs.change({ prWorkflowSaved: { order: 'review', askBeforeFixing: false, after: { ci: true, merge: false, pipeline: false, complete: false } } });
    await offer();
    await vi.waitFor(async () => expect((await record()).status).toBe('needs your input'), { timeout: 10_000 });
    expect(start).toHaveBeenCalled();
    const stopped = await record();
    expect(stopped.line).toContain('The review could not start');
    // On its card: Try again, and Cancel workflow.
    expect(resumableStep(stopped)).toBe('review');
    await expect(offer()).rejects.toThrow(/not running: it stopped and waits for the user.*could not start.*cancel/);
    await runtime.cancelPRWorkflow('author', stopped.id);
    await vi.waitFor(async () => expect(workflowLive(await record())).toBe(false), { timeout: 10_000 });
    await expect(offer()).rejects.toThrow('The user cancelled');
    vi.spyOn(runtime['records'], 'get').mockReturnValue({ settings: { permission: 'auto' }, messages: [{ author: 'you', sentAt: Date.now() + 1_000 }] } as never);
    await expect(offer()).resolves.toMatchObject({ text: expect.stringMatching(/started|card shown/) });
    expect((await record()).id).not.toBe(stopped.id);
  } finally {
    vi.restoreAllMocks();
    watch.stop();
    await runtime.shutdown();
  }
});

it('offers or automatically starts the agent-prepared request according to the saved choices', async () => {
  const db = memoryPersistence();
  const ws = new Workspace(db);
  const runtime = new SessionRuntime(ws, {}, mkdtempSync(join(tmpdir(), 'kestrel-workflow-')));
  const watch = runtime.watchRequestAttention(new PullRequestStore(() => 0));
  const form = { title: 'Pricing', body: 'Explain pricing', base: 'main' };
  const offer = (id: string) => runtime['toolHost'](id).offerPRWorkflow(form);
  try {
    await ws.addSession({ id: 'author', agent: 'claude', title: 'Pricing', branch: 'pricing', startedIn: null });
    await ws.addSession({ id: 'scratch', agent: 'claude', title: 'Scratch', startedIn: null });
    await expect(offer('scratch')).rejects.toThrow('unavailable');
    await ws.addSession({ id: 'guest', agent: 'claude', title: 'Guest', startedIn: null, branch: 'work', hostId: 'author' });
    await expect(offer('guest')).rejects.toThrow('unavailable');
    await ws.addSession({ id: 'review', title: 'Review', agent: 'claude', startedIn: null, branch: 'review', review: { key: 'gh:o/r#7', host: 'github', number: 7, sha: 'abc', url: 'https://github.com/o/r/pull/7' } });
    await expect(offer('review')).rejects.toThrow('unavailable');
    const permission = vi.spyOn(runtime, 'permissionOf').mockResolvedValueOnce('readonly');
    await expect(offer('author')).rejects.toThrow('unavailable');
    permission.mockRestore();
    await expect(runtime['toolHost']('author').offerPRWorkflow({ ...form, title: '' })).rejects.toThrow('title');
    const review = { order: 'review' as const, ci: true, merge: false, pipeline: false, complete: false };
    const after = { ci: true, merge: false, pipeline: false, complete: false };
    // A saved review with no reviewer able to run is not dropped quietly: the card says so and Start is the user's.
    await runtime.completionPrefs.change({ prWorkflowSaved: { order: 'review', askBeforeFixing: false, after } });
    await expect(offer('author')).resolves.toMatchObject({ text: expect.stringContaining('card shown') });
    const pending = (await ws.prWorkflowRecords()).author!;
    expect(pending).toMatchObject({ awaitingStart: true, asked: [], canReview: false, choices: { order: 'skip' }, form, branch: 'pricing' });
    await expect(offer('author')).resolves.toMatchObject({ text: expect.stringContaining('already waiting') });
    await ws.setPRWorkflow('author', { ...pending, terminal: true });
    await runtime.completionPrefs.change({ prWorkflowSaved: { order: 'skip' } });
    await expect(offer('author')).resolves.toMatchObject({ text: expect.stringContaining('Workflow started') });
    expect((await ws.prWorkflowRecords()).author).toMatchObject({ awaitingStart: false, line: 'Open PR', index: 0 });
    await expect(offer('author')).rejects.toThrow('already running');
    // A session runs a workflow per request: the one running for this branch is the one to finish.
    const running = (await ws.prWorkflowRecords()).author!;
    await ws.setPRWorkflow('author', { ...running, index: 10, awaitingStart: false });
    await runtime.whoDoesWhat.set({ presets: [critic], roles: { review: 'critic', design: null, build: null }, instruction: '' });
    vi.spyOn(runtime.delegation, 'reviewerFor').mockResolvedValue({ reviewer: critic, reason: '' });
    await runtime.completionPrefs.change({ prWorkflowSaved: { order: 'review' } });
    await expect(offer('author')).resolves.toMatchObject({ text: expect.stringContaining('Workflow started') });
    const reviewing = (await ws.prWorkflowRecords()).author!;
    expect(reviewing).toMatchObject({ choices: review, awaitingStart: false, line: 'Adversarial review' });
    await ws.setPRWorkflow('author', { ...reviewing, terminal: true });
    vi.spyOn(runtime, 'reviewUnderWay').mockReturnValue(true);
    await offer('author');
    expect((await ws.prWorkflowRecords()).author).toMatchObject({ canReview: false, awaitingStart: true, choices: { order: 'skip' } });
  } finally {
    watch.stop();
    await runtime.shutdown();
  }
});

it('publishes a workflow’s reviewer identity in the workspace view', async () => {
  const ws = new Workspace(memoryPersistence());
  await seedPRWorkflow(ws);
  const flow = (await ws.prWorkflowRecords()).asking!;
  await ws.setPRWorkflow('asking', { ...flow, reviewerId: 'owned-reviewer' });
  expect((await ws.state()).sessions.find(s => s.id === 'asking')?.prWorkflow?.reviewerId).toBe('owned-reviewer');
  expect((await ws.state()).sessions.find(s => s.id === 'working')?.prWorkflow?.reviewerId).toBeUndefined();
});
