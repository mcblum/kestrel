// A review of one of the caller's own sessions' work on another computer of the account, asked for by naming it
// (issue 141; Matt, 2026-11-30: "I do think we need to treat a session as a session, even if it's across
// workstations."). `delegate` with role "review" and `session` is checked on the asking computer by `archiveScope`,
// started there by `session.reviewBy` through that computer's own start (its reviewers, its Who does what, its rounds,
// its checks), and the asker hears once how it ended, through the held reports (`session.report` as `review`). Between
// two real desks; each desk's agents are one fake, so the reviewer's turns are told apart by their first words.
import { describe, expect, it, vi } from 'vitest';
import { notReached, olderThere, withoutParent } from '@kestrel/agent-contract/delegation';
import { notThatSessionsProject, notTheirSessionToReview, notYourSessionToReview, reviewAlreadyUnderWay, writerAtWork } from '../shared/review-of-session.ts';
import { cleanWhoDoesWhat } from '@kestrel/agent-contract';
import { until } from '../test-agent.ts';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { childThere } from './across-test-support.ts';
import { reviewDesks, codexX, isReviewer, say, reviewOver, cards, world } from './review-across-test-support.ts';

reviewDesks();

describe('a review of one of the caller\'s sessions on another computer, asked for by naming it', () => {
  it('starts there at once with no card on either computer, picked by that computer\'s Who does what, and the asker hears once how it ended', async () => {
    const w = await world();
    await w.finish();
    const answer = await w.ask({ role: 'review', session: w.away() });
    expect(answer.isError).toBeUndefined();
    expect(answer.text).toBe(`Started a review of the work of "Screenshots" (${w.away()}) on Mac mini: Codex X (Codex) reviews it in that session's worktree there, without changing it, in up to 2 rounds passed between it and that session as the author. The user decides on the findings in that session. You will receive one message when the review is over, saying how it ended. Do not review or fix that work yourself meanwhile; end your turn if you have nothing else to do.`);
    // The review is the named session's there, asked for by the lead on the laptop.
    const review = w.mini.runtime.delegation.reviewOf(w.away())!;
    expect(review).toMatchObject({ reviewer: 'Codex X (Codex)', askedBy: w.lead.id, askedFrom: { title: w.lead.title, machine: { id: w.laptop.id(), name: 'MacBook Pro' } } });
    expect(w.mini.runtime.recordOf(review.reviewerId)?.guest).toEqual({ hostId: w.away(), role: 'review', writes: false });
    expect(cards(w.laptop, w.lead.id)).toEqual([]);
    expect(cards(w.mini, w.away())).toEqual([]);
    // Over: one report, as the asker, though the lead is also the parent there.
    await until(() => reviewOver(w.laptop).length === 1, 'the one report of how the review ended');
    expect(reviewOver(w.laptop)[0]!.text).toMatch(new RegExp(`^\\[Kestrel\\] You asked for a review of the work of the session "Screenshots" \\(${w.away()}\\), and the review of its work by Codex X \\(Codex\\)`));
    await w.mini.runtime.elsewhereReports.flush();
    expect(reviewOver(w.laptop)).toHaveLength(1);
    expect(w.laptop.fake.turns.filter((t) => t.text.includes(w.away()) && t.text.includes('review'))).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
  });

  it('a review cut short there says so and why to the asker here, never only that it had findings', async () => {
    const w = await world({ reviewer: () => { throw new Error('The model went away.'); } });
    await w.finish();
    await w.ask({ role: 'review', session: w.away() });
    const end = () => shownReviewEnd(w.mini.runtime.overlay(w.away())?.messages);
    await until(() => !!end(), 'the review ends early there');
    await w.mini.runtime.reviewEnds.act(w.away(), end()!.id, 'close');
    await until(() => reviewOver(w.laptop).length === 1, 'the asker hears');
    expect(reviewOver(w.laptop)[0]!.text).toContain('failed in round 1: Codex X (Codex) failed before it finished, so the review ended there. Nothing was concluded, and it can be started again.');
    // That computer restarts with the report sent and the session it is about not yet stored as told: it is sent again, and given once.
    const rec = w.mini.runtime.recordOf(w.away())!;
    // To the session that started it, whose link stands for good: a request answered once is refused there anyway.
    const { askedBy: _by, askedFrom: _from, ...review } = rec.review!;
    rec.review = { ...review, reportOwed: true };
    await w.mini.runtime.saveRecordNow(w.away());
    const sent = vi.spyOn(w.mini.runtime.elsewhereReports, 'keep');
    await w.mini.runtime.delegation.recoverReviews();
    await until(() => sent.mock.calls.length === 1, 'the report to be sent again');
    await sent.mock.results[0]!.value;
    await w.mini.runtime.elsewhereReports.settled();
    await w.laptop.settle();
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('failed in round 1'))).toHaveLength(1);
  });

  it('a review’s report not yet stored to be sent stays owed, so a restart in between tells the asker here, once', async () => {
    const w = await world({ reviewer: () => { throw new Error('The model went away.'); } });
    await w.finish();
    let fail = () => undefined as void;
    const cut = new Promise<void>((_, reject) => (fail = () => reject(new Error('disk full'))));
    const storing = vi.spyOn(w.mini.runtime.elsewhereReports, 'keep').mockImplementationOnce(() => cut);
    await w.ask({ role: 'review', session: w.away() });
    await until(() => storing.mock.calls.length === 1, 'the report to be on its way to the outbox');
    // As a stop here would find it, with everything of the author's written.
    await w.mini.runtime.saveRecordNow(w.away());
    expect((await w.mini.workspace.storedDetail(w.away()))!.review).toMatchObject({ status: 'done', reportOwed: true });
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    // Nobody looks at it a second time meanwhile.
    await w.mini.runtime.delegation.reviewOver(w.away());
    expect(storing).toHaveBeenCalledTimes(1);
    fail();
    await w.mini.settle();
    expect(w.mini.runtime.delegation.reviewOf(w.away())!.reportOwed).toBe(true);
    await w.mini.runtime.delegation.recoverReviews();
    await until(() => reviewOver(w.laptop).length === 1, 'the asker hears');
    await w.mini.settle();
    expect(w.mini.runtime.delegation.reviewOf(w.away())!.reportOwed).toBeUndefined();
    await w.mini.runtime.delegation.recoverReviews();
    await w.mini.settle();
    await w.laptop.settle();
    expect(reviewOver(w.laptop)).toHaveLength(1);
  });

  it('the report held while the asker\'s computer is away is delivered once it is back, and only once', async () => {
    let release = () => undefined as void;
    const w = await world({
      reviewer: async (turn) => {
        await new Promise<void>((resolve) => (release = resolve));
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
        say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
      },
    });
    await w.finish();
    await w.ask({ role: 'review', session: w.away() });
    await until(() => w.mini.fake.turns.some(isReviewer), 'the reviewer works there');
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    release();
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.some((x) => x.as === 'review'), 'the report is held there');
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(1);
    expect(reviewOver(w.laptop)).toEqual([]);
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => reviewOver(w.laptop).length === 1, 'the asker hears');
    // Sent again, the same report is not delivered twice.
    const delivered = (await w.laptop.workspace.elsewhere()).delivered.at(-1)!;
    const again = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: delivered, fromId: w.away(), toId: w.lead.id, as: 'review', text: 'again' });
    expect(again).toMatchObject({ ok: true, result: { delivered: false } });
    expect(reviewOver(w.laptop)).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
  });
});

describe('what a review asked for on another computer refuses', () => {
  it('a session there that is not the caller\'s: checked here, and nothing is asked of that computer', async () => {
    const w = await world();
    await w.finish();
    const own = await w.mini.runtime.start({ agent: 'claude', projectId: (await w.mini.workspace.state()).projects[0]!.id, prompt: 'mine', permission: 'auto' });
    await w.mini.settle();
    await w.mini.desk.held!.run();
    await w.laptop.desk.replica!.run();
    await until(async () => (await w.laptop.workspace.view()).sessions.some((s) => s.id === own.id), 'the laptop reads its head');
    const asked: string[] = [];
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async (m, op, args, o) => (asked.push(op), port.ask(m, op, args, o)) });
    const r = await w.ask({ role: 'review', session: own.id });
    expect(r).toMatchObject({ isError: true, text: notYourSessionToReview(own.title) });
    expect(asked).not.toContain('session.reviewBy');
  });

  it('a session there the other computer does not know as the caller\'s: checked again there, refused with its reason', async () => {
    const w = await world();
    await w.finish();
    await w.mini.workspace.updateElsewhere((r) => withoutParent(r, w.away()));
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: `Mac mini refused it: ${notTheirSessionToReview('Screenshots', w.lead.title)}` });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect(w.mini.runtime.delegation.reviewOf(w.away())).toBeNull();
  });

  it('still working there', async () => {
    const w = await world();
    // It says running while its worktree is still being made, and is refused for having none until then.
    await until(async () => !!(await childThere(w.mini, w.away()))?.worktreePath, 'its worktree is made there');
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: 'Mac mini refused it: "Screenshots" is still working. Ask for the review when it has finished.' });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
  });

  it('nothing changed there; the project, when given, is that session\'s as the account names it', async () => {
    const w = await world({ writes: false });
    await w.finish();
    expect(await w.ask({ role: 'review', session: w.away(), project: 'Elsewhere' })).toMatchObject({ isError: true, text: notThatSessionsProject('Screenshots', 'Shop') });
    const r = await w.ask({ role: 'review', session: w.away(), project: 'Shop' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(new RegExp(`^Mac mini refused it: "Screenshots" \\(${w.away()}\\) has changed nothing against its base`));
  });

  it('nobody set to review there, whatever is set here', async () => {
    const w = await world();
    await w.finish();
    await w.mini.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX], reviewers: [], instruction: '' }, () => 'x'));
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: 'Mac mini refused it: No agent is set to review. Choose one in Settings → Models & roles → Who does what.' });
  });

  it('already under way there; the first review\'s report is still expected here', async () => {
    let release = () => undefined as void;
    const w = await world({
      reviewer: async (turn) => {
        await new Promise<void>((resolve) => (release = resolve));
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
        say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
      },
    });
    await w.finish();
    await w.ask({ role: 'review', session: w.away() });
    await until(() => w.mini.fake.turns.some(isReviewer), 'the reviewer works there');
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: `Mac mini refused it: ${reviewAlreadyUnderWay('Screenshots', w.away())}` });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([expect.objectContaining({ whoId: w.lead.id, targetId: w.away(), as: 'review' })]);
    release();
    await until(() => reviewOver(w.laptop).length === 1, 'the first review\'s report still arrives');
  });

  it('a part of the work still being written there by a guest', async () => {
    const w = await world();
    await w.finish();
    w.mini.fake.hold = true;
    const guest = await w.mini.runtime.delegation.startRole(w.away(), 'build', 'Polish the shots.');
    await until(async () => (await childThere(w.mini, guest.id))?.state === 'running', 'the build part runs there');
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: `Mac mini refused it: ${writerAtWork('Screenshots', { title: guest.title, id: guest.id, role: 'build' })}` });
  });

  it('a computer that cannot be reached: nothing is sent or kept to send', async () => {
    const w = await world();
    await w.finish();
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'Mac mini did not answer.' }) });
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: notReached('delegate', 'Screenshots', 'Mac mini', 'Mac mini did not answer.') });
    const record = await w.laptop.workspace.elsewhere();
    expect(record.expects).toEqual([]);
    expect(record.outbox).toEqual([]);
  });

  it('a computer whose Kestrel does not know the operation: the update it needs, in plain words', async () => {
    const w = await world();
    await w.finish();
    const port = w.laptop.runtime.elsewhere!;
    // What a computer from before answers, word for word as 0.0.34's list says of an operation it does not have.
    w.laptop.runtime.useElsewhere({ ...port, ask: async (m, op, args, o) => (op === 'session.reviewBy' ? { ok: false, reached: true, reason: `A phone cannot ask for "${op}": it is not something Kestrel Connect does.` } : port.ask(m, op, args, o)) });
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: olderThere('delegate', 'Screenshots', 'Mac mini') });
    expect(r.text).toBe('"Screenshots" runs on Mac mini, whose Kestrel is older than this computer\'s and cannot take delegate for a session there. Nothing was sent or done there. Tell the user Kestrel on Mac mini must be updated first.');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
  });
});
