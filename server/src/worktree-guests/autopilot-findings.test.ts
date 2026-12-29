// Autopilot and the review of a pull request: what holds a merge, and what the user decides on the findings.
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { until } from '../test-agent.ts';
import * as mergeApi from '../pull-requests/merge-api.ts';
import { NO_PUSH_GRACE_MS } from '@kestrel/agent-contract/reviews';
import { headCommit } from '../git.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { ready } from '@kestrel/agent-contract/core';
import { guestSessions, world, runOf, failing, withAutopilot, quiet } from './guests-test-support.ts';

guestSessions();

describe('a pull request the agent opened itself', () => {
  describe('with Autopilot', () => {
    it.each(['fixed', 'open'] as const)('verifies a selected advisory without Autopilot and stops when it is %s in round two', async outcome => {
      const { claude, codex, runtime, session, card, posted } = await withAutopilot();
      codex.script = async turn => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'Optional improvement.', findings: [{ brief: 'Check the empty case.', priority: 'low', blocking: false }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Checked the fix.', earlier: [{ id: 'f1', status: outcome, note: 'Checked the empty case.' }] });
      };
      const turns = claude.turns.length;
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      const review = () => runtime.delegation.reviewOf(session.id);
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['ask-before-fixing']);
      await quiet(() => !!end(), 'the first round to wait for a decision');
      expect(claude.turns).toHaveLength(turns);
      expect(review()).toMatchObject({ verdict: 'clean', askBeforeFixing: true, round: 1, rounds: 2 });
      expect(posted[0]?.[2]).toContain('nothing that must change');
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await quiet(() => review()?.round === 2 && review()?.status === 'done', 'the verification round to end');
      expect(review()?.rounds).toBe(2);
      expect(claude.turns).toHaveLength(turns + 1);
      expect(codex.turns).toHaveLength(2);
      if (outcome === 'open') expect(end()?.end.problem).toContain('round limit');
      else expect(end()).toBeNull();
    });

    // A mixed Submit review: one finding asked to be fixed, another answered. The reviewer reads the answer first, and the
    // fix asked for then reaches the author with the feedback (not the decision card again), and is verified on the commit.
    it('sends an explicitly selected fix to the author after the reviewer reads answers given with it', async () => {
      const { claude, codex, runtime, workspace, session, card } = await withAutopilot();
      codex.script = async turn => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Handle the empty list.', priority: 'medium', blocking: true },
          { brief: 'Check the wording.', question: 'Which wording?', priority: 'low', blocking: false },
          { brief: 'Rename the helper.', priority: 'low', blocking: false },
        ] });
        // Reading the answers: the fix asked for stays open, the answered one is withdrawn, and one more is opened from the answer.
        else if (turn.n === 2) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Read the answers.', earlier: [
          { id: 'f1', status: 'open', note: 'Return zero for an empty list.' },
          { id: 'f2', status: 'withdrawn', note: 'Answered.' },
          { id: 'f3', status: 'open', note: 'The answer asks for a rename too.' },
        ], findings: [{ brief: 'Document the upstream wording.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Checked the fix. The documentation is still open.', earlier: [
          { id: 'f1', status: 'fixed' },
          { id: 'f4', status: 'open', note: 'The committed guide still uses the old wording.' },
        ] });
      };
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      const review = () => runtime.delegation.reviewOf(session.id);
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['ask-before-fixing']);
      await quiet(() => !!end(), 'the first round to wait for a decision');
      const authorTurns = claude.turns.length;
      await runtime.findingActions.fix(session.id, end()!.end.card!, ['f1'], { f2: 'Use the upstream wording.' });
      await quiet(() => codex.turns.length === 3 && review()?.status === 'done' && end()?.end.rounds === 3, 'the fix to be verified and the new finding to be shown');
      // The reviewer was told which fix was asked for while it read the answer.
      expect(codex.turns[1]?.text).toContain('Use the upstream wording.');
      expect(codex.turns[1]?.text).toContain('asked for these findings to be fixed: f1');
      // The author got the fix asked for, with the feedback; the one opened from the answer was not widened into it.
      expect(claude.turns).toHaveLength(authorTurns + 1);
      const sent = claude.turns.at(-1)!.text;
      expect(sent.match(/Handle the empty list\./g)).toHaveLength(1);
      expect(sent).toContain('Use the upstream wording.');
      expect(sent).not.toContain('Rename the helper.');
      expect(sent).not.toContain('Document the upstream wording.');
      // Verified on the author's committed tree.
      const head = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      expect(codex.turns[2]?.text).toContain(`Verify the committed tree at ${head}`);
      expect(review()?.verification?.ids).toEqual(['f1']);
      expect(review()?.pending).toBe(true);
      const round = runtime.overlay(session.id)?.messages.find((message) => message.id === end()?.end.card)?.roundFindings;
      expect(round?.findings).toEqual([expect.objectContaining({ id: 'f4', brief: 'Document the upstream wording.' })]);
    });

    it('asks on the review card; ticked, it is on at once, holds through the review’s rounds, then takes over', async () => {
      const { claude, codex, runtime, workspace, session, card, cards } = await withAutopilot();
      expect(card.buttons[0]!.toggles).toEqual([
        { id: 'ask-before-fixing', label: 'Ask me before fixing findings', checked: false },
        { id: 'autopilot', label: 'Then hand it to Autopilot', checked: false },
        { id: 'merge', label: 'Merge it when it is green', checked: false, under: 'autopilot' },
        { id: 'watch', label: 'Watch the main pipeline after merging', checked: false, under: 'autopilot' },
      ]);
      // Always start reviews, in Start review's menu, answers with the same ticks.
      expect(card.buttons.find((b) => b.id === 'always')).toMatchObject({ menuOf: 'start', choicesOf: 'start' });
      // One decision: Autopilot's own card is not raised beside it.
      expect(cards(session.id).some((c) => c.kind === 'autopilot')).toBe(false);

      let release: () => void = () => undefined;
      const reading = new Promise<void>((resolve) => (release = resolve));
      codex.script = async (turn) => {
        const tools = turn.options.tools;
        if (turn.n === 1) {
          await reading;
          await tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
        } else await tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }], findings: [] });
        turn.emit({ type: 'message', id: `r${turn.n}`, text: turn.n === 1 ? 'VERDICT: FIX FIRST' : 'VERDICT: NOTHING TO FIX', delta: '', done: true });
      };
      const reviewActiveAtTurnStart: boolean[] = [];
      claude.script = (turn) => {
        if (turn.n === 1) return;
        reviewActiveAtTurnStart.push(runtime.reviewUnderWay(session.id));
        turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Guarded the division.', delta: '', done: true });
      };
      const answered = await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot']);
      expect(answered.line).toBe('Review started: Critic (Codex). Autopilot takes over when it is done');
      expect(await workspace.autopilot(session.id)).toMatchObject({ number: 12, merge: false, rounds: 0 });

      // The reviewer reads while the author is idle and the checks have failed: Autopilot sends no round of its own.
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      await runtime.autopilot!.look();
      const autopilotRounds = () => claude.turns.filter((t) => t.text.startsWith('Autopilot, round'));
      expect(autopilotRounds()).toEqual([]);
      release();
      await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();

      // Over, the author idle: Autopilot steps on what the request shows now, with its own first round.
      await quiet(() => autopilotRounds().length === 1, 'Autopilot’s first round');
      expect(autopilotRounds()[0]!.text).toMatch(/^Autopilot, round 1 of 3: #12/);
      // The review held through the author's reply and had ended when Autopilot took over.
      expect(reviewActiveAtTurnStart).toEqual([true, false]);
    });

    it('holds Merge on an approving review with an advisory finding until the user continues without fixes', async () => {
      const { runtime, workspace, codex, session, card, store } = await withAutopilot();
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      const green: PullRequest = { ...failing(), checks: 'passing', readiness: 'ready', failedChecks: [] };
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [green] }), true);
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'No required changes.', findings: [{ brief: 'Improve the error message.', question: 'Use the existing wording?', blocking: false, priority: 'low' }] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd?.state === 'open');
      await quiet(() => !!end(), 'the advisory finding decision');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await runtime.reviewEnds.act(session.id, end()!.id!, 'close');
      await quiet(() => !runtime.reviewUnderWay(session.id), 'the decision to release Autopilot');
      await runtime.autopilot!.look();
      expect(merge).toHaveBeenCalledTimes(1);
      merge.mockRestore();
      expect((await workspace.autopilot(session.id))?.merge).toBe(true);
    });

    it('lets a run\'s Autopilot merge only while its run is at the merge stage, whatever merge it was kept with', async () => {
      const { runtime, workspace, session, store } = await withAutopilot();
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      try {
        const green: PullRequest = { ...failing(), checks: 'passing', readiness: 'ready', failedChecks: [] };
        await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [green] }), true);
        // Kept with Merge on (by the old Watch CI) while its run still waits at CI.
        await workspace.runs.put(runOf(session.id, 'ci', { request: { number: 12, host: 'github' } }));
        await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12, undefined, 'run-1');
        await runtime.autopilot!.look();
        expect(merge).not.toHaveBeenCalled();
        await workspace.runs.put(runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }));
        await runtime.autopilot!.look();
        expect(merge).toHaveBeenCalledTimes(1);
        // The merge's last look before the host write is one snapshot of the pilot that is merging and its run.
        const [, , , , , pilotRun, allowed] = merge.mock.calls[0]!;
        const last = () => mergeApi.finalMergeCheck(workspace, session.id, pilotRun!, allowed);
        expect(await last()).toBe(true);
        await workspace.runs.put({ ...runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }), state: 'stopped' as const });
        expect(await last()).toBe(false);
        await workspace.runs.put({ ...runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }), state: 'paused' as const });
        expect(await last()).toBe(false);
        await workspace.runs.put(runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }));
        expect(await last()).toBe(true);
        // The pilot that is merging turned off, its run still at the merge: its record keeps the run, and it is held.
        const merging = (await workspace.autopilot(session.id))!;
        await workspace.setAutopilot(session.id, { ...merging, merge: false });
        expect(await last()).toBe(false);
        await workspace.setAutopilot(session.id, merging);
        expect(await last()).toBe(true);
        await runtime.autopilot!.turnOff(session.id, 'Turned off by the user');
        expect(await last()).toBe(false);
        // Replaced by a pilot nobody's run turned on: the check answers only for the one that is merging.
        await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
        expect(await last()).toBe(false);
      } finally {
        merge.mockRestore();
      }
    });

    it.each(['clarification', 'edit', 'unresolvable'])('lets the reviewer interpret findings-card feedback: %s', async (outcome) => {
      const { runtime, workspace, claude, codex, session, card, store } = await withAutopilot();
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), headSha, readiness: 'ready', failedChecks: [], checks: 'passing' }] }), true);
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      try {
        codex.script = async (turn) => {
          if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'One question.', findings: [{ brief: 'Check the wording.', question: 'Which wording?', priority: 'low', blocking: false }] });
          else if (turn.n === 2 && outcome !== 'clarification') await turn.options.tools.postReview({ verdict: 'request_changes', summary: outcome === 'edit' ? 'Update the wording.' : 'Upstream owns the wording.\nFIX UNAVAILABLE', earlier: [{ id: 'f1', status: 'open', note: 'The error path still uses the old wording.' }] });
          else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Resolved.', earlier: [{ id: 'f1', status: turn.n === 2 ? 'withdrawn' : 'fixed' }] });
        };
        await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
        const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
        await quiet(() => !!end(), 'the decision card');
        const reply = 'Use the upstream wording.';
        if (outcome === 'clarification') {
          const cardId = end()!.end.card!;
          await runtime.findingActions.act(session.id, cardId, 'f1', 'answer', reply);
          const storedReview = (await workspace.storedDetail(session.id))?.reviewCards?.[cardId];
          expect(storedReview?.roundFindings?.findings[0]?.answer).toBe(reply);
        }
        else await runtime.findingActions.fix(session.id, end()!.end.card!, [], {}, { f1: reply });
        await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the reviewer to resolve the response');
        expect(codex.turns[1]?.text).toContain(reply);
        expect(codex.turns.length).toBe(outcome === 'edit' ? 3 : 2);
        if (outcome === 'edit') expect(claude.turns.at(-1)?.text).toContain(reply);
        await runtime.autopilot!.look();
        if (outcome === 'unresolvable') {
          expect((await workspace.autopilot(session.id))?.stopped?.why).toContain('Upstream owns the wording');
          expect(merge).not.toHaveBeenCalled();
        } else {
          expect(merge).toHaveBeenCalledWith(workspace, store, session.id, 12, headSha, expect.any(String), expect.any(Function), expect.any(Function));
        }
      } finally {
        merge.mockRestore();
      }
    });

    it('refuses an answer in a draft workflow while the request lacks the session’s latest commit, then lets the reviewer read it', async () => {
      const w = await world();
      const store = new PullRequestStore(() => 0);
      w.runtime.watchRequestAttention(store, false, undefined, false);
      const { runtime, workspace, codex } = w;
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'One question.', findings: [{ brief: 'Check the wording.', question: 'Which wording?', priority: 'low', blocking: false }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Resolved.', earlier: [{ id: 'f1', status: 'withdrawn' }] });
      };
      const session = await runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Add the average', permission: 'auto' });
      await runtime.idle(session.id);
      const head = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      const onRequest = (headSha: string) => store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), state: 'draft', headSha }] }), true);
      await onRequest(failing().headSha!);
      const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
      await workspace.setPRWorkflow(session.id, { choices: { order: 'draft', ci: true, merge: true, pipeline: false, complete: false }, index: 1, status: 'working', line: '', number: 12, host: 'github', reviewerId: review.reviewerId });
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');

      // The draft is behind this checkout: nothing is sent, and the decision still waits.
      await expect(runtime.findingActions.fix(session.id, end()!.end.card!, [], {}, { f1: 'Use the upstream wording.' })).rejects.toThrow('does not have this session’s latest commit');
      expect(codex.turns.length).toBe(1);
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', pending: true });
      expect(end()).not.toBeNull();

      await onRequest(head);
      await runtime.findingActions.fix(session.id, end()!.end.card!, [], {}, { f1: 'Use the upstream wording.' });
      await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && !runtime.reviewUnderWay(session.id), 'the reviewer to resolve the answer');
      expect(codex.turns[1]?.text).toContain('Use the upstream wording.');
      expect(codex.turns[1]?.text).toContain(head);
      expect(runtime.delegation.reviewOf(session.id)?.verification).toMatchObject({ request: 12, head });

      // Watch CI's run, with nothing but the merge check to carry the sign-off into it: only that commit merges.
      await runtime.idle(session.id);
      const pilot = await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
      expect(await runtime.delegation.mayMerge(session.id, 12, 'moved-since')).toBe(false);
      expect(runtime.delegation.reviewOf(session.id)?.verification).toMatchObject({ runId: pilot.runId, request: 12, head });
    });

    it('holds until the user decided on the findings, and asking for fixes from the round card does not take it back', async () => {
      const { claude, codex, runtime, workspace, session, card, store } = await withAutopilot();
      const publishedHead = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      let allowVerification!: () => void;
      const verifying = new Promise<void>((resolve) => { allowVerification = resolve; });
      codex.script = async (turn) => {
        if (turn.n === 4) await verifying;
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
        else if (turn.n === 4) await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified both fixes.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'fixed' }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: turn.n === 3 ? 'The new fallback also divides by zero.' : 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The empty-input regression still lacks a test.' }] });
        turn.emit({ type: 'message', id: `r${turn.n}`, text: 'VERDICT: FIX FIRST', delta: '', done: true });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Worked on it.', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await quiet(() => runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd?.state === 'open'), 'the review-end card');
      await runtime.idle(session.id);
      // Ended with findings the user has not decided on: still held, so no round and no merge behind the card.
      expect(runtime.delegation.reviewOf(session.id)?.status).toBe('done');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      await runtime.autopilot!.look();
      const autopilotRounds = () => claude.turns.filter((t) => t.text.startsWith('Autopilot, round'));
      expect(autopilotRounds()).toEqual([]);

      // Both fixes asked for from the round's own card, in one message: a step of the review, Autopilot stays on.
      const roundId = runtime.overlay(session.id)!.messages.findLast((m) => m.roundFindings)!.id!;
      // The host initially still serves the old request SHA after the author's fix turn.
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'passing', readiness: 'ready', failedChecks: [] }] }), true);
      const lookup = vi.spyOn(runtime, 'pushedRequestHead');
      await runtime.findingActions.fix(session.id, roundId, ['f1', 'f2']);
      expect((await workspace.autopilot(session.id))?.merge).toBe(true);
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
      expect(runtime.autopilot!.isOn(session.id)).toBe(true);
      await until(() => lookup.mock.settledResults.some((r) => r.type === 'fulfilled' && r.value === failing().headSha), 'the stale host lookup');
      expect(runtime.delegation.reviewOf(session.id)?.status).toBe('answering');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), headSha: publishedHead }] }), true);
      await until(() => codex.turns.length === 4, 'the reviewer to inspect the second fix');
      expect(claude.turns.at(-1)!.text).toContain('The new fallback also divides by zero.');
      expect(claude.turns.at(-1)!.text).not.toContain('No test.');
      const headSha = runtime.delegation.reviewOf(session.id)!.verification!.head;
      const request: PullRequest = { ...failing(), headSha, readiness: 'ready', failedChecks: [], checks: 'passing' };
      const checks = (state: PullRequest['checks']) => store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...request, checks: state }] }), true);
      await checks('passing');
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await checks('running');
      allowVerification();
      // An unsuccessful verification gets another fix turn. Only the same reviewer's sign-off releases the hold.
      await quiet(() => !runtime.reviewUnderWay(session.id), 'the hold to end');
      expect(codex.turns.length).toBe(4);
      const verification = runtime.delegation.reviewOf(session.id)?.verification;
      expect(await runtime.delegation.mayMerge(session.id, 12, verification!.head)).toBe(true);
      expect(await runtime.delegation.mayMerge(session.id, 12, 'old-sha')).toBe(false);
      await runtime.idle(session.id);
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await checks('passing');
      await runtime.autopilot!.look();
      expect(merge).toHaveBeenCalledWith(workspace, store, session.id, 12, headSha, expect.any(String), expect.any(Function), expect.any(Function));
      merge.mockRestore();
    });

    it.each(['unavailable', 'unpushed', 'limit', 'repeat', 'retry', 'dismiss', 'partial', 'new-only', 'mixed-feedback'])('handles Autopilot when fix verification reaches %s', async (ending) => {
      const newOnly = ending === 'new-only' || ending === 'mixed-feedback';
      const repeats = newOnly || ['repeat', 'retry', 'dismiss', 'partial'].includes(ending);
      const { runtime, workspace, claude, codex, session, card, store, restarted } = await withAutopilot();
      if (ending === 'limit' || repeats) {
        const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
        await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      }
      if (ending === 'unpushed') {
        const read = runtime.pushedRequestHead.bind(runtime);
        vi.spyOn(runtime, 'pushedRequestHead').mockImplementationOnce(async (...args) => {
          const head = await read(...args);
          // Expire the same grace window without keeping the suite asleep for two minutes.
          const expired = Date.now() + NO_PUSH_GRACE_MS;
          const clock = vi.spyOn(Date, 'now').mockImplementationOnce(() => {
            clock.mockRestore();
            return expired;
          });
          return head;
        });
      }
      await workspace.reviewRounds.set(newOnly || ending === 'retry' ? 2 : repeats ? 3 : 1);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'Optional fix.', findings: [{ brief: 'Improve the error message.', priority: 'low', blocking: false }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Still open.',
          ...(turn.n === 3 && (newOnly || ending === 'dismiss' || ending === 'partial') ? { findings: [{ brief: 'Add a test.', priority: 'low', blocking: false }] } : {}), earlier: [{ id: 'f1', status: 'open', note: 'The error path still uses the old wording.' }] });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: 'fix', text: ending !== 'unavailable' ? 'Fixed the message.' : 'The upstream library owns the message.\nFIX UNAVAILABLE', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const before = claude.turns.length;
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      if (repeats) {
        await quiet(() => end()?.end.rounds === 3, 'the repeated finding to await a decision');
        expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
        expect(await runtime.delegation.mayMerge(session.id, 12, 'next-head')).toBe(false);
      } else {
        await quiet(async () => !!(await workspace.autopilot(session.id))?.stopped, 'Autopilot to disengage');
        expect((await workspace.autopilot(session.id))?.stopped?.why).toContain(ending === 'limit' ? 'round limit' : ending === 'unpushed' ? 'not been pushed' : 'committed fix');
      }
      expect(codex.turns).toHaveLength(repeats ? 3 : ending === 'limit' ? 2 : 1);
      if (repeats) {
        expect(claude.turns).toHaveLength(before + 2);
        const repeated = end()!.end.card!;
        const round = runtime.overlay(session.id)!.messages.find(m => m.id === repeated)!.roundFindings!;
        expect(round.repeated).toEqual(['f1']);
        expect(round.findings[0]?.fixAsked).toBeUndefined();
        if (newOnly) {
          // A comment on the repeat is not a request to fix it.
          const comments: Record<string, string> = ending === 'mixed-feedback' ? { f1: 'Leaving this as is.' } : {};
          expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 3, rounds: 3 });
          await runtime.findingActions.fix(session.id, repeated, ['f2'], {}, comments);
          expect((await workspace.autopilot(session.id))?.stopped?.why).toContain('round limit');
          expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 3, rounds: 3 });
          expect(codex.turns).toHaveLength(3);
          return;
        }
        if (ending !== 'repeat') {
          const id = ending === 'retry' ? 'f1' : 'f2';
          if (ending === 'dismiss') await runtime.findingActions.act(session.id, repeated, 'f1', 'dismiss');
          codex.script = async turn => {
            await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id, status: 'fixed' }] });
          };
          await runtime.findingActions.fix(session.id, repeated, [id]);
          await expect(runtime.findingActions.fix(session.id, repeated, [id])).rejects.toThrow(/already/);
          await quiet(() => runtime.delegation.reviewOf(session.id)?.round === 4 && runtime.delegation.reviewOf(session.id)?.status === 'done', 'verification to finish');
          expect(claude.turns).toHaveLength(before + 3);
          const verified = runtime.delegation.reviewOf(session.id)!;
          if (ending === 'partial') {
            await quiet(() => end()?.end.rounds === 4, 'the outstanding decision');
            expect(await runtime.delegation.mayMerge(session.id, 12, verified.verification!.head)).toBe(false);
            await runtime.reviewEnds.act(session.id, end()!.id, 'close');
          } else expect(verified.verdict).toBe('clean');
          await quiet(() => !runtime.reviewUnderWay(session.id), 'the decision to settle');
          expect(await runtime.delegation.mayMerge(session.id, 12, verified.verification!.head)).toBe(true);
          return;
        }
      }
      if (!repeats) await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
      await runtime.reviewEnds.act(session.id, end()!.id, 'close');
      if (ending === 'repeat') {
        const checked = runtime.delegation.reviewOf(session.id)!;
        const owner = (await workspace.state()).sessions.find(s => s.id === session.id)!;
        await expect(runtime.delegation.resumeReview(owner, checked, 12)).rejects.toThrow(/already checked/);
        expect(codex.turns).toHaveLength(3);
        expect(await runtime.delegation.mayMerge(session.id, 12, checked.verification!.head)).toBe(true);
        await runtime.saveRecordNow(session.id);
        const next = await restarted();
        await next.recordFor(owner);
        expect(next.delegation.reviewOf(session.id)?.reviewerId).toBe(checked.reviewerId);
        expect(await next.delegation.mayMerge(session.id, 12, checked.verification!.head)).toBe(true);
        codex.script = async turn => {
          await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.' });
        };
        await runtime.delegation.startReview(session.id);
        await quiet(() => !runtime.reviewUnderWay(session.id), 'a fresh review to finish');
        expect(runtime.delegation.reviewOf(session.id)?.verdict).toBe('clean');
        await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
      }
      expect(await runtime.delegation.mayMerge(session.id, 12, 'next-head')).toBe(true);
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();

    });

    // Seen on "Bearings header width inconsistent across views": after the author could not provide a committed fix, the
    // card came back as it was, with Fix requested on the findings and no way to ask again.
    it('reopens the findings a failed fix was for, says why, holds the merge and lets the user ask again', async () => {
      const { runtime, claude, codex, session, card } = await withAutopilot();
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Improve the error message.', priority: 'medium', blocking: true },
          { brief: 'Add a test.', priority: 'low', blocking: false },
        ] });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: 'fix', text: 'The upstream library owns the message.\nFIX UNAVAILABLE', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const cardId = end()!.end.card!;
      const finding = (id: string) => runtime.overlay(session.id)!.messages.find((m) => m.id === cardId)!.roundFindings!.findings.find((f) => f.id === id)!;
      const turns = claude.turns.length;
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await quiet(() => end()?.end.problem !== undefined, 'the failed fix');
      // The explanation, the unresolved findings, no stale Fix requested, and the merge held.
      expect(end()!.end.problem).toContain('could not provide a committed fix');
      expect(end()!.end.card).toBe(cardId);
      expect(finding('f1')).toMatchObject({ brief: 'Improve the error message.' });
      expect(finding('f1').fixAsked).toBeUndefined();
      expect(finding('f1').dismissed).toBeFalsy();
      expect(finding('f2').fixAsked).toBeUndefined();
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', pending: true });
      expect(await runtime.delegation.mayMerge(session.id, 12, 'next-head')).toBe(false);
      // Asking again reaches the author.
      claude.script = (turn) => turn.emit({ type: 'message', id: 'fix2', text: 'Fixed the message.', delta: '', done: true });
      await runtime.findingActions.fix(session.id, cardId, ['f1']);
      await quiet(() => claude.turns.length === turns + 2, 'the fix asked for again');
      expect(claude.turns.at(-1)!.text).toContain('Improve the error message.');
      expect(finding('f1').fixAsked).toBe(true);
    });

    // Seen on "Fix runner token’s active Hiera path": two fixes asked for, one committed and one out of the author's
    // reach. The whole verification was dropped and both findings came back as they were.
    it('verifies what was committed when the author says one of several fixes cannot be made', async () => {
      const { runtime, workspace, claude, codex, session, card, store } = await withAutopilot();
      await workspace.reviewRounds.set(1);
      const worktree = (await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!;
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Improve the error message.', priority: 'medium', blocking: true },
          { brief: 'Add a test.', priority: 'low', blocking: false },
        ] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One fixed.', earlier: [
          { id: 'f1', status: 'open', note: 'The upstream library owns the message, as the author says.' },
          { id: 'f2', status: 'fixed' },
        ] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const first = end()!.id;
      claude.script = async (turn) => {
        execFileSync('git', ['-C', worktree, 'commit', '--allow-empty', '-m', 'Add the test'], { stdio: 'ignore' });
        const headSha = await headCommit(worktree);
        await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
        turn.emit({ type: 'message', id: 'fix', text: 'Added the test. The upstream library owns the message.\nFIX UNAVAILABLE', delta: '', done: true });
      };
      const turns = claude.turns.length;
      await runtime.reviewEnds.act(session.id, first, 'fix', ['f1', 'f2']);
      await quiet(() => end()?.end.problem !== undefined, 'the checked fix');
      // The reviewer looked at the commit; only what it left open is back, with why, and the author is not asked again.
      expect(codex.turns).toHaveLength(2);
      expect(claude.turns).toHaveLength(turns + 1);
      expect(end()!.id).not.toBe(first);
      expect(end()!.end.problem).toBe('The author said it cannot fix Finding 1. Its last message says why.');
      const round = runtime.overlay(session.id)!.messages.find((m) => m.id === end()!.end.card)!.roundFindings!;
      expect(round.findings.map((f) => f.id)).toEqual(['f1']);
      expect(round.findings[0]!.fixAsked).toBeUndefined();
      expect(round.earlier).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'f2', status: 'fixed' })]));
      expect(await runtime.delegation.mayMerge(session.id, 12, await headCommit(worktree))).toBe(false);
    });
  });
});
