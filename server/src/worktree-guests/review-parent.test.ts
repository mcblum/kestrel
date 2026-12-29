// What the session that delegated reviewed work hears of its review (shared/worktree-guests.ts, delegation.ts).
import { describe, expect, it } from 'vitest';
import { openCardsOf } from '@kestrel/agent-contract/sessions';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { until } from '../test-agent.ts';
import { guestSessions, world, quiet } from './guests-test-support.ts';

guestSessions();

// Matt, 2026-11-29: an orchestrator was woken by every round of its child's review, and each time said nothing was
// new. A turn of a review under way is a step of it: the delegate parent hears once, when the review is over.
describe('what the delegate parent of a reviewed session hears', () => {
  /** An OpenCode orchestrator that delegated "Add the average" to a Claude session; the reviewer is Codex. */
  async function delegated(rounds: 'findings' | 'clean') {
    const w = await world();
    const { claude, codex, opencode, runtime, project, sessions } = w;
    const parent: string[] = [];
    let delegatedAnswer: unknown;
    opencode.script = async (turn) => {
      if (turn.n === 1) delegatedAnswer = await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Add the average', agent: 'claude' }] });
      else parent.push(turn.text);
    };
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Logs a secret.', priority: 'medium', blocking: false }] });
      else if (rounds === 'clean') await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'fixed' }, { id: 'f3', status: 'fixed' }] });
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The debug log still includes the credential.' }, { id: 'f3', status: 'open', note: 'The regression case still lacks coverage.' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => {
      author.push(turn.text);
      turn.emit({ type: 'message', id: `a${turn.n}`, text: turn.n === 1 ? 'Added the average.' : `Worked on the findings (turn ${turn.n}).`, delta: '', done: true });
    };
    const orchestrator = await runtime.start({ agent: 'opencode', projectId: project.id, prompt: 'Orchestrate', permission: 'auto' });
    await quiet(async () => (await sessions()).some((s) => s.agent === 'claude'), `the delegated session (${JSON.stringify(delegatedAnswer)})`);
    const child = (await sessions()).find((s) => s.agent === 'claude')!;
    // The delegated work itself is reported as before: the parent hears it finished.
    await quiet(() => parent.length === 1, 'the parent to hear the work finished');
    expect(parent[0]).toContain('[Kestrel] Your delegated session "Add the average"');
    expect(parent[0]).toContain('Its last message: Added the average.');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    return { ...w, parent, author, child, orchestrator };
  }

  it('settles a partial delegated submission without a second client request and refuses replay after reload', async () => {
    const { runtime, workspace, parent, author, child, restarted } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    const messages = () => runtime.overlay(child.id)!.messages;
    await quiet(() => !!shownReviewEnd(messages()), 'the delegated decision');
    const id = shownReviewEnd(messages())!.end.card!;
    expect(openCardsOf(messages())?.reviews?.[0]?.cardId).toBe(id);
    await runtime.findingActions.fix(child.id, id, ['f1'], {}, { f2: 'Keep this as is.' });
    await runtime.idle(child.id);
    expect(shownReviewEnd(messages())).toBeNull();
    await quiet(() => parent.length === 2, 'a single report to the parent');
    const saved = (await workspace.storedDetail(child.id))!;
    expect(openCardsOf(saved.messages, saved.reviewCards)?.reviews).toBeUndefined();
    const next = await restarted();
    await next.recordFor(child);
    expect(shownReviewEnd(next.overlay(child.id)!.messages)).toBeNull();
    await expect(next.findingActions.fix(child.id, id, ['f1'], {}, { f2: 'Keep this as is.' })).rejects.toThrow(/already/);
    expect(author).toHaveLength(3);
  });

  it('hears nothing of a two-round review with findings until the user decided on them, then once, after the fixing turn, with the outcome', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await quiet(() => runtime.delegation.reviewOf(child.id)?.status === 'done', 'the review to end');
    await runtime.idle(child.id);
    expect(author).toHaveLength(2); // the work, then its answer to round 1: a step of the review
    expect(parent).toHaveLength(1);
    const roundId = runtime.overlay(child.id)!.messages.findLast((m) => m.roundFindings)!.id!;

    // One finding asked for alone: the card still has two undecided, so its turn is a step of the review too.
    await runtime.findingActions.act(child.id, roundId, 'f1', 'fix');
    await quiet(() => author.length === 3, 'the fix turn');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(1);

    // The rest in one message: nothing is left to decide, so the parent hears once, when that turn is done.
    await runtime.findingActions.fix(child.id, roundId, ['f2', 'f3']);
    await quiet(() => parent.length === 2, 'the one report of how the review ended');
    expect(author).toHaveLength(4);
    expect(author[3]).toContain('Please fix these 2 findings');
    expect(parent[1]).toContain('[Kestrel] Your delegated session "Add the average"');
    expect(parent[1]).toContain('finished, and the review of its work by Critic (Codex) is over (2 rounds) with findings: the user asked for 3 to be fixed, and it worked on them');
    expect(parent[1]).toContain('Its last message: Worked on the findings (turn 4).');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);

    // Over and reported: a later fix the user asks for is theirs, as any turn they start.
    await runtime.findingActions.act(child.id, roundId, 'f1', 'restore').catch(() => undefined);
    await runtime.reply(child.id, 'One more thing.');
    await quiet(() => author.length === 5, 'the user\'s own turn');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(2);
  });

  it('hears only after the fix turn when the fix asked for from the review-end card waited in the queue (issue 138)', async () => {
    const { claude, runtime, parent, author, child, orchestrator } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await until(() => runtime.delegation.reviewOf(child.id)?.status === 'done' && shownReviewEnd(runtime.overlay(child.id)?.messages) !== null, 'the review to end with its card shown');
    await runtime.idle(child.id);
    const { id: endId } = shownReviewEnd(runtime.overlay(child.id)!.messages)!;
    // The author's agent takes nothing mid-turn: what is sent while it works waits for its turn to end.
    let release: () => void = () => undefined;
    claude.script = async (turn) => {
      author.push(turn.text);
      if (author.length === 3) await new Promise<void>((r) => (release = r));
      turn.emit({ type: 'message', id: `a${turn.n}`, text: `Worked on the findings (turn ${author.length}).`, delta: '', done: true });
    };
    await runtime.reply(child.id, 'Look at the logging too.');
    await until(() => author.length === 3, 'the author to be working');
    expect(await runtime.reviewEnds.act(child.id, endId, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    expect(author).toHaveLength(3);
    release();
    await until(() => author.length === 4, 'the queued fix to reach the author');
    await until(() => parent.length === 2, 'the one report of how the review ended');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    // One report, and it is of the turn that fixed: not of the turn the fix waited behind.
    expect(parent).toHaveLength(2);
    expect(author[3]).toContain('Please fix this finding');
    expect(parent[1]).toContain('Its last message: Worked on the findings (turn 4).');
  });

  it('hears at once on Carry on when only a peer\'s note waits in the idle author\'s queue (issue 138)', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await until(() => runtime.delegation.reviewOf(child.id)?.status === 'done' && shownReviewEnd(runtime.overlay(child.id)?.messages) !== null, 'the review to end with its card shown');
    await runtime.idle(child.id);
    const { id: endId } = shownReviewEnd(runtime.overlay(child.id)!.messages)!;
    // A note to an idle session is kept for its next turn and starts none: it is no step of the review.
    expect(await runtime.note(child.id, 'The branch was renamed.', { sessionId: orchestrator.id, title: 'Orchestrate', body: 'The branch was renamed.', kind: 'note' })).toBe('next-turn');
    const turns = author.length;
    expect(await runtime.reviewEnds.act(child.id, endId, 'close')).toMatchObject({ state: 'closed' });
    await until(() => parent.length === 2, 'the one report of how the review ended');
    expect(parent[1]).toContain('the review of its work by Critic (Codex) is over');
    expect(author).toHaveLength(turns);
    expect(runtime.delegation.reviewOf(child.id)?.reportOwed).toBeUndefined();
    await runtime.idle(orchestrator.id);
  });

  it('sends a finding once when it is asked for from the review-end card and the round card at the same moment (issue 138)', async () => {
    const { runtime, author, child } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await until(() => runtime.delegation.reviewOf(child.id)?.status === 'done' && shownReviewEnd(runtime.overlay(child.id)?.messages) !== null, 'the review to end with its card shown');
    await runtime.idle(child.id);
    const { id: endId, end } = shownReviewEnd(runtime.overlay(child.id)!.messages)!;
    const sent = author.length;
    const both = await Promise.allSettled([runtime.reviewEnds.act(child.id, endId, 'fix', ['f1']), runtime.findingActions.fix(child.id, end.card!, ['f1', 'f2'])]);
    // The review-end card marks f1 as asked for before its message goes (saved first, 2026-12-10), so the round card's
    // request finds f1 taken and asks only for f2; either way f1 goes once.
    expect(both[0].status).toBe('fulfilled');
    if (both[1].status === 'rejected') expect(String(both[1].reason)).toContain('That is being sent.');
    else expect(both[1].value.map((f) => f.id)).toEqual(['f1', 'f2']);
    await runtime.idle(child.id);
    expect(author.slice(sent).filter((t) => t.includes('Divides by zero.'))).toHaveLength(1);
  });

  it('hears once, at the end, when a review ends clean after a round the author answered', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('clean');
    await runtime.delegation.startReview(child.id);
    await quiet(() => parent.length === 2, 'the one report of how the review ended');
    expect(runtime.delegation.reviewOf(child.id)).toMatchObject({ status: 'done', verdict: 'clean' });
    expect(runtime.delegation.reviewOf(child.id)?.reportOwed).toBeUndefined();
    expect(author).toHaveLength(2);
    expect(parent[1]).toContain('finished, and the review of its work by Critic (Codex) is over (2 rounds): nothing must change.');
    expect(parent[1]).toContain('Its last message: Worked on the findings (turn 2).');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(2);
  });

  it('is not woken by the turn an agreed review waited for: it hears once, when that review is over', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('clean');
    // The review was agreed while the child was on a turn (the review card's Start): it starts when the turn ends.
    (runtime as unknown as { reviewsWaiting: Map<string, boolean> }).reviewsWaiting.set(child.id, false);
    await runtime.reply(child.id, 'One more change, please.', {}, { fromAgent: true });
    await until(() => parent.length === 2, 'the one report of how the review ended');
    expect(parent[1]).toContain('the review of its work by Critic (Codex) is over');
    expect(author.length).toBeGreaterThanOrEqual(3);
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(2);
  });

  it('hears once when the user carries on from the card that stays, without asking for a fix', async () => {
    const { runtime, parent, child } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await quiet(() => runtime.delegation.reviewOf(child.id)?.status === 'done', 'the review to end');
    await runtime.idle(child.id);
    expect(parent).toHaveLength(1);
    const endId = runtime.overlay(child.id)!.messages.find((m) => m.reviewEnd)!.id!;
    await runtime.reviewEnds.act(child.id, endId, 'close');
    await quiet(() => parent.length === 2, 'the one report of how the review ended');
    expect(parent[1]).toContain('with findings: 3 left open: Finding 1 (Divides by zero.); Finding 2 (Logs a secret.); Finding 3 (No test.)');
  });
});
