// A review in rounds of a session's work, done as a guest in its worktree (shared/worktree-guests.ts, delegation.ts).
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { describe, expect, it, vi } from 'vitest';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { until } from '../test-agent.ts';
import type { Agent } from '@kestrel/agent-contract/core';
import { PullRequestStore } from '../pull-requests/store.ts';
import { guestSessions, who, world, quiet } from './guests-test-support.ts';

guestSessions();

describe('a review of a session’s work', () => {
  // Matt, 2026-11-24: a Codex reviewer used its own review skill and answered in text ending "VERDICT: FIX FIRST",
  // and the user saw only a warning line. What the user sees are findings, whatever the reviewer's agent.
  it.each(['codex', 'claude', 'opencode'] as const)('takes no text-only round from a %s reviewer: asks once, then shows its words as an unstructured finding, and ends with a card that stays', async (agent) => {
    const w = await world(agent);
    const { runtime, project, sessions, notices, edit } = w;
    const authorAgent: Agent = agent === 'claude' ? 'codex' : 'claude';
    const reviewer: { directory?: string; edit?: unknown; texts: string[] } = { texts: [] };
    w[agent].script = async (turn) => {
      reviewer.texts.push(turn.text);
      reviewer.directory = turn.options.directory;
      reviewer.edit ??= await edit(turn, 'App.tsx');
      const asked = turn.text.includes('Your findings came only as text');
      turn.emit({ type: 'message', id: `r${turn.n}`, text: asked ? 'I listed them above.\n\nVERDICT: FIX FIRST' : `I used the review skill. 1. app.ts:3 still divides by zero (look ${turn.n}).\n\nVERDICT: FIX FIRST`, delta: '', done: true });
    };
    const author: string[] = [];
    w[authorAgent].script = (turn) => {
      author.push(turn.text);
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Guarded the division in abc1234.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: authorAgent, projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);

    const started = await runtime.delegation.startReview(session.id);
    expect(started).toMatchObject({ round: 1, rounds: 2, status: 'reviewing' });
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow('is already reviewing this work.');
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');

    const worktree = (await sessions()).find((s) => s.id === session.id)!.worktreePath;
    expect(reviewer.directory).toBe(worktree);
    expect(reviewer.edit).toMatchObject({ allow: false, message: expect.stringContaining('a reviewer does not change files') });
    expect(reviewer.texts[0]).toMatch(/^You are reviewing the work of the session "Add the average"/);
    expect(reviewer.texts[0]).toContain('This is required, whatever else you use to review (a review skill or command of your own included)');
    // Each round's text-only answer was not taken: the reviewer was asked once to hand the findings over.
    expect(reviewer.texts[1]).toContain('Your findings came only as text');
    expect(reviewer.texts[2]).toContain('The author acted on your findings. It says: Guarded the division in abc1234.');
    expect(reviewer.texts[2]).toContain('in its earlier field say what became of every finding of the round before');
    expect(reviewer.texts[3]).toContain('and in earlier what became of each finding of the round before');
    expect(reviewer.texts).toHaveLength(4);

    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => m.roundFindings!);
    expect(rounds).toHaveLength(2);
    // Round 1: the reviewer's words, whole, as one finding marked unstructured, with why.
    expect(rounds[0]!.findings).toEqual([expect.objectContaining({ id: 'f1', priority: 'high', blocking: true, unstructured: expect.stringContaining('asked twice'), detail: expect.stringContaining('app.ts:3 still divides by zero (look 1)') })]);
    expect(author[1]).toContain('its findings come with this message');
    // Round 2: round 1's finding carried forward, the same one, beside the new words; nobody said what became of it.
    expect(rounds[1]!.findings.map((f) => [f.id, f.since])).toEqual([['f1', 1], ['f2', undefined]]);
    expect(rounds[1]!.findings[1]!.detail).toContain('look 3');
    expect(rounds[1]!.earlier).toEqual([expect.objectContaining({ id: 'f1', status: 'unknown' })]);
    expect(rounds[1]!.at).toBe('r4');
    // Round 1 was passed between reviewer and author; round 2's are the findings as they finally stand.
    expect(rounds.map((r) => r.final)).toEqual([undefined, true]);
    expect(author).toHaveLength(2); // the last round's findings are the user's to weigh, not another turn

    // The end: a card that stays, not a warning line, and the session needs the user.
    const end = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd);
    expect(end?.reviewEnd).toMatchObject({ reviewerId: started.reviewerId, rounds: 2, card: `round-findings-${started.reviewerId}-2`, at: 'r4', state: 'open' });
    expect(notices(session.id).join(' ')).not.toContain('still has findings');
    expect((await sessions()).find((s) => s.id === session.id)).toMatchObject({ state: 'attention', note: 'Needs you · Review findings' });
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, status: 'done', verdict: 'findings', summary: expect.stringContaining('look 3') });
  });

  it('carries a finding the reviewer still holds into the next round as the same finding, with what the author says it fixed and where', async () => {
    const { claude, codex, runtime, project } = await world();
    const handed: unknown[] = [];
    codex.script = async (turn) => {
      const tools = turn.options.tools;
      if (turn.n === 1) {
        handed.push(await tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true, refs: [{ path: 'app.ts', line: 3 }] }, { brief: 'No test.', priority: 'low', blocking: false }] }));
      } else {
        // Leaving a finding of the round before unaccounted for is refused, with which.
        handed.push(await tools.postReview({ verdict: 'request_changes', summary: 'One left.', findings: [] }).catch((e: Error) => e.message));
        handed.push(await tools.postReview({ verdict: 'request_changes', summary: 'One left, one new.', earlier: [{ id: 'f1', status: 'open', author_says_fixed: true, commit: 'abc1234', note: 'Zero still reaches it.' }, { id: 'f2', status: 'fixed', author_says_fixed: true, commit: 'abc1234' }], findings: [{ brief: 'The fix logs the count.', priority: 'medium', blocking: false }] }));
      }
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Finding 1: fixed in abc1234. Finding 2: fixed in abc1234.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id, { comment: true });
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');

    expect(JSON.stringify(handed[1])).toContain('Say in earlier what became of f1 (\\"Divides by zero.\\"), f2 (\\"No test.\\") from the round before');
    expect(handed[2]).toMatchObject({ text: expect.stringContaining('Handed over: 2 findings (1 still open from the round before) for round 2 of 2') });
    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => m.roundFindings!);
    expect(rounds[1]!.findings.map((f) => [f.id, f.brief, f.since ?? null])).toEqual([
      ['f1', 'Divides by zero.', 1],
      ['f3', 'The fix logs the count.', null],
    ]);
    expect(rounds.map((r) => r.final)).toEqual([undefined, true]);
    expect(rounds[1]!.earlier).toEqual([
      { id: 'f1', brief: 'Divides by zero.', priority: 'high', status: 'open', claimed: true, commit: 'abc1234', note: 'Zero still reaches it.' },
      { id: 'f2', brief: 'No test.', priority: 'low', status: 'fixed', claimed: true, commit: 'abc1234' },
    ]);
    // Asked from the Create pull request form (comment: true): the same card stays at the end.
    expect(runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)?.reviewEnd).toMatchObject({ state: 'open', card: rounds[1] && expect.stringContaining('-2') });
    expect(runtime.delegation.reviewOf(session.id)?.summary).toContain('Finding 1: still open, though the author says it fixed it in abc1234. Zero still reaches it.');
  });

  it('lets the user ask for chosen findings to be fixed, dismiss one, and carry on, from the card that stays', async () => {
    const { claude, codex, runtime, project, sessions, workspace } = await world();
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Three problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Logs a secret.', priority: 'medium', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The debug log still includes the credential.' }, { id: 'f3', status: 'open', note: 'The regression case still lacks coverage.' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => {
      author.push(turn.text);
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Did what I could.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    const endId = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)!.id!;
    const roundId = runtime.overlay(session.id)!.messages.findLast((m) => m.roundFindings)!.id!;

    // Dismissing is the finding's own action on its round's card; the card that stays reads from there.
    // New findings are numbered highest priority first: f1 high, f2 medium, f3 low ("No test.").
    await runtime.findingActions.act(session.id, roundId, 'f3', 'dismiss');
    await expect(runtime.reviewEnds.act(session.id, endId, 'fix', ['f3'])).rejects.toThrow('not open on this card any more');
    await expect(runtime.reviewEnds.act(session.id, endId, 'fix', [])).rejects.toThrow('Choose the findings to be fixed first.');
    await runtime.reviewEnds.act(session.id, endId, 'fix', ['f1', 'f2']);
    await quiet(() => author.length === 3, 'the author to be asked');
    expect(author[2]).toMatch(/^Please fix these 2 findings from Critic \(Codex\)'s review:/);
    expect(author[2]).toContain('Finding 1 · High priority · Blocks. Divides by zero.');
    expect(author[2]).toContain('Finding 2 · Medium priority · Blocks. Logs a secret.');
    expect(author[2]).toContain('The empty input path still divides by zero.');
    expect(author[2]).not.toContain('The regression case still lacks coverage.');
    expect(author[2]).not.toContain('No test.');
    const round = runtime.overlay(session.id)!.messages.find((m) => m.id === roundId)!.roundFindings!;
    expect(round.findings.filter((f) => f.fixAsked).map((f) => f.id)).toEqual(['f1', 'f2']);
    // Nothing is left to decide on it (one dismissed, a fix asked for the rest): it left by itself (Matt, 2026-11-28).
    expect(runtime.overlay(session.id)!.messages.find((m) => m.id === endId)!.reviewEnd!.state).toBe('closed');
    await expect(runtime.reviewEnds.act(session.id, endId, 'fix', ['f1'])).rejects.toThrow('A fix was asked for already');

    // Carrying on: the card leaves the foot and the session no longer needs the user for it; Undo brings it back.
    await runtime.idle(session.id);
    const revision = () => runtime.overlay(session.id)!.messages.find(m => m.id === endId)!.reviewRevision;
    const closedRevision = revision();
    await workspace.setState(session.id, 'attention', 'Needs you · Review findings');
    expect(await runtime.reviewEnds.act(session.id, endId, 'close')).toMatchObject({ state: 'closed' });
    expect(revision()).toBe(closedRevision);
    expect((await sessions()).find((s) => s.id === session.id)?.state).toBe('done');
    expect(await runtime.reviewEnds.act(session.id, endId, 'reopen')).toMatchObject({ state: 'open' });
    await expect(runtime.reviewEnds.act(session.id, 'nope', 'close')).rejects.toThrow('There is no such review card in this session.');
  });

  it('leaves once a fix is asked for from it, chosen or not; on its round card it leaves once nothing is left to decide (Matt, 2026-11-30)', async () => {
    const { claude, codex, runtime, project, sessions, workspace } = await world();
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Three problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Logs a secret.', priority: 'medium', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The debug log still includes the credential.' }, { id: 'f3', status: 'open', note: 'The regression case still lacks coverage.' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'On it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    const endId = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)!.id!;
    const roundId = runtime.overlay(session.id)!.messages.findLast((m) => m.roundFindings)!.id!;
    const state = () => runtime.overlay(session.id)!.messages.find((m) => m.id === endId)!.reviewEnd!.state;

    // Asked for one of three from this card: it leaves all the same (the others stay on the round's card).
    expect(await runtime.reviewEnds.act(session.id, endId, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    await runtime.idle(session.id);
    // Shown again: a fix asked for on its round's card leaves one undecided, so it stays.
    expect(await runtime.reviewEnds.act(session.id, endId, 'reopen')).toMatchObject({ state: 'open' });
    await runtime.findingActions.act(session.id, roundId, 'f2', 'fix');
    await runtime.idle(session.id);
    expect(state()).toBe('open');
    // The last undecided one dismissed on the round card: it leaves as Carry on makes it, the attention note settled too.
    await workspace.setState(session.id, 'attention', 'Needs you · Review findings');
    await runtime.findingActions.act(session.id, roundId, 'f3', 'dismiss');
    expect(state()).toBe('closed');
    expect((await sessions()).find((s) => s.id === session.id)?.state).toBe('done');
    // Its x on a card already gone is not refused.
    expect(await runtime.reviewEnds.act(session.id, endId, 'close')).toMatchObject({ state: 'closed' });
  });

  it('leaves when one of two findings is asked for, keeps the other open on the round card, and stays gone after the fix turn (issue 138)', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => {
      author.push(turn.text);
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    const messages = () => runtime.overlay(session.id)!.messages;
    const shown = shownReviewEnd(messages());
    expect(shown?.end.state).toBe('open');
    const roundId = shown!.end.card!;

    // The card chooses what blocks to begin with: f1 only.
    expect(await runtime.reviewEnds.act(session.id, shown!.id, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    expect(shownReviewEnd(messages())).toBeNull();
    const round = () => messages().find((m) => m.id === roundId)!.roundFindings!;
    expect(round().findings.find((f) => f.id === 'f2')).not.toMatchObject({ fixAsked: true });
    expect(round().findings.find((f) => f.id === 'f2')?.dismissed).toBeUndefined();
    // The fix turn starts and ends: the card stays gone.
    await until(() => author.length === 2, 'the fix to be asked for');
    expect(author[1]).toContain('Divides by zero.');
    expect(author[1]).not.toContain('No test.');
    await runtime.idle(session.id);
    expect(shownReviewEnd(messages())).toBeNull();
    expect(round().findings.filter((f) => !f.fixAsked && !f.dismissed).map((f) => f.id)).toEqual(['f2']);
  });

  it.each([
    ['an unattended run ends it with no decision', true],
    ['the pull request workflow with Merge holds it for a decision', false],
  ] as const)('an approving review with a finding that does not block: %s', async (_name, unattended) => {
    const { codex, runtime, project } = await world();
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing must change.', findings: [{ brief: 'Improve the error message.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'VERDICT: NOTHING TO FIX', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id, { workflow: true, mergeAfterReview: true, ...(unattended ? { unattended: true as const } : {}) });
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && (!unattended ? shownReviewEnd(runtime.overlay(session.id)?.messages) !== null : true), 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ verdict: 'clean' });
    if (unattended) {
      expect(runtime.delegation.reviewOf(session.id)?.pending).toBeUndefined();
      expect(shownReviewEnd(runtime.overlay(session.id)?.messages)).toBeNull();
      expect(runtime.reviewUnderWay(session.id)).toBe(false);
    } else {
      expect(shownReviewEnd(runtime.overlay(session.id)?.messages)?.end.state).toBe('open');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
    }
  });

  it('resumes an interrupted reviewer after restart without reopening a submitted card or waking the author', async () => {
    const { claude, codex, runtime, project, workspace, restarted } = await world();
    await workspace.reviewRounds.set(1);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    codex.script = async turn => {
      if (codex.turns.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [
        { brief: 'Divides by zero.', priority: 'high', blocking: true },
      ] });
      else if (codex.turns.length === 2) await new Promise<void>(() => undefined);
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id: 'f1', status: 'fixed' }] });
    };
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
      index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    await until(() => !!shownReviewEnd(runtime.overlay(session.id)?.messages), 'the decision');
    const card = shownReviewEnd(runtime.overlay(session.id)?.messages)!.end.card!;
    await runtime.findingActions.fix(session.id, card, ['f1']);
    await until(() => codex.turns.length === 2, 'verification to start');
    // The reviewer as it was named when the review started: a round after the restart says the same.
    const reviewedBy = { agent: 'codex' as const, model: 'GPT-6.2' };
    const held = runtime.recordOf(session.id)!;
    held.review = { ...held.review!, reviewedBy };
    await runtime.saveRecordNow(session.id);
    await runtime.saveRecordNow(review.reviewerId);
    const turns = claude.turns.length;
    const next = await restarted();
    expect(shownReviewEnd(next.overlay(session.id)?.messages)).toBeNull();
    await expect(next.findingActions.fix(session.id, card, ['f1'])).rejects.toThrow(/already/);
    next.watchRequestAttention(new PullRequestStore(() => 0));
    const flow = async () => (await workspace.prWorkflowRecords())[session.id];
    // A restart is nobody's to answer for: the workflow goes on by itself after its wait.
    await until(async () => !!(await flow())?.line.startsWith('Trying again'), 'the interrupted workflow');
    const real = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 11_000);
    next['prWorkflow']!.nudge();
    await workspace.background.quiesce();
    expect(codex.turns).toHaveLength(3);
    expect(codex.turns[2]!.text).toContain('Resume the workflow review');
    await until(() => codex.turns.length === 3 && !next.reviewUnderWay(session.id), 'the resumed verification');
    expect(next.delegation.reviewOf(session.id)).toMatchObject({ reviewerId: review.reviewerId, verdict: 'clean' });
    expect(next.overlay(session.id)?.messages.filter((m) => m.roundFindings).at(-1)?.roundFindings).toMatchObject({ summary: 'Verified.', reviewedBy });
    await until(async () => (await flow())?.index === 1, 'the workflow to advance past review');
    expect(claude.turns).toHaveLength(turns);
  });

  it('resumes a failed workflow verification on its own reviewer without replaying the submission', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    const store = new PullRequestStore(() => 0);
    runtime.watchRequestAttention(store);
    await workspace.reviewRounds.set(1);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    codex.script = async turn => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
        { brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false },
      ] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id: 'f1', status: 'fixed' }] });
    };
    claude.script = turn => turn.emit({ type: 'message', id: 'fix', text: 'FIX UNAVAILABLE', delta: '', done: true });
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
    const flow = async () => (await workspace.prWorkflowRecords())[session.id];
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
      index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    await until(() => !!end(), 'the first decision');
    await runtime.findingActions.fix(session.id, end()!.end.card!, ['f1']);
    await until(async () => !!end()?.end.problem && (await flow())?.status === 'failed', 'the failed verification');
    const turns = claude.turns.length;
    await runtime.resumePRWorkflow(session.id, 0, undefined, (await flow())!.id);
    await workspace.background.quiesce();
    expect(end()?.end.reviewerId).toBe(review.reviewerId);
    expect(codex.turns).toHaveLength(1);
    await runtime.reviewEnds.act(session.id, end()!.id, 'close');
    // The findings are nobody's to answer any more: the workflow asks its own agent once more, then the same reviewer.
    await until(() => codex.turns.length === 2 && !runtime.reviewUnderWay(session.id), 'the same reviewer to sign off');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ reviewerId: review.reviewerId, round: 2, verdict: 'clean', verification: { ids: ['f1'] } });
    expect(claude.turns).toHaveLength(turns + 1);
    expect(claude.turns.at(-1)!.text).toContain('could not provide a committed fix');
  });

  it('keeps a PR workflow on its review step until the reviewer has verified the fix asked for', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    // Only the review's side is under test: the workflow's own runner stays off, Autopilot is there for Watch CI.
    runtime.watchRequestAttention(new PullRequestStore(() => 0), false, undefined, false);
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    let releaseFix!: () => void;
    const fixing = new Promise<void>((resolve) => { releaseFix = resolve; });
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.n === 1) return;
      await fixing;
      turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    // Review first, then open the request: Autopilot is not on yet, and there is no request to push to.
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false }, index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    expect(await workspace.autopilot(session.id)).toBeNull();

    const shown = shownReviewEnd(runtime.overlay(session.id)!.messages)!;
    await runtime.reviewEnds.act(session.id, shown.id, 'fix', ['f1']);
    // The step is not over: the author answers, then the reviewer looks again.
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', verification: { ids: ['f1'] } });
    expect(runtime.reviewUnderWay(session.id)).toBe(true);
    await until(() => author.length === 2, 'the fix to be asked for');
    expect(author[1]).toContain('Commit the fix.');
    expect(author[1]).not.toContain('push');
    // A second fix asked for from the round card meanwhile joins the same verification: the reviewer checks it too.
    await runtime.findingActions.act(session.id, shown.end.card!, 'f2', 'fix');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', verification: { ids: ['f1', 'f2'] } });
    releaseFix();
    await until(() => codex.turns.length === 2, 'the reviewer to verify the fix');
    await until(() => !runtime.reviewUnderWay(session.id), 'the review to be over');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', verdict: 'clean' });

    // Watch CI turns Autopilot on for the request opened since: the sign-off is that run's, for that commit only.
    const verified = runtime.delegation.reviewOf(session.id)!.verification!.head;
    expect(verified).not.toBe('');
    await runtime.idle(session.id);
    const pilot = await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
    await runtime.delegation.adoptVerification(session.id, 12);
    expect(runtime.delegation.reviewOf(session.id)!.verification).toMatchObject({ runId: pilot.runId, request: 12, head: verified });
    expect(await runtime.delegation.mayMerge(session.id, 12, verified)).toBe(true);
    expect(await runtime.delegation.mayMerge(session.id, 12, 'moved-since')).toBe(false);
  });

  // Matt, 2026-12-10: "the original ones are still on there, so I end up going through the whole list again."
  it('sends new findings and new reasons to retry, ending only when all three repeat', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(5);
    const problems = [1, 2, 3].map(line => ({ brief: 'Missing guard.', priority: 'high' as const, blocking: true, refs: [{ path: 'app.ts', line }] }));
    codex.script = async (turn) => {
      const earlier = problems.slice(0, turn.n === 1 ? 0 : turn.n === 2 ? 2 : 3)
        .map((_, i) => ({ id: 'f' + (i + 1), status: 'open' as const, note: 'Empty inputs still reach line ' + (i + 1) + '.' }));
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Check the guards.', earlier, findings: problems.slice(0, turn.n === 1 ? 2 : 3) });
      turn.emit({ type: 'message', id: 'r' + turn.n, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = turn => turn.emit({ type: 'message', id: 'a' + turn.n, text: 'No new commit.', delta: '', done: true });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(claude.turns).toHaveLength(4);
    // Round two mixes a new issue with new evidence on two earlier ones.
    expect(claude.turns[2]!.text).toContain('Finding 1: still open. Empty inputs still reach line 1.');
    expect(claude.turns[2]!.text).toContain('Finding 2: still open. Empty inputs still reach line 2.');
    expect(claude.turns[2]!.text).toContain('Finding 3 ·');
    // Round three has only one new explanation. Round four repeats everything.
    expect(claude.turns[3]!.text).toContain('Finding 3: still open. Empty inputs still reach line 3.');
    expect(claude.turns[3]!.text).toContain('Finding 3 ·');
    expect(claude.turns[3]!.text).not.toMatch(/^Finding [12](?: ·|: still open)|reach line [12]/m);
    expect(codex.turns).toHaveLength(4);
    const messages = runtime.overlay(session.id)!.messages;
    const last = messages.find(m => m.id === shownReviewEnd(messages)?.end.card)!.roundFindings!;
    expect(last.findings.map(f => f.id)).toEqual(['f1', 'f2', 'f3']);
  });

  it('does not raise a finding again that the user passed over when they asked for another to be fixed', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    runtime.watchRequestAttention(new PullRequestStore(() => 0), false, undefined, false);
    await workspace.reviewRounds.set(1);
    const reviewer: string[] = [];
    codex.script = async (turn) => {
      reviewer.push(turn.text);
      if (reviewer.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      // It names the passed-over one all the same: its word on it is left out, not refused.
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One new.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'open', note: 'There is still no test for the empty case.' }], findings: [{ brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Rounds the wrong way.', priority: 'medium', blocking: true }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = async (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false }, index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    const messages = () => runtime.overlay(session.id)!.messages;
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(messages()) !== null, 'the review to end with its card shown');
    const first = shownReviewEnd(messages())!;
    await runtime.reviewEnds.act(session.id, first.id, 'fix', ['f1']);
    await until(() => reviewer.length === 2 && runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(messages()) !== null, 'the verification to end with its card shown');

    expect(reviewer[1]).toContain('The user saw f2 and did not ask for it to be fixed: it is closed.');
    const second = shownReviewEnd(messages())!;
    expect(second.id).not.toBe(first.id);
    const card = messages().find((m) => m.id === second.end.card)!.roundFindings!;
    // Only what is new: the fixed one is listed as fixed, and the one passed over stays on the card it was on.
    expect(card.findings.map((f) => f.id)).toEqual(['f3']);
    expect(card.earlier?.map((e) => [e.id, e.status])).toEqual([['f1', 'fixed']]);
    expect(messages().find((m) => m.id === first.end.card)!.roundFindings!.findings.map((f) => f.id)).toEqual(['f1', 'f2']);
  });

  // Matt, 2026-12-10: "the agent always says 'These were the same {x} findings from the first round'". The author's turn
  // had ended with its fixes handed to a part still at work, and the reviewer looked at an unchanged worktree.
  it('waits for a part still writing in the worktree before the reviewer looks again', async () => {
    const { claude, codex, runtime, project, notices, cards } = await world();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) {
        await held;
        turn.emit({ type: 'message', id: 'd1', text: 'Restyled the form.', delta: '', done: true });
        return;
      }
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'The form overflows.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.text.includes('reviewed your work')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Fix the form layout', role: 'design' }] });
        turn.emit({ type: 'message', id: 'a-wait', text: 'The fix is with Design.', delta: '', done: true });
      } else if (turn.text.includes('finished the Design part')) turn.emit({ type: 'message', id: 'a-look', text: 'The design is drawn; building waits for your sign-off.', delta: '', done: true });
      else if (turn.text.includes('Go ahead')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the form', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => author.some((t) => t.includes('reviewed your work')), 'the author to be given the findings');
    await runtime.idle(session.id);
    await until(() => notices(session.id).some((n) => n.includes('looks again once "Fix the form layout" has finished in this worktree.')), 'the hold to be said');

    // The author's turn ended, but its fix is still being made here: that end is not the answer.
    expect(looks).toHaveLength(1);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', round: 1 });
    release();
    // The part handed back a design that waits for "Looks right": the hand-back turn's end is not the answer either.
    await until(() => notices(session.id).some((n) => n.includes('looks again once the design that waits for your answer has been signed off and built on.')), 'the hold for the sign-off to be said');
    await runtime.idle(session.id);
    expect(looks).toHaveLength(1);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', round: 1 });
    expect(cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open')).toBe(true);
    // The user's own message releases the design gate, as it does for Build: the turn it starts is the answer.
    await runtime.reply(session.id, 'Go ahead and build it as it is.');
    await until(() => looks.length === 2, 'the reviewer to look again');
    expect(looks[1]).toContain('Finding 1: fixed.');
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
  });

  it('is not held by a design that was already waiting before the author began answering', async () => {
    const { claude, codex, runtime, project, cards } = await world();
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) return void turn.emit({ type: 'message', id: 'd1', text: 'Drew the form.', delta: '', done: true });
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      else if (turn.text.includes('reviewed your work')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    const waiting = () => cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open');
    await quiet(waiting, 'the design card');
    await runtime.idle(session.id);
    // The author fixes the finding itself, delegating nothing: the old design, still unanswered, is no part of that.
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(looks).toHaveLength(2);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
    expect(waiting()).toBe(true);
  });

  it('is not held by a design that hands back while the findings still wait behind the author’s turn', async () => {
    const { claude, codex, runtime, project, notices, cards } = await world();
    const gate = () => { let open: () => void = () => undefined; const closed = new Promise<void>((resolve) => (open = resolve)); return { open, closed }; };
    const reviewing = gate();
    const drawing = gate();
    const busy = gate();
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) {
        await drawing.closed;
        return void turn.emit({ type: 'message', id: 'd1', text: 'Drew the banner.', delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) {
        await reviewing.closed;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      } else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.text.includes('Draw a banner')) {
        // Unrelated work, on a turn the findings arrive behind.
        await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the banner', role: 'design' }] });
        await busy.closed;
      }
      if (turn.text.includes('reviewed your work')) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => looks.length === 1, 'the reviewer to start');
    await runtime.reply(session.id, 'Draw a banner for the page.');
    await until(() => codex.turns.length === 2, 'the design part to start');
    // The findings arrive while the author is still on that turn, and wait behind it.
    reviewing.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'answering', 'the findings to be queued for the author');
    // The unrelated design hands back in the meantime: its card is raised after the findings came, before the author has them.
    drawing.open();
    await until(() => cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open'), 'the design card');
    busy.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(author.some((t) => t.includes('reviewed your work'))).toBe(true);
    expect(looks).toHaveLength(2);
    expect(notices(session.id).some((n) => n.includes('the design that waits for your answer'))).toBe(false);
    expect(cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open')).toBe(true);
  });

  it('waits for sign-off when the author gives the fix to a Design session that already exists', async () => {
    const { claude, codex, runtime, project, notices, cards, sessions } = await world();
    const looks: string[] = [];
    const drawn: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part') || turn.text.includes('Redraw the form')) {
        drawn.push(turn.text);
        return void turn.emit({ type: 'message', id: `d${drawn.length}`, text: `Drew the form (${drawn.length}).`, delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'The form overflows.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    let designerId = '';
    const asked: unknown[] = [];
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      else if (turn.text.includes('reviewed your work')) asked.push(await turn.options.tools.askSession({ session: designerId, message: 'Redraw the form so it no longer overflows.' }));
      else if (turn.text.includes('Go ahead')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    const open = () => cards(session.id).filter((c) => c.kind === DESIGN_KIND && c.state === 'open');
    await quiet(() => open().length > 0, 'the first design card');
    await runtime.idle(session.id);
    designerId = (await sessions()).find((s) => s.title === 'Draw the form')!.id;
    const before = open()[0]!.createdAt;

    await runtime.delegation.startReview(session.id);
    // The existing designer redraws and hands back a design that waits for sign-off: the author's turn after it is not the answer.
    await until(() => notices(session.id).some((n) => n.includes('looks again once the design that waits for your answer')), 'the hold for the sign-off to be said');
    expect(asked[0]).not.toMatchObject({ isError: true });
    expect(drawn).toHaveLength(2);
    expect(open().some((c) => c.createdAt > before)).toBe(true);
    await runtime.idle(session.id);
    expect(looks).toHaveLength(1);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', round: 1 });

    await runtime.reply(session.id, 'Go ahead and build it as it is.');
    await until(() => looks.length === 2, 'the reviewer to look again');
    expect(looks[1]).toContain('Finding 1: fixed.');
  });

  it('is not held by a designer whose queued fix request was taken back before it took it', async () => {
    const { claude, codex, runtime, project, cards, sessions } = await world();
    const gate = () => { let open: () => void = () => undefined; const closed = new Promise<void>((resolve) => (open = resolve)); return { open, closed }; };
    const reviewing = gate();
    const redrawing = gate();
    const looks: string[] = [];
    const drawn: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part') || turn.text.includes('darker header') || turn.text.includes('Redraw the form')) {
        drawn.push(turn.text);
        if (turn.text.includes('darker header')) await redrawing.closed;
        return void turn.emit({ type: 'message', id: `d${drawn.length}`, text: `Drew it (${drawn.length}).`, delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) {
        await reviewing.closed;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      } else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    let designerId = '';
    const calls: { text: string }[] = [];
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      else if (turn.text.includes('reviewed your work')) {
        // Asked while the designer is on a turn of its own, so it waits in the queue; then taken back, and fixed here.
        calls.push(await turn.options.tools.askSession({ session: designerId, message: 'Redraw the form so it no longer overflows.' }));
        calls.push(await turn.options.tools.takeBackMessages({ session: designerId }));
        turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
      }
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    const open = () => cards(session.id).filter((c) => c.kind === DESIGN_KIND && c.state === 'open');
    await quiet(() => open().length > 0, 'the first design card');
    await runtime.idle(session.id);
    designerId = (await sessions()).find((s) => s.title === 'Draw the form')!.id;
    await runtime.delegation.startReview(session.id);
    await until(() => looks.length === 1, 'the reviewer to start');
    // The user gives the designer unrelated work of their own; it is still on that turn when the findings arrive.
    await runtime.reply(designerId, 'Try a darker header.');
    await until(() => drawn.length === 2, 'the designer to be on its own turn');
    reviewing.open();
    await until(() => calls.length === 2, 'the request to be taken back');
    expect(calls[0]!.text).toContain('it is busy and gets the message when its turn ends');
    expect(calls[1]).not.toMatchObject({ isError: true });
    await runtime.idle(session.id);
    // Its unrelated hand-back is newer than the request was, and is no part of the fix: nothing holds the answer.
    redrawing.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(drawn).toHaveLength(2);
    expect(looks).toHaveLength(2);
    expect(looks[1]).toContain('Finding 1: fixed.');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
  });

  it('is not held when the fix request is removed from a queue that also holds other work of the author’s', async () => {
    const { claude, codex, runtime, project, notices, sessions } = await world();
    const gate = () => { let open: () => void = () => undefined; const closed = new Promise<void>((resolve) => (open = resolve)); return { open, closed }; };
    const reviewing = gate();
    const redrawing = gate();
    const looks: string[] = [];
    const drawn: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part') || /darker header|Draw icons|Redraw the form/.test(turn.text)) {
        drawn.push(turn.text);
        if (turn.text.includes('darker header')) await redrawing.closed;
        return void turn.emit({ type: 'message', id: `d${drawn.length}`, text: `Drew it (${drawn.length}).`, delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) {
        await reviewing.closed;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      } else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    let designerId = '';
    const asked: { text: string }[] = [];
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      // Unrelated work for the designer, asked before the findings came.
      else if (turn.text.includes('Ask for icons')) asked.push(await turn.options.tools.askSession({ session: designerId, message: 'Draw icons too.' }));
      else if (turn.text.includes('reviewed your work')) {
        asked.push(await turn.options.tools.askSession({ session: designerId, message: 'Redraw the form so it no longer overflows.' }));
        turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
      }
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    await quiet(async () => (await sessions()).some((s) => s.title === 'Draw the form') && drawn.length === 1, 'the first design');
    await runtime.idle(session.id);
    designerId = (await sessions()).find((s) => s.title === 'Draw the form')!.id;
    await runtime.delegation.startReview(session.id);
    await until(() => looks.length === 1, 'the reviewer to start');
    await runtime.reply(designerId, 'Try a darker header.');
    await until(() => drawn.length === 2, 'the designer to be on its own turn');
    await runtime.reply(session.id, 'Ask for icons from the designer.');
    await until(() => asked.length === 1, 'the unrelated work to be queued');
    await runtime.idle(session.id);
    reviewing.open();
    await until(() => asked.length === 2, 'the fix request to be queued');
    const queued = () => runtime.recordOf(designerId)!.queue.items;
    expect(queued().map((m) => m.from?.body)).toEqual(['Draw icons too.', 'Redraw the form so it no longer overflows.']);
    // Only the fix request is removed: the other message of the same author's stays, and must not stand in for it.
    await runtime.removeQueued(designerId, queued().find((m) => m.from?.body?.startsWith('Redraw'))!.id);
    await runtime.idle(session.id);
    redrawing.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(drawn.some((t) => t.includes('Draw icons'))).toBe(true);
    expect(drawn.some((t) => t.includes('Redraw the form'))).toBe(false);
    expect(notices(session.id).some((n) => n.includes('the design that waits for your answer'))).toBe(false);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
  });

  it('wakes the author when the design its answer waited on is withdrawn, so the review does not wait for ever', async () => {
    const { claude, codex, runtime, project, notices, sessions } = await world();
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) return void turn.emit({ type: 'message', id: 'd1', text: 'Restyled the form.', delta: '', done: true });
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'The form overflows.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.text.includes('reviewed your work')) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Fix the form layout', role: 'design' }] });
      else if (turn.text.includes('was withdrawn')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the form', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => notices(session.id).some((n) => n.includes('looks again once the design that waits for your answer')), 'the hold for the sign-off to be said');
    await runtime.idle(session.id);
    expect(looks).toHaveLength(1);

    // The designer is archived while the author is idle: no sign-off is left to start the author's next turn.
    const designer = (await sessions()).find((s) => s.title === 'Fix the form layout')!;
    expect(await runtime.archiveSession(designer.id)).toBeNull();
    await until(() => looks.length === 2, 'the reviewer to look again');
    expect(author.at(-1)).toContain('The design this session was waiting on was withdrawn');
    expect(looks[1]).toContain('Finding 1: fixed.');
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
  });

  it('leaves when a fix is asked for while the author is working, for the first finding and again for the second (issue 138)', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.midTurn = 'accept';
    let release: () => void = () => undefined;
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.n > 1) await new Promise<void>((r) => (release = r));
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    const messages = () => runtime.overlay(session.id)!.messages;
    const { id: endId, end } = shownReviewEnd(messages())!;

    // The user says something first: the author is at work when the fix is asked for.
    await runtime.reply(session.id, 'Look at the logging too.');
    await until(() => author.length === 2, 'the author to be working');
    expect(await runtime.reviewEnds.act(session.id, endId, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    expect(shownReviewEnd(messages())).toBeNull();
    // Shown again and the second asked for while the first is still being worked on: it leaves again.
    expect(await runtime.reviewEnds.act(session.id, endId, 'reopen')).toMatchObject({ state: 'open' });
    expect(await runtime.reviewEnds.act(session.id, endId, 'fix', ['f2'])).toMatchObject({ state: 'closed' });
    expect(shownReviewEnd(messages())).toBeNull();
    release();
    await until(() => author.length >= 3 || claude.turns.at(-1)!.midTurn.length >= 2, 'both fixes to reach the author');
    release();
    await runtime.idle(session.id);
    expect(shownReviewEnd(messages())).toBeNull();
    const round = messages().find((m) => m.id === end.card)!.roundFindings!;
    expect(round.findings.map((f) => [f.id, f.fixAsked ?? false])).toEqual([['f1', true], ['f2', true]]);
  });

  it('shows the card again when a later review ends with findings (issue 138)', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: `Look ${turn.n}.`, findings: [{ brief: `Problem ${turn.n}.`, priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}-${Math.random()}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    const messages = () => runtime.overlay(session.id)!.messages;
    const first = shownReviewEnd(messages())!;
    await runtime.reviewEnds.act(session.id, first.id, 'fix', ['f1']);
    await runtime.idle(session.id);
    expect(shownReviewEnd(messages())).toBeNull();

    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(messages()) !== null, 'the second review to end');
    const again = shownReviewEnd(messages())!;
    expect(again.end.state).toBe('open');
    expect(again.end.card).toBeDefined();
    expect(again.end.at === first.end.at && again.end.card === first.end.card).toBe(false);
  });

  it('runs as many rounds as Settings → Workflow says when it starts, and keeps them when the setting changes meanwhile', async () => {
    const { claude, codex, runtime, project, workspace, notices } = await world();
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: `Look ${turn.n}.`, findings: [{ brief: `Problem ${turn.n}.`, priority: 'high', blocking: true }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed some.', delta: '', done: true });
    };
    await workspace.reviewRounds.set(3);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    expect(await runtime.delegation.startReview(session.id)).toMatchObject({ round: 1, rounds: 3 });
    expect(notices(session.id).join(' ')).toContain('(round 1 of 3)');
    // Changed while it runs: this review keeps its three.
    await workspace.reviewRounds.set(1);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 3, rounds: 3 });
    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => [m.roundFindings!.round, m.roundFindings!.rounds]);
    expect(rounds).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it('ends clean after the author fixed everything: the last round shows what was fixed, and asks nothing', async () => {
    const { claude, codex, runtime, project, sessions } = await world();
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One bug.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed', author_says_fixed: true, commit: 'abc1234' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Finding 1: fixed in abc1234.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => m.roundFindings!);
    expect(rounds.map((r) => [r.round, r.verdict, r.final])).toEqual([[1, 'findings', undefined], [2, 'clean', true]]);
    expect(rounds[1]!.earlier).toEqual([expect.objectContaining({ id: 'f1', status: 'fixed', commit: 'abc1234' })]);
    expect(runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd)).toBe(false);
    expect((await sessions()).find((s) => s.id === session.id)?.state).toBe('done');
  });

  it('ends after one round when there is nothing to fix', async () => {
    const { claude, codex, runtime, project, notices, sessions } = await world();
    claude.script = async (turn) => {
      turn.emit({ type: 'message', id: `a${turn.n}`, text: turn.n === 1 ? 'Ran the unit and integration tests. All passed.' : 'Opened the MR.', delta: '', done: true });
    };
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'Checked the change and its tests.\nVERDICT: NOTHING TO FIX', delta: '', done: true });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await until(async () => (await sessions()).find((s) => s.id === session.id)?.state === 'done', 'the author to finish testing');
    await runtime.idle(session.id);
    await runtime.reply(session.id, 'Open the MR');
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 1, verdict: 'clean' });
    expect(codex.turns[0]!.text).toContain('Ran the unit and integration tests. All passed.');
    expect(codex.turns[0]!.text).toContain('Opened the MR.');
    expect(notices(session.id).at(-1)).toBe('Critic (Codex) reviewed this work (1 round) and found nothing that must change before it is merged.');
  });

  it('shows findings handed over with post_review as a card in the author’s conversation, and gives them to the author as news', async () => {
    const { claude, codex, runtime, project } = await world();
    const handedOver: unknown[] = [];
    codex.script = async (turn) => {
      if (turn.n > 1) return;
      handedOver.push(await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One bug.', findings: [{ brief: 'app.ts:3 divides by zero.', priority: 'high', blocking: true, refs: [{ path: 'app.ts', line: 3 }], question: 'Is zero a valid count?', answer: 'forged', dismissed: true }] }));
      turn.emit({ type: 'message', id: 'r1', text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => void author.push(turn.text);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => author.length > 1, 'the author to be given the findings');
    expect(handedOver[0]).toMatchObject({ text: expect.stringContaining('Handed over: 1 finding for round 1 of 2') });
    const card = runtime.overlay(session.id)?.messages.find((m) => m.roundFindings)?.roundFindings;
    expect(card).toMatchObject({ reviewer: 'Critic (Codex)', reviewedBy: { agent: 'codex' }, round: 1, rounds: 2, verdict: 'findings', summary: 'One bug.' });
    // What only Kestrel sets cannot be handed over by the reviewer.
    expect(card?.findings).toEqual([{ id: 'f1', brief: 'app.ts:3 divides by zero.', priority: 'high', blocking: true, refs: [{ path: 'app.ts', line: 3 }], question: 'Is zero a valid count?' }]);
    expect(author[1]).toContain('Finding 1 · High priority · Blocks. app.ts:3 divides by zero.');
    expect(author[1]).toContain('Question for the user: Is zero a valid count?');
  });

  it('refuses post_review in a session that reviews nothing, with the reason', async () => {
    const { claude, runtime, project } = await world();
    const answers: unknown[] = [];
    claude.script = async (turn) => void answers.push(await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fine.' }).catch((e: Error) => e.message));
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    expect(JSON.stringify(answers[0])).toContain("not reviewing somebody else's pull request or another session's work");
  });

  it('is refused, with what to do, when nobody is set to review or the session is still working', async () => {
    const { claude, runtime, project } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.whoDoesWhat.set({ ...who, roles: { ...who.roles, review: null } });
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow('No agent is set to review. Choose one in Settings → Models & roles → Who does what.');
    await runtime.whoDoesWhat.set(who);
    claude.hold = true;
    await runtime.reply(session.id, 'carry on');
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow(/is still working. Ask for the review when it has finished/);
  });
});
