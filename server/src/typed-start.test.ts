// Starting a waiting pull request workflow by words (`offer_pr_workflow` with `start`; runtime.ts
// `startOfferedByWords`, shared/typed-start.ts): only the user's latest words that reached the agent after that very
// card was offered, naming the workflow and asking plainly to start it, start it, once; and it completes as a start
// from another device would. Every case below reaches the tool call through the real reply path.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { PullRequestStore } from './pull-requests/store.ts';
import { SessionRuntime } from './runtime.ts';
import { asksToStart, startAskedIn } from './shared/typed-start.ts';
import { FakeAgents, type Turn, until, whenQuiet } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import { heldSource } from './connect/link/held.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

describe('what asks to start', () => {
  it('names the PR workflow and asks plainly; anything else, or anything that holds it back, does not', () => {
    for (const yes of ['Start the PR workflow', 'start PR workflow', 'Please begin the workflow.', 'Kick off the pull request workflow', 'go ahead with the PR', 'Yes, start the PR workflow now!', '  start   the  workflow  ']) expect(asksToStart(yes), yes).toBe(true);
    for (const no of ['Start the UI build', 'go ahead and start it', 'Never start the PR workflow', 'What is the status?', 'Wait for CI, then start the PR workflow', "Don't start the PR workflow yet", 'not yet', 'should I start the workflow?', 'start the PR workflow without review', 'Start the PR workflow later', 'stop',
      // A message that only contains the words is not the command (review, round 3).
      'Run the PR workflow tests', 'Update the PR workflow docs and start the UI build', 'The PR workflow will start automatically', 'start the PR workflow?', 'I will start the PR workflow myself']) expect(asksToStart(no), no).toBe(false);
  });

  it('is decided by the latest message: a later hold takes an earlier start back', () => {
    const said = (...texts: string[]) => texts.map((text) => ({ text, startable: 'card' }));
    expect(startAskedIn(said('Start the PR workflow'), 'card')).toBe(true);
    expect(startAskedIn(said('Start the PR workflow', 'Wait.'), 'card')).toBe(false);
    expect(startAskedIn(said('Wait.', 'Start the PR workflow'), 'card')).toBe(true);
    expect(startAskedIn([], 'card')).toBe(false);
  });

  it('counts only words sent while that very card was waiting', () => {
    expect(startAskedIn([{ text: 'Start the PR workflow' }], 'card'), 'sent before any card').toBe(false);
    expect(startAskedIn([{ text: 'Start the PR workflow', startable: 'older' }], 'card'), 'sent while another card waited').toBe(false);
  });
});

describe('a waiting workflow started by words, through the reply path', () => {
  it('starts only from the latest words since this card was offered that ask for it, once, under the remote guard', async () => {
    const workspace = new Workspace(memoryPersistence());
    const claude = new FakeAgents();
    claude.midTurn = 'accept';
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-typed-start-'))));
    const watch = runtime.watchRequestAttention(new PullRequestStore(() => 0));
    const answers: string[] = [];
    const ask = async (turn: Turn, args: Parameters<Turn['options']['tools']['offerPRWorkflow']>[0]) => {
      const result = await Promise.resolve(turn.options.tools.offerPRWorkflow(args)).catch((error: unknown) => ({ isError: true, text: String(error) }));
      answers.push(result.text);
    };
    /** Turn 1 offers the card and at once tries to start it on the words that asked for both; turn 8 waits for two messages typed into it. */
    claude.script = async (turn) => {
      if (turn.n === 1) await ask(turn, { title: 'Pricing', body: 'Explain pricing', base: 'main' });
      if (turn.n === 8) {
        await until(() => turn.midTurn.length === 2, 'the two messages typed into the turn');
        turn.pickUp();
      }
      await ask(turn, { start: true });
    };
    try {
      await runtime.completionPrefs.change({ prWorkflowSaved: { order: null } });
      const project = await runtime.registerProject(makeRepo(), 'app');
      const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Open a pull request and start the PR workflow' });
      const record = async () => (await workspace.prWorkflowRecords())[session.id];
      const answered = (n: number) => whenQuiet(() => answers.length === n && !runtime.recordOf(session.id)?.handle?.busy(), `answer ${n}`, workspace, claude);
      const refused = (n: number) => expect(answers[n - 1], JSON.stringify(answers)).toContain('Only the user starts the workflow');

      // The words that asked for the card came before it: the same turn cannot start it.
      await answered(2);
      expect(answers[0]).toContain('card shown');
      refused(2);
      expect(await record()).toMatchObject({ awaitingStart: true });

      // A question: nothing starts.
      await runtime.reply(session.id, 'What is the status?');
      await answered(3);
      refused(3);
      // A refusal of it, and another thing to start: nothing starts.
      await runtime.reply(session.id, 'Never start the PR workflow');
      await answered(4);
      refused(4);
      await runtime.reply(session.id, 'Start the UI build');
      await answered(5);
      refused(5);
      // Messages that hold the words without being the command (review, round 3): nothing starts.
      let n = 5;
      for (const words of ['Run the PR workflow tests', 'Update the PR workflow docs and start the UI build', 'The PR workflow will start automatically']) {
        await runtime.reply(session.id, words);
        await answered(++n);
        refused(n);
      }
      expect(await record()).toMatchObject({ awaitingStart: true });

      // "Start" then "Wait." typed into one turn: the later hold wins.
      const before = claude.turns.length;
      await runtime.reply(session.id, 'Look at the diff first');
      await until(() => claude.turns.length === before + 1, 'turn 8');
      expect(await runtime.reply(session.id, 'Start the PR workflow')).toBe('delivered');
      expect(await runtime.reply(session.id, 'Wait.')).toBe('delivered');
      await answered(9);
      refused(9);

      // A refused message, and the right words from another session, count for nothing.
      await expect(runtime.reply(session.id, '   ')).rejects.toThrow('Write a message first');
      await runtime.reply(session.id, 'Start the PR workflow', {}, { fromAgent: true });
      await answered(10);
      refused(10);
      expect(await record()).toMatchObject({ awaitingStart: true });

      // The user asks for it: it starts with the offered choices, guarded as a start from another device.
      await runtime.reply(session.id, 'Start the PR workflow');
      await answered(11);
      expect(answers[10]).toContain('Workflow started');
      expect(await record()).toMatchObject({ awaitingStart: false, choices: { order: 'skip' }, connectGuard: true });
    } finally {
      watch.stop();
      await runtime.shutdown();
    }
  });
});

describe('a command typed before the card, held in the queue', () => {
  it('never starts the card offered after it was sent, though it reaches the agent after the offer', async () => {
    const workspace = new Workspace(memoryPersistence());
    const claude = new FakeAgents();
    // The running turn cannot take a message: what the user types is queued for the next turn.
    claude.midTurn = 'refuse';
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-typed-start-'))));
    const watch = runtime.watchRequestAttention(new PullRequestStore(() => 0));
    const answers: string[] = [];
    let offerNow = false;
    claude.script = async (turn) => {
      const call = turn.n === 1
        ? (await until(() => offerNow, 'the command queued before the card'), turn.options.tools.offerPRWorkflow({ title: 'Pricing', body: 'Explain pricing', base: 'main' }))
        : turn.options.tools.offerPRWorkflow({ start: true });
      const result = await Promise.resolve(call).catch((error: unknown) => ({ isError: true, text: String(error) }));
      answers.push(result.text);
    };
    try {
      await runtime.completionPrefs.change({ prWorkflowSaved: { order: null } });
      const project = await runtime.registerProject(makeRepo(), 'app');
      const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Get this ready for review' });
      const record = async () => (await workspace.prWorkflowRecords())[session.id];
      const answered = (n: number) => whenQuiet(() => answers.length === n && !runtime.recordOf(session.id)?.handle?.busy(), `answer ${n}`, workspace, claude);
      await until(() => claude.turns.length === 1, 'turn 1 under way');
      // Typed while turn 1 runs, before any card exists: held in the queue.
      expect(await runtime.reply(session.id, 'Start the PR workflow')).toBe('queued');
      offerNow = true;
      // Turn 1 offers the card; the queued command then goes to the agent as turn 2, after the offer.
      await answered(2);
      expect(answers[0]).toContain('card shown');
      expect(claude.turns[1]!.text).toContain('Start the PR workflow');
      expect(answers[1], JSON.stringify(answers)).toContain('Only the user starts the workflow');
      expect(await record()).toMatchObject({ awaitingStart: true });
      // The same command typed now, with the card in front of the user, starts it.
      await runtime.reply(session.id, 'Start the PR workflow');
      await answered(3);
      expect(answers[2]).toContain('Workflow started');
      expect(await record()).toMatchObject({ awaitingStart: false, connectGuard: true });
    } finally {
      watch.stop();
      await runtime.shutdown();
    }
  });
});

describe('a command held by Kestrel Connect and delivered after the card was offered', () => {
  it('answers the session but never starts the card', async () => {
    const workspace = new Workspace(memoryPersistence());
    const claude = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-typed-start-'))));
    const watch = runtime.watchRequestAttention(new PullRequestStore(() => 0));
    const answers: string[] = [];
    claude.script = async (turn) => {
      const call = turn.n === 1
        ? turn.options.tools.offerPRWorkflow({ title: 'Pricing', body: 'Explain pricing', base: 'main' })
        : turn.options.tools.offerPRWorkflow({ start: true });
      const result = await Promise.resolve(call).catch((error: unknown) => ({ isError: true, text: String(error) }));
      answers.push(result.text);
    };
    try {
      await runtime.completionPrefs.change({ prWorkflowSaved: { order: null } });
      const project = await runtime.registerProject(makeRepo(), 'app');
      const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Get this ready for review' });
      const record = async () => (await workspace.prWorkflowRecords())[session.id];
      const answered = (n: number) => whenQuiet(() => answers.length === n && !runtime.recordOf(session.id)?.handle?.busy(), `answer ${n}`, workspace, claude);
      await answered(1);
      expect(answers[0]).toContain('card shown');
      // Sent from a phone or another desktop while this computer was away, before the card; Connect delivers it now,
      // through the same call its drain makes.
      await heldSource(workspace, runtime, {} as never).reply(session.id, 'Start the PR workflow', [], 'held-before-the-card');
      await answered(2);
      expect(claude.turns[1]!.text).toContain('Start the PR workflow');
      expect(answers[1], JSON.stringify(answers)).toContain('Only the user starts the workflow');
      expect(await record()).toMatchObject({ awaitingStart: true });
      // Typed live with the card showing, it starts.
      await runtime.reply(session.id, 'Start the PR workflow');
      await answered(3);
      expect(answers[2]).toContain('Workflow started');
    } finally {
      watch.stop();
      await runtime.shutdown();
    }
  });
});
