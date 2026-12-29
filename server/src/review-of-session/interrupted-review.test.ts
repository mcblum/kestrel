// A review asked for by naming a session that did not run to its end: cut off by a restart, stopped or failed. Whoever
// asked is told once, also after a restart.
import { setImmediate as tick } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { SessionRuntime } from '../runtime.ts';
import { quitCheckNow } from '../quit-check-now.ts';
import { quiesce, until, type Turn } from '../test-agent.ts';
import { reviewsOfSessions, claudeOpus, say, isReviewer, ledWorld, reviewOver, reading, AGAIN } from './review-test-support.ts';

reviewsOfSessions();

describe('an orchestrator starts a review of its own session’s work by naming it', () => {
  it('a review Kestrel’s restart cut off is reported as interrupted, with nothing concluded', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    for (const id of [w.lead.id, w.sub.id, w.reviewerId]) await w.runtime.saveRecordNow(id);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    const report = await w.heard(next);
    expect(report).toContain(`was interrupted in round 1: Kestrel restarted before the review finished, so it ended there. ${AGAIN}`);
    expect(report).not.toContain('with findings');
  });

  it('a review under way when Kestrel stops cleanly is interrupted by the restart too, not stopped by its reviewer', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    await w.runtime.shutdown();
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await next.beginHeldTurns();
    expect(await w.heard(next)).toContain(`was interrupted in round 1: Kestrel restarted before the review finished, so it ended there. ${AGAIN}`);
  });

  const twoRounds = async (turn: Turn): Promise<void> => {
    if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
    else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed', note: 'Guarded.' }] });
    say(turn, 'Handed over.');
  };

  it('is work from its start until it is over, also in the moments no turn runs in it: nothing sees the computer as idle', async () => {
    const w = await ledWorld({ reviewer: twoRounds });
    await w.setWho({ reviewers: [claudeOpus.id] });
    await quiesce(w.workspace, w.claude, w.codex, w.opencode);
    // The author's and the reviewer's rows, read alone as the rule read them before, against the whole answer.
    const rowsOnly = { overlay: (id: string) => w.runtime.overlay(id), goingOn: async () => ({ sessions: new Set<string>(), runs: [] }) };
    const idle = async (live: Parameters<typeof quitCheckNow>[1]) => (await quitCheckNow(w.workspace, live)).working.length === 0;
    expect(await idle(w.runtime)).toBe(true);
    await w.runtime.delegation.startReview(w.sub.id);
    const under = () => w.runtime.delegation.reviewOf(w.sub.id)?.status !== 'done';
    let gaps = 0;
    let missed = 0;
    while (under()) {
      const rows = await idle(rowsOnly);
      const whole = await idle(w.runtime);
      if (under() && rows) gaps++;
      if (under() && whole) missed++;
      await tick();
    }
    expect(gaps).toBeGreaterThan(0);
    expect(missed).toBe(0);
    // Over, with nobody's turn running: what is left is the user's, and holds nothing back.
    await quiesce(w.workspace, w.claude, w.codex, w.opencode);
    expect(await idle(w.runtime)).toBe(true);
  });

  it('whose next round a restart held goes on with it afterwards, once, and is not reported as cut short', async () => {
    const w = await reading(twoRounds);
    const reviews = () => w.claude.turns.filter(isReviewer).length;
    // The restart's last look is behind it when the author, answering round 1, hands the work back.
    const answering = w.codex.script;
    w.codex.script = async (turn) => {
      w.runtime.holdForRestart(Infinity);
      await answering(turn);
    };
    await until(() => w.author.length === 2, 'the author to answer');
    await quiesce(w.workspace, w.claude, w.codex, w.opencode);
    expect(reviews()).toBe(1);
    expect(w.runtime.delegation.reviewOf(w.sub.id)?.status).toBe('reviewing');
    // Kept with the round it is for, by which a cancel meanwhile is told from it.
    expect(w.runtime.recordOf(w.reviewerId)!.queue.items.map((m) => m.roundOf)).toEqual([{ authorId: w.sub.id, round: 2 }]);
    await w.runtime.shutdown();
    const next = w.remake();
    expect(await next.recoverAfterRestart()).toBe(0);
    await next.delegation.recoverReviews();
    await next.beginHeldTurns();
    await until(() => reviewOver(w.told).length === 1, 'the one report of how the review ended');
    const report = reviewOver(w.told)[0]!;
    expect(reviews()).toBe(2);
    expect(report).not.toContain('interrupted');
    expect(report).toContain('is over (2 rounds)');
  });

  it('a review the user stopped, or whose reviewer was stopped or failed, is reported as what happened', async () => {
    const stopped = await reading();
    await stopped.runtime.stopOwnReview(stopped.sub.id, stopped.reviewerId);
    expect(await stopped.heard()).toContain(`was stopped in round 1: The user stopped the review. ${AGAIN}`);

    const reviewer = await reading();
    await until(() => reviewer.runtime.isRunning(reviewer.reviewerId), 'the reviewer to be reading');
    await reviewer.runtime.stop(reviewer.reviewerId);
    expect(await reviewer.heard()).toMatch(/was stopped in round 1: .* was stopped before it finished, so the review ended there\. Nothing was concluded/);

    const failed = await reading(() => Promise.reject(new Error('The connection dropped.')));
    expect(await failed.heard()).toMatch(/failed in round 1: .* failed before it finished, so the review ended there\. Nothing was concluded/);
  });

  it('an interrupted review is told at once, with its card still up, and whoever asked can start it again, which replaces the card', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    for (const id of [w.lead.id, w.sub.id, w.reviewerId]) await w.runtime.saveRecordNow(id);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await until(() => reviewOver(w.told).length === 1, 'the asker to be told');
    const ends = () => next.overlay(w.sub.id)!.messages.flatMap((m) => (m.reviewEnd ? [m.reviewEnd.state] : []));
    const row = async () => (await w.workspace.state()).sessions.find((s) => s.id === w.sub.id)!;
    expect(ends()).toEqual(['open']);
    expect(await row()).toMatchObject({ state: 'attention', note: 'Needs you · Review interrupted' });
    // Another restart owes nobody anything.
    await next.delegation.recoverReviews();
    await next.idle(w.lead.id);
    await next.delegation.startReview(w.sub.id, { askedBy: w.lead.id });
    expect(next.delegation.reviewOf(w.sub.id)).toMatchObject({ status: 'reviewing', round: 1 });
    expect(ends()).toEqual(['closed']);
    expect((await row()).state).toBe('done');
    await next.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
  });

  it('a stopped review whose requester had not been told when Kestrel stopped is told after the restart, once', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    // Kestrel stops after the closed card is stored and before anyone is told.
    const never = vi.spyOn(w.runtime.delegation, 'reviewOver').mockImplementation(async () => undefined);
    await w.runtime.stopOwnReview(w.sub.id, w.reviewerId);
    await until(() => !w.runtime.isRunning(w.reviewerId), 'the reviewer to stop');
    for (const id of [w.lead.id, w.reviewerId]) await w.runtime.saveRecordNow(id);
    expect((await w.workspace.storedDetail(w.sub.id))!.review).toMatchObject({ status: 'done', reportOwed: true });
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await until(() => reviewOver(w.told).length === 1, 'the asker to be told');
    expect(reviewOver(w.told)[0]).toContain('was stopped in round 1');
    await next.delegation.recoverReviews();
    await next.idle(w.lead.id);
    await next.saveRecordNow(w.sub.id);
    never.mockRestore();
    const third = w.remake();
    await third.recoverAfterRestart();
    await third.delegation.recoverReviews();
    await third.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
    expect(third.overlay(w.sub.id)?.messages.flatMap((m) => (m.reviewEnd ? [m.reviewEnd.state] : [])) ?? ['closed']).toEqual(['closed']);
  });

  it('a finished review still owed its report after a restart is told then, and not again when it was given already', async () => {
    const w = await reading(async (turn) => {
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
      say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
    });
    await until(() => reviewOver(w.told).length === 1, 'the one report');
    await w.runtime.idle(w.lead.id);
    await w.runtime.saveRecordNow(w.lead.id);
    // The author as it was stored before it was known to be told.
    const owe = async (runtime: typeof w.runtime) => {
      const rec = runtime.recordOf(w.sub.id)!;
      rec.review = { ...rec.review!, reportOwed: true };
      await runtime.saveRecordNow(w.sub.id);
    };
    await owe(w.runtime);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await next.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
    expect(next.delegation.reviewOf(w.sub.id)!.reportOwed).toBeUndefined();
    // And one that never was given.
    next.recordOf(w.lead.id)!.receipts = [];
    await next.saveRecordNow(w.lead.id);
    await owe(next);
    const third = w.remake();
    await third.recoverAfterRestart();
    await third.delegation.recoverReviews();
    await until(() => reviewOver(w.told).length === 2, 'the asker to be told');
    expect(reviewOver(w.told)[1]).toContain('nothing must change');
  });

  it('a restart right after the requester was given a stopped review’s report, before that is stored with the author, tells it once', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    // Kestrel stops with the report written to the requester's inbox: nothing of the author's is stored after that.
    const real = w.workspace.setDetail.bind(w.workspace);
    let given = false;
    const cut = vi.spyOn(w.workspace, 'setDetail').mockImplementation(async (id, ...rest) => {
      if (!given || id !== w.sub.id) await real(id, ...rest);
      if (id === w.lead.id && JSON.stringify((await w.workspace.storedDetail(id))!.inbox).includes('was stopped in round 1')) given = true;
    });
    const wake = vi.spyOn(w.runtime.delegation, 'wakeIfIdle').mockImplementation(async () => undefined);
    await w.runtime.stopOwnReview(w.sub.id, w.reviewerId);
    await until(() => given && !w.runtime.isRunning(w.reviewerId), 'the report to be in the inbox');
    await w.runtime.saveRecordNow(w.reviewerId);
    expect(reviewOver(w.told)).toHaveLength(0);
    expect((await w.workspace.storedDetail(w.sub.id))!.review).toMatchObject({ status: 'done', reportOwed: true });
    // A stopped Kestrel writes nothing more: a save it still had waiting would put the report back in the inbox once it was read.
    const dies = (runtime: SessionRuntime) => { for (const [, rec] of runtime.liveRecords()) clearTimeout(rec.persistTimer ?? undefined); };
    dies(w.runtime);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await next.delegation.releaseWakes();
    await until(() => reviewOver(w.told).length > 0, 'the asker to be told');
    await next.idle(w.lead.id);
    expect(w.told.join('\n').split('was stopped in round 1')).toHaveLength(2);
    // And once more, with the report read by its agent already and still owed by the author's stored record.
    await next.saveRecordNow(w.lead.id);
    expect((await w.workspace.storedDetail(w.sub.id))!.review).toMatchObject({ reportOwed: true });
    dies(next);
    const third = w.remake();
    await third.recoverAfterRestart();
    await third.delegation.recoverReviews();
    await third.delegation.releaseWakes();
    await third.idle(w.lead.id);
    expect(w.told.join('\n').split('was stopped in round 1')).toHaveLength(2);
    wake.mockRestore();
    cut.mockRestore();
  });
});
