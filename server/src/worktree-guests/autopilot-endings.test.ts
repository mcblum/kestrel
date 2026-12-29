// Autopilot and the review of a pull request: cancelled, stopped, restarted or merged elsewhere, and the ticks kept.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { until } from '../test-agent.ts';
import { headCommit } from '../git.ts';
import { ready } from '@kestrel/agent-contract/core';
import { guestSessions, link, failing, withAutopilot, quiet } from './guests-test-support.ts';

guestSessions();

describe('a pull request the agent opened itself', () => {
  describe('with Autopilot', () => {
    it('cancels a workflow’s running repair and preserves unrelated queued work', async () => {
      const { claude, runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const pilot = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      claude.hold = true;
      await runtime.reply(session.id, 'Repair the checks', {}, { autopilot: true, autopilotRun: pilot.runId });
      const live = runtime.recordOf(session.id)!;
      expect(live.autopilotTurn).toBe(pilot.runId);
      live.queue = { held: false, items: [
        { id: 'owned', text: 'Repair again', fromAgent: true, autopilotRun: pilot.runId },
        { id: 'unrelated', text: 'Keep this message' },
      ] };
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false },
        index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      // Answered before the turn has ended; what it owned is stopped right after.
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'its work to be handed back');
      expect(runtime.isRunning(session.id)).toBe(false);
      expect(live.queue.items.map(item => item.id)).toEqual(['unrelated']);
      expect((await workspace.autopilot(session.id))?.stopped?.why).toContain('workflow was cancelled');
      expect((await workspace.prWorkflowRecords())[session.id]).toMatchObject({ cancelled: true });
    });

    it('keeps a pending PR workflow when a review offer from before the workflow is dismissed', async () => {
      const { runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      await workspace.setPRWorkflow(session.id, {
        id: 'pending-workflow', existing: 'open', number: 12, host: 'github', awaitingStart: true,
        choices: { order: 'review', ci: true, merge: false, pipeline: false, complete: false },
        index: 1, status: 'working', line: 'Choose how to run this workflow.',
      });
      expect((await runtime.suggestions.dismiss(session.id, card.id)).state).toBe('dismissed');
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.prWorkflow).toMatchObject({
        id: 'pending-workflow', awaitingStart: true,
      });
    });

    it('closes the open findings once their commit is merged elsewhere, and keeps them when the user restores them', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One remaining issue.', findings: [{ brief: 'Fix edge case', priority: 'high', blocking: true }] });
      };
      const worktree = (await workspace.state()).sessions.find(s => s.id === session.id)!.worktreePath!;
      const before = await headCommit(worktree);
      execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'The reviewed work'], { cwd: worktree });
      const reviewed = await headCommit(worktree);
      await workspace.reviewRounds.set(1);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const row = async () => (await workspace.state()).sessions.find(s => s.id === session.id)!;
      expect((await row()).openCards?.reviews).toHaveLength(1);
      const shown = end()!;
      expect(runtime.overlay(session.id)!.messages.find(m => m.id === shown.end.card)?.roundFindings?.reviewed).toBe(reviewed);
      const merged = (number: number, headSha: string) => ({ ...failing(), number, headSha, state: 'merged' as const, mergedAt: Date.now() + 1000 });
      // An earlier request of the session's is merged, without the reviewed commit: the findings still stand.
      await store.get(session.id, 'k12', async () => ready({ host: 'github' as const, pullRequests: [merged(11, before)] }), true);
      await runtime.watchRequestAttention(store, false, undefined, false).look();
      expect(end()?.id).toBe(shown.id);
      await store.get(session.id, 'k12', async () => ready({ host: 'github' as const, pullRequests: [merged(12, reviewed), merged(11, before)] }), true);
      await quiet(() => !end(), 'the merge to close the card');
      expect((await row()).openCards?.reviews).toBeUndefined();
      expect((await row()).state).toBe('done');
      await runtime.reviewEnds.act(session.id, shown.id, 'reopen');
      await quiet(async () => ((await row()).openCards?.reviews?.length ?? 0) === 1, 'the card to come back');
      await runtime.watchRequestAttention(store, false, undefined, false).look();
      expect(end()?.id).toBe(shown.id);
    });

    it('keeps the commit of each round only when the checkout stood still while it was read', async () => {
      const { codex, runtime, workspace, session, card } = await withAutopilot();
      const worktree = (await workspace.state()).sessions.find(s => s.id === session.id)!.worktreePath!;
      const commit = (message: string) => execFileSync('git', ['commit', '-q', '--allow-empty', '-m', message], { cwd: worktree });
      codex.script = async (turn) => {
        if (turn.n === 1) commit('Made while the first round was read');
        if (turn.n === 2) {
          writeFileSync(join(worktree, 'a.txt'), 'Read by the reviewer, then put back');
          execFileSync('git', ['checkout', '--', 'a.txt'], { cwd: worktree });
        }
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', ...(turn.n === 1
          ? { findings: [{ brief: 'Fix edge case', priority: 'high', blocking: true }] }
          : { earlier: [{ id: 'f1', status: 'open', note: 'Still there.' }] }) });
      };
      await workspace.reviewRounds.set(3);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await quiet(() => !!shownReviewEnd(runtime.overlay(session.id)?.messages), 'the decision card');
      const rounds = runtime.overlay(session.id)!.messages.flatMap(m => m.roundFindings ? [m.roundFindings] : []);
      expect(rounds.map(r => [r.round, r.reviewed])).toEqual([[1, undefined], [2, undefined], [3, await headCommit(worktree)]]);
    });

    it('closes the findings decision and keeps the PR workflow at review without releasing an automatic merge', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One remaining issue.', findings: [{ brief: 'Fix edge case', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(1);
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      runtime.watchRequestAttention(store);
      await workspace.setPRWorkflow(session.id, {
        choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false },
        reviewerId: end()!.end.reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.reviewEnds.act(session.id, end()!.id, 'cancel');
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'passing', readiness: 'ready' }] }), true);
      await runtime.autopilot!.look();
      expect((await workspace.autopilot(session.id))?.stopped?.why).toBe('The review was cancelled.');
      await quiet(async () => (await workspace.state()).sessions.find(s => s.id === session.id)?.prWorkflow?.line === 'The review was cancelled.', 'the workflow to offer a review retry');
      expect((await workspace.prWorkflowRecords())[session.id]).toMatchObject({ index: 0, status: 'failed' });
      expect(end()).toBeNull();
    });

    it('retires verification when its request merges without publishing an open findings card', async () => {
      const { codex, runtime, workspace, session, card } = await withAutopilot();
      let release!: () => void;
      const reading = new Promise<void>(resolve => { release = resolve; });
      codex.script = () => reading;
      try {
        await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
        await until(() => codex.turns.length > 0, 'the reviewer to start');
        const active = runtime.recordOf(session.id)!.review!;
        active.verification = { request: 12, head: 'updated-commit', ids: [] };
        const show = vi.spyOn(runtime, 'showCard');
        await workspace.recordRequests(session.id, [{ ...link, number: 13, state: 'merged' }]);
        expect((await runtime.snapshot(session.id))?.activeReview?.verifyingHead).toBe('updated-commit');
        await workspace.recordRequests(session.id, [{ ...link, number: 12, state: 'merged' }]);
        await until(() => runtime.overlay(session.id)!.messages.some(m => m.reviewEnd?.problem === 'The pull request was merged.'), 'the merge receipt');
        expect((await runtime.snapshot(session.id))?.activeReview).toBeNull();
        expect(show.mock.calls.flatMap(([, card]) => card.reviewEnd ? [card.reviewEnd.state] : [])).toEqual(['closed']);
        expect((await workspace.autopilot(session.id))?.stopped?.why).not.toBe('The user stopped the review.');
      } finally { release(); }
    });

    it('stops a running review from its author’s card and leaves automatic merge off', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      let release!: () => void;
      const reading = new Promise<void>(resolve => { release = resolve; });
      codex.script = () => reading;
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await until(() => !!runtime.delegation.reviewOf(session.id), 'the review to start');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      try {
        expect((await runtime.snapshot(session.id))?.activeReview?.reviewerId).toBe(reviewerId);
        await expect(runtime.delegation.stopReview(session.id, 'older-review')).rejects.toThrow('ended');
        const live = runtime.recordOf(session.id)!;
        live.queue = { held: true, items: [
          { id: 'review-response', text: 'Review-owned work', fromAgent: true, reviewRun: reviewerId },
          { id: 'unrelated', text: 'Unrelated user work' },
        ] };
        runtime.watchRequestAttention(store);
        await workspace.setPRWorkflow(session.id, {
          choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
          reviewerId, index: 0, status: 'working', line: 'Adversarial review',
        });
        await runtime.stopOwnReview(session.id, reviewerId);
        await until(async () => (await workspace.state()).sessions.find(s => s.id === session.id)?.prWorkflow?.status === 'failed', 'the stopped review to remain in the workflow');
        expect((await runtime.snapshot(session.id))?.activeReview).toBeNull();
        expect(live.queue.items.map(item => item.id)).toEqual(['unrelated']);
        expect(runtime.reviewUnderWay(session.id)).toBe(false);
        expect((await workspace.autopilot(session.id))?.stopped).toBeDefined();
        expect(runtime.overlay(session.id)?.messages.find(m => m.reviewEnd)?.reviewEnd).toMatchObject({ state: 'closed', problem: 'The user stopped the review.' });
      } finally { release(); }
    });

    it('answers a stopped review once its end is saved, though the reviewer takes its time to stop', async () => {
      const { codex, runtime, session, card } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined);
      let stopped!: () => void;
      const slow = new Promise<void>(resolve => { stopped = resolve; });
      codex.onStop = () => slow;
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot']);
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      try {
        await runtime.stopOwnReview(session.id, reviewerId);
        expect(runtime.delegation.reviewOf(session.id)?.status).toBe('done');
        expect(runtime.isRunning(reviewerId)).toBe(true);
      } finally { stopped(); }
      await until(() => !runtime.isRunning(reviewerId), 'the reviewer to stop');
    });

    it('starts no review, and no further round, for a workflow that was cancelled', async () => {
      const { claude, codex, runtime, workspace, session, card } = await withAutopilot();
      const sessions = async () => (await workspace.state()).sessions.length;
      const before = await sessions();
      // Cancelled before anything is made, while the reviewer's row is made, or while its agent is prepared: the look
      // that says so is the first, the second and the last.
      for (const last of [1, 2, 3]) {
        let looks = 0;
        await expect(runtime.delegation.startReview(session.id, { workflow: true, wanted: async () => ++looks < last })).rejects.toThrow('cancelled before it started');
        expect(looks).toBeGreaterThanOrEqual(last);
        await runtime.idle(session.id);
        expect(await sessions()).toBe(before);
        expect(codex.starts).toHaveLength(0);
        expect(runtime.delegation.reviewOf(session.id)).toBeNull();
      }
      let finish!: () => void;
      const reading = new Promise<void>(resolve => { finish = resolve; });
      codex.script = async (turn) => {
        await reading;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(3);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      await workspace.setPRWorkflow(session.id, {
        choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review', cancelled: true, cancellationPending: true,
      });
      const turns = claude.turns.length;
      finish();
      await quiet(() => runtime.overlay(session.id)!.messages.some(m => m.roundFindings), 'the round to be shown');
      await runtime.idle(session.id);
      expect(claude.turns).toHaveLength(turns); // the findings are not sent on
      expect(codex.turns).toHaveLength(1);
    });

    it('sends no further round to a reviewer when the workflow is cancelled while its checkout is read, and keeps what else was queued there', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(3);
      let release!: () => void;
      const reading = new Promise<void>((resolve) => (release = resolve));
      const before = runtime.delegation.beforePrompt.bind(runtime.delegation);
      let reads = 0;
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementation(async (id) => {
        const review = runtime.delegation.reviewOf(session.id);
        // While the author answers round one, another session's request is queued at the reviewer: round two would take it along.
        if (id === session.id && review) {
          runtime.recordOf(review.reviewerId)!.queue = { items: [{ id: 'other', text: 'Something else', fromAgent: true, from: { sessionId: session.id, title: 'Another', body: 'Something else', kind: 'work', askId: 'ask-1' } }], held: true };
        }
        if (runtime.recordOf(id)?.guest && ++reads === 2) await reading;
        return before(id);
      });
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => reads === 2, 'round two to read the checkout');
      const { reviewerId, round } = runtime.delegation.reviewOf(session.id)!;
      expect(round).toBe(2);
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      release();
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the clean-up');
      expect(codex.turns).toHaveLength(1);
      expect(runtime.isRunning(reviewerId)).toBe(false);
      expect((await workspace.state()).sessions.find((s) => s.id === reviewerId)).toMatchObject({ state: 'done' });
      expect(runtime.recordOf(reviewerId)!.queue.items.map((item) => item.id)).toEqual(['other']);
      expect(runtime.recordOf(reviewerId)).toMatchObject({ askers: [], asks: [] });
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', round: 2 });
      beforePrompt.mockRestore();
    });

    it.each(['the message itself', 'one queued before it'] as const)('sends no repair round cancelled on its way to the agent: %s', async (round) => {
      const { claude, runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const { runId } = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false }, index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      const turns = claude.turns.length;
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementationOnce(() => runtime.cancelPRWorkflow(session.id, 'owned-flow').then(() => undefined));
      if (round === 'the message itself') {
        await runtime.reply(session.id, 'Repair the checks', {}, { autopilot: true, autopilotRun: runId });
        expect(beforePrompt).toHaveBeenCalledOnce();
        expect(claude.turns).toHaveLength(turns);
        expect(runtime.isRunning(session.id)).toBe(false);
        expect((await workspace.state()).sessions.find((s) => s.id === session.id)).toMatchObject({ state: 'done' });
      } else {
        runtime.recordOf(session.id)!.queue = { items: [{ id: 'round', text: 'Repair the checks', fromAgent: true, autopilotRun: runId }], held: true };
        await runtime.reply(session.id, 'Say hello', {}, { fromAgent: true });
        expect(beforePrompt).toHaveBeenCalledTimes(2);
        expect(claude.turns).toHaveLength(turns + 1);
        expect(claude.turns.at(-1)!.text).toContain('Say hello');
        expect(claude.turns.at(-1)!.text).not.toContain('Repair the checks');
      }
      expect(runtime.recordOf(session.id)!.queue.items).toEqual([]);
      beforePrompt.mockRestore();
    });

    it('loses nothing when a round is cancelled while the agent is first started', async () => {
      const { claude, runtime, workspace, project, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const lead = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'The task', permission: 'auto', prepareOnly: true });
      const rec = runtime.recordOf(lead.id)!;
      const { runId } = await runtime.autopilot!.turnOn(lead.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      await workspace.setPRWorkflow(lead.id, {
        id: 'owned-flow', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false }, index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      rec.queue = { items: [{ id: 'round', text: 'Repair the checks', fromAgent: true, autopilotRun: runId }, { id: 'other', text: 'Something else', fromAgent: true }], held: true };
      const starts = claude.starts.length;
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementationOnce(() => runtime.cancelPRWorkflow(lead.id, 'owned-flow').then(() => undefined));
      await runtime.sendQueued(lead.id);
      await until(() => claude.starts.length === starts + 1, 'the agent to start');
      expect(beforePrompt).toHaveBeenCalled();
      expect(claude.turns.at(-1)!.text).toContain('The task');
      expect(claude.turns.at(-1)!.text).toContain('Something else');
      await runtime.idle(lead.id);
      await runtime.reply(lead.id, 'Carry on');
      expect(claude.turns.at(-1)!.text).toContain('Carry on');
      beforePrompt.mockRestore();
    });

    it('takes back a round queued behind the reviewer’s other work when the workflow is cancelled', async () => {
      const { claude, codex, runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
        if (turn.n === 2) await new Promise<void>(() => undefined);
      };
      await workspace.reviewRounds.set(3);
      let fixed!: () => void;
      const fixing = new Promise<void>((resolve) => (fixed = resolve));
      const turns = claude.turns.length;
      claude.script = async () => { if (claude.turns.length === turns + 1) await fixing; };
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => claude.turns.length === turns + 1, 'the author to have the findings');
      const { reviewerId } = runtime.delegation.reviewOf(session.id)!;
      await until(() => !runtime.isRunning(reviewerId), 'round one to be over');
      await runtime.reply(reviewerId, 'A question of my own');
      await until(() => codex.turns.length === 2, 'the reviewer to be busy');
      fixed();
      const reviewer = runtime.recordOf(reviewerId)!;
      await until(() => reviewer.queue.items.length === 1, 'round two to wait');
      expect(reviewer.queue.items[0]!.roundOf).toEqual({ authorId: session.id, round: 2 });
      const waiting = reviewer.queue.items;
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the clean-up');
      expect(reviewer.queue.items).toEqual([]);
      await until(() => !runtime.isRunning(reviewerId), 'the reviewer to be idle');
      await runtime.idle(reviewerId);
      // Even one the clean-up could not take back (stored before a restart, say) is not sent.
      reviewer.queue = { items: waiting, held: true };
      await runtime.reply(reviewerId, 'Another question');
      await until(() => codex.turns.length === 3, 'the reply');
      expect(codex.turns[2]!.text).toContain('Another question');
      expect(codex.turns[2]!.text).not.toContain(waiting[0]!.text);
    });

    it.each(['added', 'removed'] as const)('keeps to the queue as it is when a message is %s while a queued round is looked up', async (change) => {
      const { claude, runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const { runId } = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      const rec = runtime.recordOf(session.id)!;
      const other = { id: 'other', text: 'Something else', fromAgent: true as const };
      // One round is of a run that is over, so the queue is written once the rest is looked up.
      rec.queue = { held: true, items: [
        { id: 'round', text: 'Repair the checks', fromAgent: true, autopilotRun: runId },
        { id: 'over', text: 'An old round', fromAgent: true, autopilotRun: 'run-over' },
        ...(change === 'removed' ? [other] : []),
      ] };
      const lists = workspace.prWorkflowLists.bind(workspace);
      const lookup = vi.spyOn(workspace, 'prWorkflowLists').mockImplementationOnce(async () => {
        const answer = await lists();
        if (change === 'added') rec.queue = { ...rec.queue, items: [...rec.queue.items, other] };
        else await runtime.removeQueued(session.id, 'other');
        return answer;
      });
      const turns = claude.turns.length;
      await runtime.sendQueued(session.id);
      const { text } = claude.turns.at(-1)!;
      expect(claude.turns).toHaveLength(turns + 1);
      expect(text).toContain('Repair the checks');
      expect(text).not.toContain('An old round');
      expect(text.includes('Something else')).toBe(change === 'added');
      expect(rec.queue.items).toEqual([]);
      lookup.mockRestore();
    });

    it('keeps a message queued while a turn was on its way', async () => {
      const { claude, runtime, session } = await withAutopilot();
      const rec = runtime.recordOf(session.id)!;
      rec.queue = { held: true, items: [{ id: 'first', text: 'Do this', fromAgent: true }] };
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementationOnce(async () => {
        rec.queue = { ...rec.queue, items: [...rec.queue.items, { id: 'later', text: 'And this', fromAgent: true }] };
      });
      claude.hold = true;
      await runtime.sendQueued(session.id);
      expect(claude.turns.at(-1)!.text).toContain('Do this');
      expect(rec.queue).toMatchObject({ items: [{ id: 'later' }], held: false });
      beforePrompt.mockRestore();
    });

    it('tries again to stop a reviewer whose stop failed, and never a turn begun since', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      codex.script = () => new Promise<void>(() => undefined);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      let stops = 0;
      codex.onStop = () => { if (++stops === 1) throw new Error('The agent did not take it.'); };
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      await until(() => stops === 1, 'the first try');
      await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to be over');
      expect(runtime.isRunning(reviewerId)).toBe(true);
      expect((await workspace.prWorkflowRecords())[session.id]).toMatchObject({ cancellationPending: true, reviewerId });
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the second try');
      expect(stops).toBe(2);
      expect(runtime.isRunning(reviewerId)).toBe(false);
    });

    it('leaves a reviewer’s next turn alone when the one that would not stop has ended', async () => {
      const { codex, runtime, session, card } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      codex.onStop = () => { throw new Error('The agent did not take it.'); };
      await expect(runtime.delegation.stopReview(session.id, reviewerId, false)).rejects.toThrow('did not take it');
      codex.onStop = undefined;
      codex.turns[0]!.done();
      await until(() => !runtime.isRunning(reviewerId), 'that turn to end');
      await runtime.idle(reviewerId);
      await runtime.reply(reviewerId, 'Something else');
      await until(() => codex.turns.length === 2, 'the next turn');
      await runtime.delegation.stopLeftOver(reviewerId);
      expect(runtime.isRunning(reviewerId)).toBe(true);
      await runtime.stop(reviewerId);
    });

    it('keeps the Autopilot the user turned on while a cancelled workflow was still looking its request up', async () => {
      const { runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false }, awaitingStart: true,
        index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      let looked!: () => void;
      const answer = await store.current(session.id);
      const looking = vi.spyOn(store, 'current').mockImplementationOnce(() => new Promise((resolve) => { looked = () => resolve(answer); }));
      const starting = runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12, undefined, 'owned-flow');
      await until(() => looking.mock.calls.length > 0, 'the lookup');
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      const mine = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12);
      looked();
      await expect(starting).rejects.toThrow('was cancelled');
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the clean-up');
      expect(await workspace.autopilot(session.id)).toMatchObject({ runId: mine.runId, merge: false });
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
    });

    it.each(['first', 'later'] as const)('a %s round held for a restart does not begin once its workflow was cancelled', async (round) => {
      const { codex, runtime, workspace, session } = await withAutopilot();
      let finish!: () => void;
      const reading = new Promise<void>(resolve => { finish = resolve; });
      codex.script = async (turn) => {
        await reading;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(3);
      let open = round === 'first' ? runtime.holdForRestart(Infinity) : () => undefined;
      await runtime.delegation.startReview(session.id, { workflow: true });
      const { reviewerId } = runtime.delegation.reviewOf(session.id)!;
      if (round === 'later') {
        await until(() => codex.turns.length === 1, 'the reviewer to be reading');
        open = runtime.holdForRestart(Infinity);
        finish();
        await until(() => runtime.heldTurns.has(session.id), 'the author’s answer to be held');
      } else expect(runtime.heldTurns.has(reviewerId)).toBe(true);
      const before = codex.turns.length;
      if (round === 'later') {
        // The author's own answer is over; what is held now is the reviewer's second look.
        await runtime.heldTurns.drop(session.id);
        await runtime.reply(reviewerId, 'Look again', {}, { fromAgent: true, roundOf: { authorId: session.id, round: runtime.delegation.reviewOf(session.id)!.round } });
      }
      await workspace.setPRWorkflow(session.id, {
        choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review', cancelled: true, cancellationPending: true,
      });
      open();
      await runtime.heldTurns.settled();
      finish();
      await runtime.idle(reviewerId);
      expect(codex.turns).toHaveLength(before);
      expect(runtime.isRunning(reviewerId)).toBe(false);
      expect(runtime.recordOf(reviewerId)!.queue.items).toEqual([]);
    });

    it.each([true, false])('a first round held over a restart does not begin when its workflow is cancelled while its agent is prepared (%s)', async (cancel) => {
      const { codex, runtime, workspace, session, restarted } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined);
      runtime.holdForRestart(Infinity);
      const wanted = vi.fn(async () => true);
      await runtime.delegation.startReview(session.id, { workflow: true, wanted });
      const { reviewerId } = runtime.delegation.reviewOf(session.id)!;
      const flow = { choices: { order: 'review' as const, ci: false, merge: false, pipeline: false, complete: false }, reviewerId, index: 0, status: 'working' as const, line: 'Adversarial review' };
      await workspace.setPRWorkflow(session.id, flow);
      await runtime.saveRecordNow(session.id);
      runtime.autopilot?.stop();
      await runtime.shutdown();
      const asked = wanted.mock.calls.length;

      const next = await restarted();
      const { host } = next as unknown as { host: { startOptions(...args: unknown[]): Promise<unknown> } };
      const real = host.startOptions;
      let go!: () => void;
      const prepared = new Promise<void>((resolve) => (go = resolve));
      const preparing = vi.spyOn(host, 'startOptions').mockImplementation(async (...args) => (await prepared, real(...args)));
      await next.beginHeldTurns();
      await until(() => preparing.mock.calls.length === 1, 'the reviewer to be prepared');
      // Saved as a cancel saves it, and its clean-up has not come to the reviewer yet.
      if (cancel) await workspace.setPRWorkflow(session.id, { ...flow, cancelled: true, cancellationPending: true });
      go();
      if (!cancel) return until(() => codex.turns.length === 1, 'the reviewer to be reading');
      await until(() => !next.isRunning(reviewerId), 'the start to be given up');
      await next.idle(reviewerId);
      expect(codex.starts).toHaveLength(0);
      expect(wanted).toHaveBeenCalledTimes(asked);
      expect((await workspace.state()).sessions.find((s) => s.id === reviewerId)).toMatchObject({ state: 'done' });
    });

    it('ends the review there when the reviewer is stopped before it finished: the card says why, and Autopilot waits for the user', async () => {
      const { codex, runtime, workspace, session, card } = await withAutopilot();
      let release: () => void = () => undefined;
      const reading = new Promise<void>((resolve) => (release = resolve));
      codex.script = async () => {
        await reading;
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      await runtime.stop(reviewerId);
      release();
      // Nothing is left marked as reviewing with nobody at work: it ended, pending the user's decision.
      await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ verdict: 'findings', pending: true });
      await quiet(() => runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd?.state === 'open'), 'the review-end card');
      const end = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)!;
      expect(end.reviewEnd!.problem).toMatch(/was stopped before it finished, so the review ended there/);
      expect(await runtime.reviewStuck(session.id)).toBe(false);
      // Autopilot is neither stopped nor let loose: it holds until the user decides, then goes on.
      await runtime.autopilot!.look();
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      await runtime.reviewEnds.act(session.id, end.id!, 'close');
      expect(runtime.delegation.reviewOf(session.id)?.pending).toBeUndefined();
      expect(runtime.reviewUnderWay(session.id)).toBe(false);
    });

    it('after a restart, a review cut off in its rounds is ended with the reason, and Autopilot still holds', async () => {
      const { codex, runtime, workspace, session, card, restarted } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined); // reading when Kestrel stops
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      await runtime.saveRecordNow(session.id);
      await runtime.saveRecordNow(runtime.delegation.reviewOf(session.id)!.reviewerId);
      runtime.autopilot?.stop();

      const next = await restarted();
      expect(next.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', verdict: 'findings', pending: true });
      const end = next.overlay(session.id)!.messages.find((m) => m.reviewEnd)!;
      expect(end.reviewEnd).toMatchObject({ state: 'open', problem: 'Kestrel restarted before the review finished, so it ended there.' });
      expect(next.reviewUnderWay(session.id)).toBe(true);
      expect((await workspace.state()).sessions.find((s) => s.id === session.id)!.state).toBe('attention');
    });

    it('after a restart while a review was being closed, the hold is what was stored and the card it owed is raised', async () => {
      const { claude, codex, runtime, workspace, session, card, restarted } = await withAutopilot();
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }] });
        turn.emit({ type: 'message', id: `r${turn.n}`, text: 'VERDICT: FIX FIRST', delta: '', done: true });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Worked on it.', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await quiet(() => runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd?.state === 'open'), 'the review-end card');
      await runtime.idle(session.id);
      await runtime.saveRecordNow(session.id);
      runtime.autopilot?.stop();
      // As stored had Kestrel stopped after "done" was written and before the card was: done, pending, no card.
      const stored = (await workspace.storedDetail(session.id))!;
      expect(stored.review).toMatchObject({ status: 'done', pending: true });
      await workspace.setDetail(session.id, { messages: stored.messages.filter((m) => !m.reviewEnd) });
      await workspace.setState(session.id, 'done', 'Finished');

      const next = await restarted();
      // What a restart finds holds Autopilot by itself, and the card the user was owed is there again.
      expect(next.reviewUnderWay(session.id)).toBe(true);
      expect(next.overlay(session.id)!.messages.find((m) => m.reviewEnd)?.reviewEnd).toMatchObject({ state: 'open', problem: 'Kestrel restarted while the review was being closed.' });
      expect((await workspace.state()).sessions.find((s) => s.id === session.id)!.state).toBe('attention');
    });

    it('takes the watch from its own tick, not from Settings, and says so', async () => {
      const { runtime, workspace, session, card } = await withAutopilot();
      await runtime.gitPrefs.setAutopilot({ watch: false });
      const answered = await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge', 'watch']);
      expect(answered.line).toBe('Review started: Critic (Codex). Autopilot takes over when it is done, and merges it when it is green and watches the main pipeline after merging');
      expect(await workspace.autopilot(session.id)).toMatchObject({ number: 12, merge: true, watch: true });

      // Ticked in Settings but not on the card: not watched.
      const { runtime: other, workspace: otherWorkspace, session: second, card: secondCard } = await withAutopilot();
      await other.gitPrefs.setAutopilot({ watch: true });
      await other.suggestions.answer(second.id, secondCard.id, 'start', undefined, ['autopilot']);
      expect(await otherWorkspace.autopilot(second.id)).toMatchObject({ merge: false, watch: false });
    });

    it('begins the next card with the ticks it was last answered with; Merge and Watch are kept only when Autopilot was ticked', async () => {
      const { runtime, session, card, another } = await withAutopilot();
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['ask-before-fixing', 'autopilot', 'watch']);
      expect(await runtime.gitPrefs.autopilot()).toMatchObject({ afterReview: true, merge: false, watch: true, always: false });
      const next = await another('Add the median', 13);
      expect(next.card.buttons[0]!.toggles!.map((t) => [t.id, t.checked])).toEqual([['ask-before-fixing', true], ['autopilot', true], ['merge', false], ['watch', true]]);

      // Answered with Autopilot unticked: only that is kept, and Merge and Watch stay as they were.
      await runtime.suggestions.answer(next.session.id, next.card.id, 'start', undefined, []);
      expect(await runtime.gitPrefs.autopilot()).toMatchObject({ afterReview: false, merge: false, watch: true });
      const third = await another('Add the mode', 14);
      expect(third.card.buttons[0]!.toggles!.map((t) => [t.id, t.checked])).toEqual([['ask-before-fixing', false], ['autopilot', false], ['merge', false], ['watch', true]]);
    });

    it('Always start reviews from the menu starts this review with the ticks, as Start review does, and reviews start on their own after', async () => {
      const { runtime, workspace, session, card } = await withAutopilot();
      const answered = await runtime.suggestions.answer(session.id, card.id, 'always', undefined, ['autopilot', 'merge']);
      expect(answered.line).toBe('Review started: Critic (Codex). Autopilot takes over when it is done, and merges it when it is green. Reviews now start on their own; change that in Settings → Models & roles → Who does what.');
      expect(await workspace.autopilot(session.id)).toMatchObject({ number: 12, merge: true, watch: false });
      expect((await runtime.whoDoesWhat.current()).reviewAuto).toBe(true);
      // Not Autopilot's Always: that is only ever turned on in Settings, after its warning.
      expect(await runtime.gitPrefs.autopilot()).toMatchObject({ always: false, afterReview: true, merge: true });
    });

    it('answered without a choice about it, or declined, Autopilot is offered on its own card as before', async () => {
      const first = await withAutopilot();
      await first.runtime.suggestions.answer(first.session.id, first.card.id, 'skip');
      await quiet(() => first.cards(first.session.id).some((c) => c.kind === 'autopilot' && c.state === 'open'), 'the Autopilot offer');

      // A phone draws no ticks and sends none: the review starts, and Autopilot is offered on its own card.
      const second = await withAutopilot();
      await second.runtime.suggestions.answer(second.session.id, second.card.id, 'start');
      await quiet(() => second.cards(second.session.id).some((c) => c.kind === 'autopilot' && c.state === 'open'), 'the Autopilot offer');
      expect(await second.workspace.autopilot(second.session.id)).toBeNull();
    });
  });
});
