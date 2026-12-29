// A review of one of the caller's own sessions' work, asked for by naming it (issue 140; Matt, 2026-11-30: "If it's
// going to directly start it, too, it doesn't need to pop the card up, it can be a direct command"). `delegate` with
// role "review" and `session`: started at once through the user's one start (`startOwnReview`), in that session's
// worktree, with the reviewer picked from who wrote there; the asker hears once how it ended. Its own work stays the
// user's card.
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@kestrel/agent-contract';
import { REVIEW_ASKED } from '@kestrel/factories';
import { until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { reviewsOfSessions, claudeOpus, write, say, isReviewer, world, ledWorld, reviewOver, reading, AGAIN } from './review-test-support.ts';

reviewsOfSessions();

describe('an orchestrator starts a review of its own session’s work by naming it', () => {
  it('starts at once with no card, in that session’s worktree, by the reviewer its authors leave, and is told once how it ended', async () => {
    const { runtime, lead, sub, told, ask, approvals, reviewCards, sessions } = await ledWorld();
    const answer = await ask({ role: 'review', session: sub.id });
    expect(answer.isError).toBeUndefined();
    // Codex X wrote it; the first reviewer set is Codex X itself, the next Claude: Claude reviews (issue 139's rule).
    expect(answer.text).toBe(`Started a review of the work of "Build the page" (${sub.id}): Claude Opus (Claude) reviews it in that session's worktree, without changing it, in up to 2 rounds passed between it and that session as the author. The user decides on the findings in that session. You will receive one message when the review is over, saying how it ended. Do not review or fix that work yourself meanwhile; end your turn if you have nothing else to do.`);
    // No card anywhere: not the approval of a delegate, not the review question.
    for (const id of [lead.id, sub.id]) {
      expect(approvals(id)).toEqual([]);
      expect(reviewCards(id)).toEqual([]);
    }
    const review = runtime.delegation.reviewOf(sub.id)!;
    expect(review).toMatchObject({ reviewer: 'Claude Opus (Claude)', rounds: 2, askedBy: lead.id });
    expect(runtime.recordOf(review.reviewerId)?.guest).toEqual({ hostId: sub.id, role: 'review', writes: false });
    expect((await sessions()).find((s) => s.id === review.reviewerId)?.worktreePath ?? null).toBeNull();
    await until(() => reviewOver(told).length === 1, 'the one report of how the review ended');
    await runtime.idle(sub.id);
    await runtime.idle(lead.id);
    // The lead is both the parent and the asker: told once, as the one who asked.
    expect(reviewOver(told)).toEqual([`[Kestrel] You asked for a review of the work of the session "Build the page" (${sub.id}), and the review of its work by Claude Opus (Claude) is over (1 round): nothing must change. Its last message: Built the page.`]);
    expect(runtime.delegation.reviewOf(sub.id)).toMatchObject({ status: 'done', verdict: 'clean' });
    expect(runtime.delegation.reviewOf(sub.id)?.reportOwed).toBeUndefined();
  });

  it('runs its rounds with that session as the author, and tells the asker once, after the user decided, what was left open', async () => {
    const { workspace, runtime, sub, told, author, ask, setWho } = await ledWorld({
      reviewer: async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }] });
        say(turn, 'Handed over.');
      },
    });
    await setWho({ reviewers: [claudeOpus.id] });
    await ask({ role: 'review', session: sub.id, project: 'app' });
    await until(() => runtime.delegation.reviewOf(sub.id)?.status === 'done', 'the review to end');
    await runtime.idle(sub.id);
    expect(author).toHaveLength(2); // its work, then its answer to round 1
    expect(reviewOver(told)).toEqual([]); // the user has not decided on the findings yet
    const endId = runtime.overlay(sub.id)!.messages.find((m) => m.reviewEnd)!.id!;
    await runtime.reviewEnds.act(sub.id, endId, 'close');
    await until(() => reviewOver(told).length === 1, 'the one report of how the review ended');
    expect(reviewOver(told)[0]).toContain('You asked for a review of the work of the session "Build the page"');
    expect(reviewOver(told)[0]).toContain('is over (2 rounds) with findings: 1 left open: Finding 1 (Divides by zero.).');
    // The author's row says the reviewer's work was decided, up to the turn that ended with these findings (Kestrel Feed).
    const { sessions } = await workspace.state();
    const reviewerId = runtime.delegation.reviewOf(sub.id)!.reviewerId;
    expect(sessions.find((s) => s.id === sub.id)!.openCards!.settled).toEqual([{ about: reviewerId, through: sessions.find((s) => s.id === reviewerId)!.lastActivityAt }]);
  });

  it('a review that ended early over findings of an earlier round is told at once too, and those stay the user’s before another starts', async () => {
    const w = await reading(async (turn) => {
      if (turn.n > 1) return new Promise(() => undefined);
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      say(turn, 'Handed over.');
    });
    await until(() => w.runtime.delegation.reviewOf(w.sub.id)?.round === 2 && w.runtime.isRunning(w.reviewerId), 'round 2');
    await w.runtime.stop(w.reviewerId);
    await until(() => reviewOver(w.told).length === 1, 'the asker to be told');
    expect(reviewOver(w.told)[0]).toContain('The user is asked about those findings; a new review can start once they have decided.');
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.sub.id)!.note).toBe('Needs you · Review findings');
    await expect(w.runtime.delegation.startReview(w.sub.id, { askedBy: w.lead.id })).rejects.toThrow(/left a finding the user has not decided on/);
    // The user decides later: nobody is told a second time.
    const end = w.runtime.overlay(w.sub.id)!.messages.find((m) => m.reviewEnd)!;
    await w.runtime.reviewEnds.act(w.sub.id, end.id!, 'close');
    await w.runtime.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
  });

  it('a reviewer that ended without post_review and wrote nothing is reported as having handed nothing over', async () => {
    const silent = await reading(async () => undefined);
    const nothing = await silent.heard();
    expect(nothing).toContain(`handed over no review and wrote nothing, though it was asked again. ${AGAIN}`);
    expect(nothing).not.toContain('with findings');
  });

  it('a later round that wrote nothing is not given the round before’s words as a finding', async () => {
    const w = await reading(async (turn) => {
      if (turn.n > 1) return;
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      say(turn, 'Handed over.');
    });
    const report = await w.heard();
    expect(report).toContain('failed in round 2:');
    expect(report).toContain('handed over no review and wrote nothing, though it was asked again.');
    expect(report).toContain('1 left open: Finding 1 (Divides by zero.).');
    expect(report).not.toContain('Handed over.');
  });

  it('a round whose words came only in the second answer still has them as its finding', async () => {
    const w = await reading(async () => undefined);
    // The first turn says nothing; the words come when the reviewer is asked to hand its findings over.
    const others = w.claude.script;
    w.claude.script = async (turn) => {
      if (turn.text.startsWith('[Kestrel] Your findings came only as text')) return say(turn, 'It divides by zero.');
      await others(turn);
    };
    const report = await w.heard();
    expect(report).toContain('is over (2 rounds) with findings: 1 left open: Finding 1 (');
    expect(report).toContain('says something must change, but gave its findings only as');
  });

  it('a review interrupted in a later round still lists what the round before found', async () => {
    const w = await reading(async (turn) => {
      if (turn.n > 1) return new Promise(() => undefined);
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      say(turn, 'Handed over.');
    });
    await until(() => w.runtime.delegation.reviewOf(w.sub.id)?.round === 2 && w.runtime.isRunning(w.reviewerId), 'round 2');
    await w.runtime.stop(w.reviewerId);
    const report = await w.heard();
    expect(report).toContain('was stopped in round 2:');
    expect(report).toContain('From the last round it finished: 1 left open: Finding 1 (Divides by zero.).');
  });

  it('tells a workstream lead that asked, and the session’s own parent, once each', async () => {
    const w = await world();
    const lib = await w.runtime.registerProject(makeRepo(), 'lib');
    // Lead, its child, the leaf, and the leaf's reviewer: three levels below the lead.
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 3, maxLiveSessionsPerTree: 10 });
    await w.setWho({ reviewers: [claudeOpus.id] });
    const leadTold: string[] = [];
    const middleTold: string[] = [];
    let answer: ToolResult | null = null;
    let leaf = '';
    w.claude.script = async (turn) => {
      if (isReviewer(turn)) {
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fine.' });
        return say(turn, 'VERDICT: NOTHING TO FIX');
      }
      if (turn.text === 'Lead it') return void (await turn.options.tools.delegate({ tasks: [{ project: 'lib', brief: 'Plan the library', agent: 'codex', title: 'Plan the library' }], name: 'Library', objective: 'A library.' }));
      if (turn.text === 'Review it') return void (answer = await turn.options.tools.delegate({ tasks: [{ role: 'review', session: leaf }] }));
      leadTold.push(turn.text);
    };
    w.codex.script = async (turn) => {
      if (turn.n === 1) return void (await turn.options.tools.delegate({ tasks: [{ project: 'lib', brief: 'Write the library', agent: 'opencode', title: 'Write the library' }] }));
      middleTold.push(turn.text);
    };
    w.opencode.script = (turn) => {
      if (turn.n === 1) write(turn, 'lib.ts');
      say(turn, 'Wrote it.');
    };
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Lead it', model: 'opus', permission: 'auto' });
    await until(async () => (await w.sessions()).some((s) => s.agent === 'opencode'), 'the leaf session');
    leaf = (await w.sessions()).find((s) => s.agent === 'opencode')!.id;
    await w.runtime.idle(leaf);
    await until(() => middleTold.length === 1, 'the middle to hear');
    await until(() => leadTold.length === 1, 'the lead to hear');
    const state = await w.workspace.state();
    expect(state.workstreams.find((ws) => ws.sessionIds.includes(leaf))).toBeTruthy();
    expect(state.links.find((l) => l.childId === leaf)?.parentId).not.toBe(lead.id);
    expect((await w.sessions()).find((s) => s.id === leaf)?.startedIn).toBe(lib.id);
    for (const s of await w.sessions()) await w.runtime.idle(s.id);
    await w.runtime.reply(lead.id, 'Review it');
    await until(() => answer !== null, 'the delegate answer');
    expect(answer!.text).toContain('Started a review of the work of "Write the library"');
    await until(() => reviewOver(leadTold).length === 1 && reviewOver(middleTold).length === 1, 'both reports');
    for (const s of await w.sessions()) await w.runtime.idle(s.id);
    expect(reviewOver(leadTold)).toHaveLength(1);
    expect(reviewOver(leadTold)[0]).toContain('[Kestrel] You asked for a review of the work of the session "Write the library"');
    expect(reviewOver(middleTold)).toHaveLength(1);
    expect(reviewOver(middleTold)[0]).toContain('[Kestrel] Your delegated session "Write the library"');
  });

  it('asks nothing of the user even when the orchestrator runs in Manual: naming the session is the command', async () => {
    const { runtime, lead, sub, ask, approvals } = await ledWorld();
    runtime.moveSettings(lead.id, { permission: 'ask' });
    expect((await ask({ role: 'review', session: sub.id })).text).toContain('Started a review of the work of "Build the page"');
    expect(approvals(lead.id)).toEqual([]);
  });

  it('naming itself still asks the user, on the review card, as a review task for its own work always has', async () => {
    const { lead, ask, reviewCards } = await ledWorld();
    const answer = await ask({ role: 'review', session: lead.id });
    expect(answer.text).toBe(REVIEW_ASKED);
    expect(reviewCards(lead.id)).toHaveLength(1);
  });
});
