// The workflow repairing its own failures, through the real runner and store: only the host, the agent and the clock are
// stand-ins (docs/designs/pr-autopilot.md, "The workflow repairs itself").
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PullRequest, SessionState } from '@kestrel/agent-contract/core';
import type { AutopilotRecord, PRStep } from '@kestrel/agent-contract/reviews';
import type { Review } from '@kestrel/factories';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { CheckRefused, type HookPrint } from './step-failure.ts';
import { PRWorkflow, TOOK_OVER } from './workflow.ts';
import type { PRWorkflowRecord } from './pr-runs.ts';
import type { PublishHow } from './pr-actions.ts';

const HEAD = 'a'.repeat(40);
const hook: HookPrint = { path: '.git/hooks/pre-push', hash: 'b'.repeat(40) };
const refused = (commit = HEAD) => new CheckRefused('The pre-push hook refused the push: the diff is too large to scan', { by: 'hook', commit, hook }, 'the diff is too large to scan');
const timeout = () => Object.assign(new Error('Command failed'), { killed: true, cmd: 'glab mr create' });
const choices = { order: 'skip' as const, ci: false, merge: false, pipeline: false, complete: false };
const request = (more: Partial<PullRequest> = {}): PullRequest => ({ number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'open', checks: 'none', review: 'none', headBranch: 'change', ...more });

const open: PRWorkflow[] = [];
afterEach(async () => { for (const flow of open.splice(0)) await flow.stop(); });

async function setup(options: { publish?: (how?: PublishHow) => Promise<void>; flow?: Partial<PRWorkflowRecord>; agent?: boolean; review?: () => { review: Review | null; held: boolean; problem?: string } } = {}) {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const world = { now: 1_000_000, pr: undefined as PullRequest | undefined, opened: undefined as { number: number; host: 'github' } | undefined, held: false };
  const publish = vi.fn(async (_session: unknown, _form: unknown, _branch?: string, how?: PublishHow) => {
    await options.publish?.(how);
    world.pr = request();
    return { number: 17, host: 'github' as const };
  });
  const sent: { id: string; text: string }[] = [];
  const send = vi.fn(async (_session: unknown, text: string, id: string) => { sent.push({ id, text }); await workspace.setState('author', 'running', 'Working…'); });
  const autopilot = vi.fn(async (id: string, merge: boolean, watch: boolean, number: number) => {
    const runId = `run-${autopilot.mock.calls.length}`;
    await workspace.setAutopilot(id, { runId, number, merge, watch, watchMinutes: 60, roundMinutes: 60, rounds: 0, maxRounds: 3, handled: [] });
    return runId;
  });
  const resumeReview = vi.fn(async () => undefined);
  const make = () => {
    const flow = new PRWorkflow({
      workspace, publish, ready: vi.fn(async () => undefined), review: vi.fn(async () => ({ reviewerId: 'r2', reviewer: 'R', round: 1, rounds: 3, status: 'reviewing' as const })),
      reviewState: async () => options.review?.() ?? { review: null, held: false }, resumeReview,
      pullRequest: () => world.pr, requestOf: () => world.opened, autopilot, complete: vi.fn(async () => ({ changed: [], unpinned: [], askFollowup: false })),
      cancelOwned: vi.fn(async () => undefined), now: () => world.now,
      ...(options.agent === false ? {} : { repair: { send, busy: () => world.held, minutes: async () => 60 } }),
    });
    open.push(flow);
    return flow;
  };
  let flow = make();
  const settle = () => workspace.background.quiesce();
  const look = async (later = 0) => { world.now += later; flow.nudge(); await settle(); };
  const record = async () => (await workspace.prWorkflowRecords()).author!;
  const state = async (to: SessionState) => { await workspace.setState('author', to, ''); await look(); };
  await workspace.setPRWorkflow('author', { choices, index: 0, status: 'working', line: '', branch: 'change', form: { title: 'Change', base: 'main', body: '', draft: false }, ...options.flow });
  await look();
  return {
    workspace, world, publish, send, sent, autopilot, resumeReview, settle, look, record, state,
    flow: () => flow,
    /** The server stopped and started again on the same store. */
    restart: async () => { await flow.stop(); flow = make(); await look(); },
    turnOver: () => state('done'),
  };
}
const failing = (...errors: (Error | null)[]) => async () => { const error = errors.shift(); if (error) throw error; };

describe('a temporary problem', () => {
  it('is tried again by itself after its wait, and the card says how it went', async () => {
    const t = await setup({ publish: failing(timeout()) });
    expect(await t.record()).toMatchObject({ status: 'working', line: 'Trying again in 10 seconds: glab did not answer in time.' });
    await t.look(9_000);
    expect(t.publish).toHaveBeenCalledTimes(1);
    await t.look(1_000);
    expect(t.publish).toHaveBeenCalledTimes(2);
    // The second try is told what the first may have done already.
    expect(t.publish.mock.calls[1]![3]).toMatchObject({ again: { since: 1_000_000 } });
    expect(await t.record()).toMatchObject({ number: 17, index: 1, tried: [{ step: 'open', text: 'Fixed: glab did not answer in time.' }] });
    expect((await t.record()).repair).toBeUndefined();
    expect(t.send).not.toHaveBeenCalled();
  });

  it('keeps its wait over a restart', async () => {
    const t = await setup({ publish: failing(timeout()) });
    await t.restart();
    expect(t.publish).toHaveBeenCalledTimes(1);
    await t.look(10_000);
    expect((await t.record()).index).toBe(1);
  });
});

describe('a round of the agent', () => {
  it('is asked once, and the step runs again when its turn ends', async () => {
    const t = await setup({ publish: failing(new Error('fatal: something odd')) });
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.text).toContain('> fatal: something odd');
    expect((await t.record()).line).toContain('The agent is fixing this');
    await t.look();
    await t.state('attention');
    expect(t.publish).toHaveBeenCalledTimes(1);
    await t.turnOver();
    expect(t.publish).toHaveBeenCalledTimes(2);
    expect(t.sent).toHaveLength(1);
    expect(await t.record()).toMatchObject({ index: 1 });
  });

  it('waits for the session’s own turn, and for its message held in the queue', async () => {
    const t = await setup({ publish: failing(new Error('odd')) });
    t.world.held = true;
    await t.turnOver();
    expect(t.publish).toHaveBeenCalledTimes(1);
    t.world.held = false;
    await t.look();
    expect(t.publish).toHaveBeenCalledTimes(2);
  });

  it('counts as one when Kestrel restarts in the middle: the step runs again, and the message is not sent twice', async () => {
    const t = await setup({ publish: failing(new Error('odd'), new Error('odd'), new Error('odd')) });
    await t.workspace.setState('author', 'interrupted', '');
    await t.restart();
    expect(t.publish).toHaveBeenCalledTimes(2);
    expect(t.sent.map((s) => s.id).filter((id, i, all) => all.indexOf(id) === i)).toHaveLength(2);
    await t.workspace.setState('author', 'interrupted', '');
    await t.restart();
    // Two rounds were used: the user is asked, and no third is started.
    expect(t.sent).toHaveLength(2);
    expect((await t.record()).status).toBe('needs your input');
  });

  it('that takes too long is put to the user, once', async () => {
    const t = await setup({ publish: failing(new Error('odd')) });
    await t.look(60 * 60_000);
    expect(await t.record()).toMatchObject({ status: 'needs your input', line: expect.stringContaining('still working on this after 1 hour') });
    await t.turnOver();
    expect(t.publish).toHaveBeenCalledTimes(1);
  });

  it('that failed twice ends in one question, and Try again starts afresh', async () => {
    const t = await setup({ publish: failing(new Error('odd'), new Error('odd'), new Error('odd')) });
    await t.turnOver();
    await t.turnOver();
    const asked = await t.record();
    expect(asked).toMatchObject({ status: 'needs your input', line: expect.stringContaining('The agent looked into it twice') });
    expect(asked.repair!.question!.check).toBeUndefined();
    await t.look();
    expect(t.publish).toHaveBeenCalledTimes(3);
    await t.flow().resume('author', 0, undefined, asked.id);
    await t.settle();
    expect(await t.record()).toMatchObject({ index: 1 });
  });

  it('cannot be asked for: the user is, at once', async () => {
    const t = await setup({ publish: failing(new Error('odd')), agent: false });
    expect(await t.record()).toMatchObject({ status: 'needs your input', line: 'odd. Try again once it is solved?' });
  });
});

describe('a hook that refuses the push', () => {
  const asked = async () => {
    const skips: PublishHow[] = [];
    const t = await setup({ publish: async (how) => { if (how?.skip?.commit === HEAD) skips.push(how); else throw refused(); } });
    await t.turnOver();
    return { ...t, skips };
  };

  it('is looked into by the agent, then asked about once: nothing skips it before the answer', async () => {
    const t = await asked();
    expect(t.sent).toHaveLength(1);
    expect(t.publish.mock.calls[1]![3]).toMatchObject({ guard: hook });
    const question = (await t.record()).repair!.question!;
    expect(question.check).toMatchObject({ commit: HEAD, name: 'the pre-push hook' });
    await t.look(60_000);
    await t.look(60_000);
    expect(t.publish).toHaveBeenCalledTimes(2);
    expect(t.publish.mock.calls.some((call) => call[3]?.skip)).toBe(false);
    // A window is told the question, never what else the record holds.
    expect((await t.workspace.state()).sessions[0]!.prWorkflow!.repair).toEqual({ question });
  });

  it('is skipped by the user’s answer for that commit, one time', async () => {
    const t = await asked();
    const { id, repair } = await t.record();
    await t.flow().skipCheck('author', id, repair!.question!.check!.id, HEAD);
    await t.settle();
    expect(t.skips).toEqual([expect.objectContaining({ skip: { commit: HEAD, hook } })]);
    expect(await t.record()).toMatchObject({ index: 1 });
    expect((await t.record()).tried!.at(-1)!.text).toBe('Skipped the pre-push hook once for commit aaaaaaa, as you chose');
  });

  it('refuses an answer to another question, commit or workflow, and a second use of the same one', async () => {
    const t = await asked();
    const { id, repair } = await t.record();
    const check = repair!.question!.check!;
    for (const [flow, asks, commit] of [[id, 'other', HEAD], [id, check.id, 'c'.repeat(40)], ['other', check.id, HEAD], [undefined, check.id, HEAD]]) {
      await expect(t.flow().skipCheck('author', flow, asks, commit)).rejects.toThrow('This question has changed');
    }
    expect(t.publish).toHaveBeenCalledTimes(2);
    await t.flow().skipCheck('author', id, check.id, HEAD);
    await expect(t.flow().skipCheck('author', id, check.id, HEAD)).rejects.toThrow('This question has changed');
  });

  it('uses the choice up before the push, so a push that fails after it needs a new one', async () => {
    let skipped = 0;
    const stored: unknown[] = [];
    const t = await setup({ publish: async (how) => { if (how?.skip) { skipped++; stored.push((await t.record()).repair!.skip); throw timeout(); } throw refused(); } });
    await t.turnOver();
    const { id, repair } = await t.record();
    await t.flow().skipCheck('author', id, repair!.question!.check!.id, HEAD);
    await t.settle();
    expect(skipped).toBe(1);
    // Gone from the record while the push runs: a restart now could not use it again.
    expect(stored).toEqual([undefined]);
    await t.restart();
    await t.look(10_000);
    expect(skipped).toBe(1);
    expect((await t.record()).repair!.question!.check!.id).not.toBe(repair!.question!.check!.id);
  });
});

describe('the user, meanwhile', () => {
  it('writes to the session during a round: the repair stops and says so, until Try again', async () => {
    const t = await setup({ publish: failing(new Error('odd')) });
    await t.flow().tookOver('author');
    await t.turnOver();
    const record = await t.record();
    expect(record).toMatchObject({ status: 'needs your input', line: TOOK_OVER, repair: { question: { takenOver: true } } });
    expect(t.publish).toHaveBeenCalledTimes(1);
    await t.flow().resume('author', 0, undefined, record.id);
    await t.settle();
    expect(await t.record()).toMatchObject({ index: 1 });
  });

  it('cancels the workflow during a round: nothing runs again', async () => {
    const t = await setup({ publish: failing(new Error('odd')) });
    await t.flow().cancel('author', (await t.record()).id);
    await t.turnOver();
    await t.look(60 * 60_000);
    expect(t.publish).toHaveBeenCalledTimes(1);
    expect(await t.record()).toMatchObject({ cancelled: true });
    expect((await t.record()).repair).toBeUndefined();
  });

  it('opens the request by hand while the question waits: the workflow goes on with it', async () => {
    const t = await setup({ publish: failing(new Error('odd')), agent: false });
    t.world.opened = { number: 21, host: 'github' };
    await t.look();
    expect(await t.record()).toMatchObject({ number: 21, index: 1 });
    expect(t.publish).toHaveBeenCalledTimes(1);
  });

  it.each([['merged', { index: 3, status: 'working' }], ['closed', { status: 'failed', terminal: true, line: 'The pull request was closed.' }]] as const)('finds the request %s by hand during a repair', async (state, after) => {
    const t = await setup({ flow: { choices: { ...choices, ci: true, merge: true }, index: 1, number: 17, host: 'github', form: undefined, autopilotRun: 'old' } });
    t.world.pr = request();
    await t.workspace.setAutopilot('author', stoppedMerge('old', 'not allowed by the host'));
    await t.look();
    expect(t.sent).toHaveLength(1);
    t.world.pr = request({ state });
    await t.look();
    expect(await t.record()).toMatchObject(after);
    expect(t.autopilot).not.toHaveBeenCalled();
  });
});

const stoppedMerge = (runId: string, error: string): AutopilotRecord => ({ runId, number: 17, merge: true, watch: false, watchMinutes: 60, roundMinutes: 60, rounds: 0, maxRounds: 3, handled: [], stopped: { at: 1, why: `Autopilot could not merge: ${error}`, notify: false, kind: 'merge', error } });

describe('later steps', () => {
  it('a refused merge is a round, then Autopilot is started again for the same request', async () => {
    const t = await setup({ flow: { choices: { ...choices, ci: true, merge: true }, index: 2, number: 17, host: 'github', form: undefined, autopilotRun: 'old' } });
    t.world.pr = request();
    await t.workspace.setAutopilot('author', stoppedMerge('old', 'a required conversation is not resolved'));
    await t.look();
    expect(t.sent[0]!.text).toContain('> a required conversation is not resolved');
    await t.turnOver();
    expect(t.autopilot).toHaveBeenCalledWith('author', true, false, 17, expect.anything());
    expect(await t.record()).toMatchObject({ autopilotRun: 'run-1', status: 'working' });
    // The same refusal again and again ends with the user, however often Autopilot was started.
    for (let i = 1; i < 3; i++) {
      await t.workspace.setAutopilot('author', stoppedMerge(`run-${i}`, 'a required conversation is not resolved'));
      await t.look();
      await t.turnOver();
    }
    expect(await t.record()).toMatchObject({ status: 'needs your input' });
    expect(t.sent).toHaveLength(2);
  });

  it('a review a restart cut off goes on by itself', async () => {
    const review: Review = { reviewerId: 'r', reviewer: 'R', round: 1, rounds: 3, status: 'done', lastCard: 'card' } as Review;
    const t = await setup({ review: () => ({ review, held: false, problem: 'Kestrel restarted before the review finished.' }), flow: { choices: { ...choices, order: 'review' }, reviewerId: 'r' } });
    expect((await t.record()).line).toContain('Trying again in 10 seconds');
    await t.look(10_000);
    expect(t.resumeReview).toHaveBeenCalledTimes(1);
  });

  it('a review the user cancelled stays theirs', async () => {
    const review = { reviewerId: 'r', reviewer: 'R', round: 1, rounds: 3, status: 'done' } as Review;
    const t = await setup({ review: () => ({ review, held: false, problem: 'The review was cancelled.' }), flow: { choices: { ...choices, order: 'review' }, reviewerId: 'r' } });
    await t.look(60_000);
    expect(await t.record()).toMatchObject({ status: 'failed', line: 'The review was cancelled.' });
    expect(t.sent).toHaveLength(0);
  });
});

it('every step’s failure has a way on: none ends the workflow', async () => {
  const steps: PRStep[] = ['draft', 'open'];
  for (const step of steps) {
    const t = await setup({ publish: failing(new Error('odd')), flow: { choices: { ...choices, order: step === 'draft' ? 'draft' : 'skip' } } });
    expect((await t.record()).terminal).toBeUndefined();
    expect(t.sent).toHaveLength(1);
  }
});
