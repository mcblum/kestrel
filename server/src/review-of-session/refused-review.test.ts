// A review asked for by naming a session, refused with the reason.
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@kestrel/agent-contract';
import { namedTaskProblem, nothingToReview, notYourSessionToReview, reviewAlreadyUnderWay, writerAtWork } from '../shared/review-of-session.ts';
import { until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { reviewsOfSessions, codexX, world, ledWorld } from './review-test-support.ts';

reviewsOfSessions();

describe('a review named by another session is refused, with the reason', () => {
  it('when the call is not one review task with role "review" and no computer', () => {
    expect(namedTaskProblem([{ session: 's' }], { session: 's' })).toBe('session names the session whose work is reviewed, and is given only with role "review". Leave it out to start new work.');
    expect(namedTaskProblem([{ session: 's', role: 'review' }, {}], { session: 's', role: 'review' })).toBe('A review of a session\'s work is asked for on its own: call delegate again with only that task, after the others.');
    expect(namedTaskProblem([{ session: 's', role: 'review', machine: 'Mac mini' }], { session: 's', role: 'review', machine: 'Mac mini' })).toBe('A review of a session\'s work runs where that session\'s worktree is: leave machine out.');
    expect(namedTaskProblem([{ session: 's', role: 'review' }], { session: 's', role: 'review' })).toBeNull();
  });

  it('when the session is not one of the caller’s own: no card, nothing started', async () => {
    const { runtime, project, claude, approvals } = await world();
    const other = await runtime.start({ agent: 'codex', projectId: project.id, prompt: 'Something else', permission: 'auto' });
    await runtime.idle(other.id);
    let answer: ToolResult | null = null;
    claude.script = async (turn) => void (answer = await turn.options.tools.delegate({ tasks: [{ role: 'review', session: other.id }] }));
    const caller = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Review that', permission: 'auto' });
    await until(() => answer !== null, 'the answer');
    expect(answer).toEqual({ isError: true, text: notYourSessionToReview('Something else') });
    expect(approvals(caller.id)).toEqual([]);
    expect(runtime.delegation.reviewOf(other.id)).toBeNull();
  });

  it('when it names a session that does not exist, or a project that is not that session’s', async () => {
    const { runtime, sub, ask } = await ledWorld();
    expect((await ask({ role: 'review', session: 'nobody' })).text).toMatch(/^No session nobody is known on this computer or in the account's view\. Check the id \(session_status/);
    await runtime.registerProject(makeRepo(), 'other');
    expect((await ask({ role: 'review', session: sub.id, project: 'other' })).text).toBe('"Build the page" works in app, not in the project you named. Leave project out: the review runs in that session\'s worktree.');
  });

  it('when that session has changed nothing against its base', async () => {
    const { sub, ask, runtime } = await ledWorld({ subWrites: false });
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(nothingToReview('Build the page', sub.id));
    expect(runtime.delegation.reviewOf(sub.id)).toBeNull();
  });

  it('when a review of it is already under way', async () => {
    const { sub, ask, runtime, claude } = await ledWorld();
    claude.hold = true;
    await runtime.delegation.startReview(sub.id);
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(reviewAlreadyUnderWay('Build the page', sub.id));
  });

  it('when it is still working', async () => {
    const { sub, ask, runtime, codex } = await ledWorld();
    codex.hold = true;
    await runtime.reply(sub.id, 'carry on');
    expect((await ask({ role: 'review', session: sub.id })).text).toBe('"Build the page" is still working. Ask for the review when it has finished.');
  });

  it('when a writing guest is at work in its worktree', async () => {
    const { sub, ask, runtime, opencode, sessions } = await ledWorld();
    opencode.hold = true;
    const guest = await runtime.delegation.startRole(sub.id, 'build', 'Write the tests');
    await until(async () => (await sessions()).find((s) => s.id === guest.id)?.state === 'running', 'the build part to run');
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(writerAtWork('Build the page', { title: guest.title, id: guest.id, role: 'build' }));
  });

  it('when nobody is set to review, or the Review role is off', async () => {
    const { sub, ask, setWho } = await ledWorld();
    const none = 'No agent is set to review. Choose one in Settings → Models & roles → Who does what.';
    await setWho({ reviewers: [] });
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(none);
    await setWho({ modes: { review: 'off' } });
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(none);
  });

  it('when every reviewer set is exactly who wrote it (issue 139’s words)', async () => {
    const { sub, ask, setWho, runtime } = await ledWorld();
    await setWho({ reviewers: [codexX.id] });
    const { reviewer, reason } = await runtime.delegation.reviewerFor(sub.id);
    expect(reviewer).toBeNull();
    expect(reason).toMatch(/^This work was written by Codex, .*the only reviewer set, "Codex X", is the same agent and model/);
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(reason);
  });

  it('when a session on another computer is not one of the caller\'s: checked here, and nothing is asked of that computer (issue 141)', async () => {
    const { runtime, ask } = await ledWorld();
    const away = (runtime.delegation as unknown as { away: { whereRuns: (id: string) => Promise<unknown>; review: () => Promise<never> } }).away;
    away.whereRuns = async (id: string) => (id === 'there-1' ? { id, title: 'Fix it there', machine: { id: 'm2', name: 'Mac mini' } } : null);
    away.review = async () => {
      throw new Error('asked that computer');
    };
    expect((await ask({ role: 'review', session: 'there-1' })).text).toBe(notYourSessionToReview('Fix it there'));
  });
});
