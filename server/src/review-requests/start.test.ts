// Starting a review (start.ts): the commit is fetched from the host's own ref for the request, on a
// real repository with a bare one as its remote; the worktree made from it is at that commit with
// the request's diff as its changes; and who reviews, which folder, and every refusal.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { changedFiles, createWorktree, git as runGit, headCommit } from '../git.ts';
import type { Project, Session } from '@kestrel/agent-contract/model';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import { asReviewMark, reviewRequestKey, type ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import { NOBODY, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { memoryPersistence } from '../persistence/memory.ts';
import { createProject } from '../project-store.ts';
import { onTurnEnd } from '../bearings/turn-ends.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, quiesce, until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { Workspace } from '../workspace.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { DEFAULT_REVIEW_INSTRUCTIONS } from '@kestrel/agent-contract/shared/review-settings';
import { startSelectedReviews } from './start-requested.ts';
import { defaultBranchOf, folderOfRequest, localReviewRef, requestHeadRef, REVIEW_BRANCH_PREFIX, reviewerPreset, reviewPrompt, reviewStart, startReview, type StartReviewDeps } from './start.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tempDir = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `kestrel-${name}-`)));

function commit(cwd: string, file: string, text: string): string {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
}

/** A checkout with a bare remote that holds a request's head under the host's ref, as GitHub and GitLab do. */
function withRequest(ref: string) {
  const bare = join(tempDir('remote'), 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const repo = makeRepo();
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const fork = git(repo, 'rev-parse', 'HEAD');
  const author = join(tempDir('author'), 'clone');
  execFileSync('git', ['clone', '-q', bare, author], { stdio: 'ignore' });
  git(author, 'checkout', '-q', '-b', 'feature');
  commit(author, 'feature.txt', 'new\n');
  const head = commit(author, 'a.txt', 'one\ntwo\n');
  git(author, 'push', '-q', 'origin', `HEAD:${ref}`);
  // Main moves on after the request was opened: the diff must not count that.
  git(author, 'checkout', '-q', 'main');
  commit(author, 'later.txt', 'later\n');
  git(author, 'push', '-q', 'origin', 'main');
  return { repo, fork, head, author };
}

const request = (over: Partial<ReviewRequest> = {}): ReviewRequest => {
  const base = { host: 'github' as const, hostName: 'github.com', repository: 'acme/app', number: 7, title: 'Fix the cache', author: 'sam', url: 'https://github.com/acme/app/pull/7', updatedAt: 1, projectId: 'p1', ...over };
  return { ...base, key: reviewRequestKey(base) };
};

describe('the commit a review starts at', () => {
  it('names each host’s ref for a request’s head', () => {
    expect(requestHeadRef('github', 7)).toBe('refs/pull/7/head');
    expect(requestHeadRef('gitlab', 7)).toBe('refs/merge-requests/7/head');
  });

  it('fetches the head, and bases it where it left the target branch', async () => {
    const { repo, fork, head } = withRequest('refs/pull/7/head');
    const { sha, start } = await reviewStart(runGit, repo, 'github', 7, 'main');
    expect(sha).toBe(head);
    expect(start).toEqual({ head, base: fork, baseRef: 'main' });
    expect(git(repo, 'rev-parse', localReviewRef(7))).toBe(head);
    // The user's checkout is where it was.
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(fork);
  });

  it('still reviews the fetched head when the target branch has gone', async () => {
    const { repo, head } = withRequest('refs/pull/7/head');
    const { start } = await reviewStart(runGit, repo, 'github', 7, 'deleted');
    expect(start).toEqual({ head, base: head, baseRef: 'deleted' });
  });

  it('makes a worktree at that commit whose changes are the request’s own', async () => {
    const { repo, head } = withRequest('refs/merge-requests/12/head');
    const { start } = await reviewStart(runGit, repo, 'gitlab', 12, null);
    const worktree = await createWorktree(repo, tempDir('worktrees'), 'session-1', 'Review: Fix the cache', 'kestrel', start);
    expect(await headCommit(worktree.path)).toBe(head);
    expect((await changedFiles(worktree.path, worktree.base)).map((f) => f.path).sort()).toEqual(['a.txt', 'feature.txt']);
  });

  it('shows the request’s changes as soon as the session starts, while the agent is still reading', async () => {
    const { repo, head } = withRequest('refs/pull/7/head');
    const { sha, start } = await reviewStart(runGit, repo, 'github', 7, 'main');
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    agents.hold = true; // the review's turn never ends here: nothing but the start may fill the list
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'));
    const project = await createProject(workspace, { name: 'App', folders: [repo] });
    const review = { key: request().key, host: 'github' as const, number: 7, sha, url: request().url };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Review it', title: 'Review: Fix the cache', start: { ...start, prefix: REVIEW_BRANCH_PREFIX }, review });
    await until(() => agents.starts.length === 1, 'the agent');
    const stored = (await workspace.state()).sessions.find((s) => s.id === session.id)!;
    expect(await headCommit(stored.worktreePath!)).toBe(head);
    expect(agents.starts[0]!.options.instruction).toContain('This is already a pull request review session.');
    expect(agents.starts[0]!.options.instruction).not.toContain('whether to make this a review session');
    const result = await runtime.toolsFor(session.id)!.host.startReview({ pull_request: review.url });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining('already a review session') });
    expect(stored.branch).toMatch(/^kestrel-review\//);
    await until(() => (runtime.overlay(session.id)?.files.length ?? 0) > 0, 'the request’s changed files');
    expect(runtime.overlay(session.id)!.files.map((f) => f.path).sort()).toEqual(['a.txt', 'feature.txt']);
  });

  it.each(['github', 'gitlab'] as const)('updates a watched %s review after an inline reply or push, once for each snapshot', async (host) => {
    const ref = requestHeadRef(host, 7);
    const { repo, head, author } = withRequest(ref);
    const { start } = await reviewStart(runGit, repo, host, 7, 'main');
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    agents.script = async (turn) => {
      await turn.options.tools!.postReview({ verdict: 'approve', summary: 'Ready to approve.' });
    };
    let sha = head;
    let state = host === 'github' ? 'OPEN' : 'opened';
    let comments: object[] = [];
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'), {
      reviewRunner: async (_bin, args) => {
        if (args[0] === 'pr') return { stdout: JSON.stringify({ number: 7, state, headRefOid: sha, baseRefName: 'main' }) };
        if (args[0] === 'mr') return { stdout: JSON.stringify({ iid: 7, state, sha, target_branch: 'main' }) };
        if (args.at(-1) === 'user') return { stdout: JSON.stringify({ login: 'me', username: 'me' }) };
        expect(args[0]).toBe('api');
        return { stdout: JSON.stringify(args.some(a => a.includes('/pulls/7/comments?') || a.includes('/notes?')) ? comments : []) };
      },
    });
    try {
      const project = await createProject(workspace, { name: 'App', folders: [repo] });
      const review = { key: host + '.com/acme/app/7', host, number: 7, sha, url: request().url };
      const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Review', permission: host === 'github' ? 'auto' : 'bypass', review, start });
      await quiesce(workspace, agents);
      await runtime.reviewAutopilot.posted(session.id, { cardId: 'prior', sha, summary: 'Please fix', findings: [] });
      await runtime.reviewAutopilot.set(session.id, true);
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.review?.offer).toBeUndefined();
      await quiesce(workspace, agents);
      expect(agents.turns).toHaveLength(1);
      comments = [{ id: 99, user: { login: 'me' }, body: 'My posted review' }];
      await runtime.reviewAutopilot.tick();
      expect(agents.turns).toHaveLength(1);
      comments = [{ id: 100, user: { login: 'sam' }, body: 'Covered by the cache test.' }];
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      expect(agents.turns[1]?.text).toContain('Covered by the cache test.');
      git(author, 'checkout', '-q', 'feature');
      sha = commit(author, 'cache.txt', 'fix');
      git(author, 'push', '-q', 'origin', 'HEAD:' + ref);
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      const held = (await workspace.state()).sessions.find(s => s.id === session.id)!;
      expect(held.review).toMatchObject({ sha, base: start.base });
      expect(held.note).toBe('Updated review · Approve');
      const card = runtime.recordOf(session.id)?.messages.filter(m => m.review).at(-1);
      expect(card?.review).toMatchObject({ sha, verdict: 'approve' });
      expect(await headCommit(held.worktreePath!)).toBe(head);
      await runtime.reviewAutopilot.tick();
      expect(agents.turns).toHaveLength(3);
      expect(agents.turns.at(-1)?.options.permission).toBe('auto');
      await runtime.reviewAutopilot.set(session.id, false);
      await runtime.reviewAutopilot.set(session.id, true);
      await runtime.reviewAutopilot.tick();
      expect(agents.turns).toHaveLength(3);
      await runtime.reply(session.id, 'Adjust the summary');
      await quiesce(workspace, agents);
      expect(runtime.recordOf(session.id)?.messages.filter(m => m.review).at(-1)?.review?.sha).toBe(sha);
      const normal = agents.script;
      agents.script = () => { throw new Error('rate limit'); };
      comments.push({ id: 101, body: 'Another update' });
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.note).toContain('will retry');
      agents.script = normal;
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      expect(agents.turns.at(-1)?.text).toContain('Another update');
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.note).toContain('Updated review');
      agents.script = () => {};
      comments.push({ id: 102, body: 'Updated again' });
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      const completed = agents.turns.length;
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.note).toContain('without a recommendation');
      await runtime.reviewAutopilot.tick();
      expect(agents.turns).toHaveLength(completed);

      // Start with a fresh hourly budget so the cap cannot hide an unwanted auth retry.
      await runtime.reviewAutopilot.set(session.id, false);
      await runtime.reviewAutopilot.set(session.id, true);
      agents.script = turn => turn.emit({ type: 'failed', kind: 'auth', reason: 'Expired token' });
      comments.push({ id: 103, body: 'Please check this' });
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      expect((await workspace.state()).sessions.find(s => s.id === session.id)).toMatchObject({ state: 'attention', note: 'Claude is not signed in' });
      expect(runtime.recordOf(session.id)?.reviewTarget).toBeUndefined();
      await runtime.reviewAutopilot.tick();
      expect(agents.turns).toHaveLength(completed + 1);
      agents.script = normal;
      await runtime.reply(session.id, 'I signed back in');
      await quiesce(workspace, agents);
      state = host === 'github' ? 'MERGED' : 'merged';
      await runtime.reviewAutopilot.tick();
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.review?.watch).toBeUndefined();
    } finally {
      await runtime.shutdown();
    }
  });

  it('auto-approves only a current head with evidence for the final posted findings', async () => {
    const ref = requestHeadRef('github', 7);
    const { repo, head, author } = withRequest(ref);
    const { start } = await reviewStart(runGit, repo, 'github', 7, 'main');
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    let sha = head;
    const posted: (readonly string[])[] = [];
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'), {
      reviewRunner: async (_bin, args) => {
        if (args[0] === 'pr') return { stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: sha, baseRefName: 'main' }) };
        if (args.includes('POST')) posted.push(args);
        if (args.at(-1) === 'user') return { stdout: JSON.stringify({ login: 'me' }) };
        return { stdout: '[]' };
      },
    });
    const finding = { brief: 'Add a cache test', priority: 'high', blocking: true, refs: [] };
    const evidence = [{ id: 'summary', status: 'fixed', note: 'Checked the updated cache tests.' },
      { id: 'f1', status: 'fixed', note: 'The test checks cache expiry.' }];
    const push = (text: string) => {
      sha = commit(author, 'cache.txt', text);
      git(author, 'push', '-q', 'origin', 'HEAD:' + ref);
    };
    let cancel: (() => Promise<void>) | undefined;
    agents.script = async (turn) => {
      const tools = turn.options.tools!;
      const round = agents.turns.length;
      if (round === 1) {
        await tools.postReview({ verdict: 'request_changes', summary: 'Add tests.', findings: [finding, { ...finding, brief: 'Unrelated' }] });
        return;
      }
      expect(turn.text).toContain('Test cache expiry');
      expect(turn.text).toContain('Use a fake clock');
      expect(turn.text).not.toContain('Unrelated');
      await tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: round === 2 ? evidence.slice(0, 1) : evidence,
        findings: round === 3 ? [{ ...finding, brief: 'New blocker' }] : [] });
      if (round === 4) push('Latest fix');
      await cancel?.();
    };
    try {
      const project = await createProject(workspace, { name: 'App', folders: [repo] });
      const review = { key: 'github.com/acme/app/7', host: 'github' as const, number: 7, sha, url: request().url };
      const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Review', permission: 'auto', review, start });
      await quiesce(workspace, agents);
      const draft = runtime.recordOf(session.id)!.messages.find(m => m.review)!;
      const mark = async () => (await workspace.state()).sessions.find(s => s.id === session.id)?.review;
      expect((await mark())?.offer).toBeUndefined();
      await runtime.reviewAutopilot.set(session.id, true);
      await runtime.reviewAutopilot.set(session.id, true, undefined, true);
      expect(asReviewMark(await mark())?.watch?.approveNextReview).toBe(true);
      await runtime.reviewReplies.post(session.id, draft.id!, { findings: [
        { ...draft.review!.findings[0], brief: 'Test cache expiry', userComment: 'Use a fake clock' },
        { ...draft.review!.findings[1], dismissed: true },
      ] });
      const beforeComment = await mark();
      runtime.showCard(session.id, { type: 'card', id: 'comment', review: {
        verdict: 'comment', summary: 'Thanks for the update.', sha, findings: [],
      } });
      await runtime.reviewReplies.post(session.id, 'comment');
      const afterComment = await mark();
      expect(afterComment?.watch?.id).not.toBe(beforeComment?.watch?.id);
      expect(afterComment?.watch?.approval).toEqual(beforeComment?.watch?.approval);
      expect(afterComment?.lastRequestedChanges).toEqual(beforeComment?.lastRequestedChanges);
      const authorized = afterComment?.watch;
      expect(authorized?.approval?.cardId).toBe(draft.id);
      await runtime.reviewAutopilot.set(session.id, true, undefined, false);
      expect((await mark())?.watch?.id).not.toBe(authorized?.id);
      expect((await mark())?.watch?.approval).toBeUndefined();
      await runtime.reviewAutopilot.set(session.id, true, undefined, true);
      expect(asReviewMark(JSON.parse(JSON.stringify(await mark())))?.watch?.approval?.findings)
        .toMatchObject([{ id: 'f1', brief: 'Test cache expiry', userComment: 'Use a fake clock' }]);
      await quiesce(workspace, agents);
      expect(agents.turns).toHaveLength(1);
      git(author, 'checkout', '-q', 'feature');
      for (const text of ['Partial evidence', 'New blocker', 'Stale verification']) {
        push(text);
        await runtime.reviewAutopilot.tick();
        await quiesce(workspace, agents);
        expect(posted).toHaveLength(2);
      }
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      expect(posted).toHaveLength(3);
      expect(posted[2]).toEqual(expect.arrayContaining(['event=APPROVE', `commit_id=${sha}`]));
      expect((await mark())?.watch?.approval).toBeUndefined();

      const nextCard = 'another-review';
      runtime.showCard(session.id, { type: 'card', id: nextCard, review: {
        verdict: 'request_changes', summary: 'Test the cache again.', sha,
        findings: [{ ...draft.review!.findings[0]!, brief: 'Test cache expiry', userComment: 'Use a fake clock' }],
      } });
      await runtime.reviewReplies.post(session.id, nextCard);
      expect((await mark())?.watch?.approval?.cardId).toBe(nextCard);
      expect((await mark())?.offer).toBeUndefined();
      await runtime.reviewAutopilot.posted(session.id, 'approve');
      expect((await mark())?.watch?.approveNextReview).toBe(true);
      // Start a fresh watch budget and check the fix once with manual approval.
      await runtime.reviewAutopilot.set(session.id, false);
      await runtime.reviewAutopilot.set(session.id, true);
      const baseline = authorized!.approval!;
      await runtime.reviewAutopilot.posted(session.id, { ...baseline, sha });
      const verify = agents.script;
      agents.script = async turn => { await turn.options.tools!.postReview({ verdict: 'approve', summary: 'Looks fixed.' }); };
      push('Already reviewed fix');
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      agents.script = verify;
      expect(posted).toHaveLength(4);
      await runtime.reviewAutopilot.set(session.id, true, undefined, true);
      await quiesce(workspace, agents);
      expect(posted[4]).toEqual(expect.arrayContaining(['event=APPROVE', `commit_id=${sha}`]));
      expect((await mark())?.watch?.approveNextReview).toBe(true);
      await runtime.reviewAutopilot.posted(session.id, { ...baseline, sha });
      await quiesce(workspace, agents);
      cancel = () => runtime.reviewAutopilot.set(session.id, false);
      push('Fix that is verified after cancellation');
      await runtime.reviewAutopilot.tick();
      await quiesce(workspace, agents);
      expect(agents.turns).toHaveLength(8);
      expect((await mark())?.watch).toBeUndefined();
      expect(posted.map(args => args.find(arg => arg.startsWith('event='))))
        .toEqual(['event=REQUEST_CHANGES', 'event=COMMENT', 'event=APPROVE', 'event=REQUEST_CHANGES', 'event=APPROVE']);

    } finally {
      await runtime.shutdown();
    }
  });

  it('wakes Bearings after posting a card without making the session new in the sidebar', async () => {
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    agents.hold = true;
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'));
    const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'Review changes' });
    await runtime.idle(session.id);
    const draft = { verdict: 'approve' as const, sha: 'abc', summary: 'Ready', findings: [] };
    runtime.showCard(session.id, { type: 'card', id: 'review-1', review: draft });
    const wake = vi.fn();
    const unsubscribe = onTurnEnd(runtime, wake);
    const before = (await workspace.state()).sessions.find(s => s.id === session.id)!;
    const at = Date.now() + 1000;
    runtime.showCard(session.id, { type: 'card', id: 'review-1', review: { ...draft, posted: { at, verdict: 'approve' } } });
    await runtime.idle(session.id);
    unsubscribe();
    expect(wake).toHaveBeenCalledWith(session.id);
    expect((await workspace.state()).sessions.find(s => s.id === session.id)).toMatchObject({ lastActivityAt: before.lastActivityAt, updatedAt: before.updatedAt });
    expect((await workspace.storedDetail(session.id))?.messages.find(m => m.id === 'review-1')?.review?.posted?.at).toBe(at);
  });

  it('says why when the request cannot be fetched', async () => {
    const { repo } = withRequest('refs/pull/7/head');
    await expect(reviewStart(runGit, repo, 'github', 99, 'main')).rejects.toThrow(/Could not fetch pull request #99 from origin/);
  });
});

describe('the first message', () => {
  const start = { head: 'a'.repeat(40), base: 'b'.repeat(40), baseRef: 'main' };

  it('says what to review, which commit, what to compare with, and not to write to the host', () => {
    const text = reviewPrompt(request(), start.head, start);
    expect(text).toContain('Review pull request #7 in acme/app: "Fix the cache", opened by sam.');
    expect(text).toContain('https://github.com/acme/app/pull/7');
    expect(text).toContain(`at commit ${'a'.repeat(12)}`);
    expect(text).toContain(`git diff ${'b'.repeat(12)}...HEAD\`, against main`);
    expect(text).toContain('Do not push anything, and do not comment on, approve or ask for changes to the pull request on GitHub yourself');
  });

  it('uses GitLab’s words, and says so when there is nothing to compare with', () => {
    const text = reviewPrompt(request({ host: 'gitlab', number: 12 }), start.head, { head: start.head, base: start.head, baseRef: null });
    expect(text).toContain('merge request !12');
    expect(text).toContain('There is no commit to compare it with here');
  });
});

describe('how to review, in the first message', () => {
  const start = { head: 'c'.repeat(40), base: 'd'.repeat(40), baseRef: 'main' };

  it('by default: by reading, with no build and no tests (CI does that), short, with code quoted inline', () => {
    const prompt = reviewPrompt(request(), 'c'.repeat(40), start);
    expect(prompt).toContain(DEFAULT_REVIEW_INSTRUCTIONS);
    expect(DEFAULT_REVIEW_INSTRUCTIONS).toContain('Do not build the project, install its dependencies or run its tests; CI does that');
    expect(DEFAULT_REVIEW_INSTRUCTIONS).toContain('Be clear and reasonably short');
    expect(DEFAULT_REVIEW_INSTRUCTIONS).toContain('exact enough that an engineer or another model could act on it');
    expect(DEFAULT_REVIEW_INSTRUCTIONS).toContain('The brief of a finding is one or two plain sentences');
    expect(DEFAULT_REVIEW_INSTRUCTIONS).toContain('quote the code you mean inline, in backticks');
    expect(prompt).not.toMatch(/Build it|run its tests when/);
  });

  it('says each problem once, as a finding, and not again in the summary', () => {
    const prompt = reviewPrompt(request(), 'c'.repeat(40), start);
    expect(prompt).toContain('the problems, each said once, as a finding');
    expect(prompt).toContain('a brief (one or two plain sentences anyone can read)');
    expect(prompt).toContain('Do not list the problems in the summary as well');
  });

  it('the user’s own instructions take the place of Kestrel’s, and only of those', () => {
    const prompt = reviewPrompt(request(), 'c'.repeat(40), start, 'Only look for SQL injection.');
    expect(prompt).toContain('Only look for SQL injection.');
    expect(prompt).not.toContain(DEFAULT_REVIEW_INSTRUCTIONS);
    // What is reviewed, how it is handed over and that nothing is posted by the agent stay.
    expect(prompt).toContain('Review pull request #7 in acme/app');
    expect(prompt).toContain('Hand over the review with the post_review tool, once');
    expect(prompt).toContain('Do not push anything');
    // Blank instructions are Kestrel's.
    expect(reviewPrompt(request(), 'c'.repeat(40), start, '  ')).toContain(DEFAULT_REVIEW_INSTRUCTIONS);
  });
});

describe('the branch and base of a review', () => {
  it('reads the default branch a remote names', () => {
    expect(defaultBranchOf('ref: refs/heads/develop\tHEAD\n0123abc\tHEAD\n')).toBe('develop');
    expect(defaultBranchOf('0123abc\tHEAD\n')).toBe('');
    expect(defaultBranchOf('')).toBe('');
  });

  it('finds the base when the host does not say the target and this clone records no default branch', async () => {
    const { repo, fork, head } = withRequest('refs/pull/7/head');
    // As after `git remote add`: no origin/HEAD, and no remote-tracking branch yet.
    execFileSync('git', ['remote', 'set-head', 'origin', '--delete'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: repo, stdio: 'ignore' });
    const { start: found } = await reviewStart(runGit, repo, 'github', 7, null);
    expect(found).toEqual({ head, base: fork, baseRef: 'main' });
  });

  it('names its branch as Kestrel’s, not under the user’s own prefix', () => {
    expect(REVIEW_BRANCH_PREFIX).toBe('kestrel-review');
  });
});

describe('who reviews, and where', () => {
  const preset = (agent: 'claude' | 'codex', model: string) => ({ id: `${agent}-${model}`, name: model, agent, model, effort: 'high', fast: false });
  const who = (reviewers: ReturnType<typeof preset>[]): WhoDoesWhat => ({ ...NOBODY, presets: reviewers, roles: { ...NOBODY.roles, review: reviewers[0]?.id ?? null }, reviewers: reviewers.map((r) => r.id) });

  it('is the first of the user’s reviewers whose agent is connected', () => {
    const set = who([preset('codex', 'gpt'), preset('claude', 'opus')]);
    expect(reviewerPreset(set, ['claude', 'codex'])).toMatchObject({ agent: 'codex', model: 'gpt', effort: 'high' });
    expect(reviewerPreset(set, ['claude'])).toMatchObject({ agent: 'claude', model: 'opus' });
  });

  it('falls back to the first connected agent on its default model', () => {
    expect(reviewerPreset(NOBODY, ['claude'])).toEqual({ agent: 'claude', model: '', effort: '', fast: false });
    expect(reviewerPreset(NOBODY, [])).toBeNull();
  });

  it('finds the folder whose origin is the request’s repository', async () => {
    const project: Project = { id: 'p1', name: 'App', folders: [{ id: 'f1', path: '/docs', isGit: true }, { id: 'f2', path: '/app', isGit: true }, { id: 'f3', path: '/plain', isGit: false }] };
    const origins: Record<string, string> = { '/docs': 'git@github.com:acme/docs.git', '/app': 'https://github.com/Acme/App.git' };
    expect((await folderOfRequest(project, request(), async (path) => origins[path] ?? null))?.id).toBe('f2');
    expect(await folderOfRequest(project, request({ repository: 'acme/none' }), async (path) => origins[path] ?? null)).toBeNull();
  });
});

describe('starting a review', () => {
  const project: Project = { id: 'p1', name: 'App', folders: [{ id: 'f1', path: '/app', isGit: true }] };
  const found = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 7, title: 'Fix the cache', url: '', state: 'open', checks: 'none', review: 'none', baseBranch: 'develop', ...over });

  function harness(over: Partial<StartReviewDeps> = {}, sessions: Session[] = []) {
    const started: Parameters<StartReviewDeps['start']>[0][] = [];
    const gitCalls: string[][] = [];
    const sha = 'c'.repeat(40);
    const deps: StartReviewDeps = {
      projects: async () => [project],
      sessions: async () => sessions,
      originOf: async () => 'git@github.com:acme/app.git',
      git: async (_cwd, args) => {
        gitCalls.push(args);
        if (args[0] === 'rev-parse') return `${sha}\n`;
        if (args[0] === 'merge-base') return `${'d'.repeat(40)}\n`;
        return '';
      },
      byNumber: () => ({ pullRequestByNumber: async () => ready(found()) }),
      who: async () => NOBODY,
      connectedAgents: () => ['claude'],
      start: async (req) => (started.push(req), { id: 'new', review: req.review } as Session),
      ...over,
    };
    return { deps, started, gitCalls, sha };
  }

  it('starts a session in the request’s project, at its commit, with the mark and a given title', async () => {
    const h = harness();
    const session = await startReview(h.deps, request());
    expect(session.id).toBe('new');
    expect(h.started).toHaveLength(1);
    expect(h.started[0]).toMatchObject({
      agent: 'claude',
      projectId: 'p1',
      folderId: 'f1',
      title: 'Review: Fix the cache',
      start: { head: h.sha, base: 'd'.repeat(40), baseRef: 'develop', prefix: 'kestrel-review' },
      review: { key: 'github.com/acme/app/7', author: 'sam', host: 'github', number: 7, sha: h.sha, url: 'https://github.com/acme/app/pull/7' },
    });
    expect(h.gitCalls.filter(args => args[0] === 'fetch')).toEqual([['fetch', '--quiet', 'origin', '+refs/pull/7/head:refs/kestrel/review/7', '+refs/heads/develop:refs/remotes/origin/develop']]);
  });

  it('reports the fetch while it is pending and creates the session with the id the tab opened', async () => {
    const h = harness();
    let finishFetch!: () => void;
    const fetching = new Promise<void>(resolve => { finishFetch = resolve; });
    const git = h.deps.git;
    h.deps.git = async (cwd, args, opts) => {
      if (args[0] === 'fetch') {
        await fetching;
      }
      return git(cwd, args, opts);
    };
    const steps: string[] = [];
    const startId = '622e84ef-72ec-42d1-a6c4-9b01977882e6';
    const starting = startReview(h.deps, request(), { startId, progress: text => steps.push(text) });
    await vi.waitFor(() => expect(steps.at(-1)).toBe('Fetching pull request #7 and develop…'));
    expect(h.started).toHaveLength(0);
    finishFetch();
    await starting;
    expect(h.started[0]?.id).toBe(startId);
    expect(steps.at(-1)).toBe('Finding the review base…');
  });

  it.each(['claude', 'codex', 'opencode'] as const)('applies the manual start checkbox to %s', async agent => {
    const h = harness({ connectedAgents: () => [agent] });
    for (const autoPermissions of [true, false]) {
      await startReview(h.deps, request(), { autoPermissions });
      expect(h.started.at(-1)).toMatchObject({ agent, permission: autoPermissions ? 'auto' : 'ask' });
    }
  });

  it('defaults each new request to the configured mode and limits an override to one start', async () => {
    const h = harness({ permission: async () => 'ask' });
    for (const [override, expected] of [[undefined, 'ask'], [true, 'auto'], [undefined, 'ask'], [false, 'ask']] as const) {
      await startReview(h.deps, request(), { autoPermissions: override });
      expect(h.started.at(-1)?.permission).toBe(expected);
    }
  });

  it('starts in Auto unless the user chose another mode for reviews', async () => {
    const auto = harness();
    await startReview(auto.deps, request());
    expect(auto.started[0]!.permission).toBe('auto');
    const manual = harness({ permission: async () => 'ask' });
    await startReview(manual.deps, request());
    expect(manual.started[0]!.permission).toBe('ask');
    // Another device of the account (A8): this computer's mode, but never Bypass.
    const bypass = harness({ permission: async () => 'bypass' });
    await startReview(bypass.deps, request(), { remote: true });
    expect(bypass.started[0]!.permission).toBe('auto');
    const deskBypass = harness({ permission: async () => 'bypass' });
    await startReview(deskBypass.deps, request());
    expect(deskBypass.started[0]!.permission).toBe('auto');
  });

  describe('with "Reviewing" comments', () => {
    const NOW = 1_800_000_000_000;
    const claim = (by: string, minutesAgo = 20) => ({ by, at: NOW - minutesAgo * 60_000 });
    const reviewing = (standing: { other: ReturnType<typeof claim> | null; mine: ReturnType<typeof claim> | null } | Error) => {
      const announced: string[] = [];
      return {
        announced,
        comments: {
          standing: async () => {
            if (standing instanceof Error) throw standing;
            return standing;
          },
          announce: async (_request: unknown, sha: string) => void announced.push(sha),
        },
      };
    };

    it('a review Kestrel starts on its own holds back when somebody else is already reviewing, and says who', async () => {
      const r = reviewing({ other: claim('robin'), mine: null });
      const h = harness({ reviewing: r.comments, announces: async () => true, now: () => NOW });
      await expect(startReview(h.deps, request(), { automatic: true })).rejects.toThrow('robin said they are reviewing this 20 minutes ago, so Kestrel did not start a second review on its own. Start one yourself if you want it anyway.');
      expect(h.started).toHaveLength(0);
      expect(r.announced).toEqual([]);
    });

    it('a review the user starts goes ahead all the same', async () => {
      const r = reviewing({ other: claim('robin'), mine: null });
      const h = harness({ reviewing: r.comments, announces: async () => false, now: () => NOW });
      await startReview(h.deps, request());
      expect(h.started).toHaveLength(1);
    });

    it('says "Reviewing" once the review has started, when the user chose that, naming the commit', async () => {
      const r = reviewing({ other: null, mine: null });
      const h = harness({ reviewing: r.comments, announces: async () => true, now: () => NOW });
      await startReview(h.deps, request(), { automatic: true });
      expect(h.started).toHaveLength(1);
      expect(r.announced).toEqual([h.sha]);
    });

    it('says nothing when the user did not choose it, or already has a comment that stands', async () => {
      const off = reviewing({ other: null, mine: null });
      await startReview(harness({ reviewing: off.comments, announces: async () => false, now: () => NOW }).deps, request());
      expect(off.announced).toEqual([]);
      const already = reviewing({ other: null, mine: claim('me') });
      await startReview(harness({ reviewing: already.comments, announces: async () => true, now: () => NOW }).deps, request());
      expect(already.announced).toEqual([]);
    });

    it('a host that cannot be asked does not stop a review', async () => {
      const r = reviewing(new Error('gh: not signed in'));
      const h = harness({ reviewing: r.comments, announces: async () => false, now: () => NOW });
      await startReview(h.deps, request(), { automatic: true });
      expect(h.started).toHaveLength(1);
    });

    it('a comment that could not be posted is told in the review session, and the review stands', async () => {
      const notices: [string, string][] = [];
      const comments = { standing: async () => ({ other: null, mine: null }), announce: async () => Promise.reject(new Error('HTTP 403: Resource not accessible')) };
      const h = harness({ reviewing: comments, announces: async () => true, notice: (id, text) => void notices.push([id, text]), now: () => NOW });
      const session = await startReview(h.deps, request());
      expect(session.id).toBe('new');
      expect(notices).toEqual([['new', 'The review started, but Kestrel could not post the "Reviewing" comment on the pull request: HTTP 403: Resource not accessible']]);
    });
  });

  it('gives back the review already started, and starts nothing', async () => {
    const existing = { id: 'old', review: { key: 'github.com/acme/app/7' } } as Session;
    const h = harness({}, [existing]);
    expect(await startReview(h.deps, request())).toBe(existing);
    expect(h.started).toEqual([]);
  });

  it('refuses a request in no project, with no matching folder, with no agent, or already merged', async () => {
    await expect(startReview(harness().deps, request({ projectId: null }))).rejects.toThrow('acme/app is not a project in Kestrel');
    await expect(startReview(harness({ originOf: async () => 'git@github.com:acme/else.git' }).deps, request())).rejects.toThrow('No folder of App has acme/app as its origin remote any more.');
    await expect(startReview(harness({ connectedAgents: () => [] }).deps, request())).rejects.toThrow('No agent is connected');
    const merged = harness({ byNumber: () => ({ pullRequestByNumber: async () => ready(found({ state: 'merged' })) }) });
    await expect(startReview(merged.deps, request())).rejects.toThrow('This pull request is merged now');
    expect(merged.started).toEqual([]);
  });
});

it('prepares selected reviews in order and keeps going after a refusal', async () => {
  const order: string[] = [];
  const result = await startSelectedReviews(['one', 'closed', 'three'], async key => {
    order.push(key);
    if (key === 'closed') throw new Error('Already closed');
    return { id: key } as Session;
  });
  expect(order).toEqual(['one', 'closed', 'three']);
  expect(result).toEqual({ started: ['one', 'three'], failed: [{ key: 'closed', reason: 'Already closed' }] });
});

it('shares an overlapping runtime start and retries an explicit start after an automatic refusal', async () => {
  const workspace = new Workspace(memoryPersistence());
  const runtime = new SessionRuntime(workspace, {}, tempDir('data'));
  const req = request();
  const existing = await workspace.addSession({ id: 'review', title: 'Review', agent: 'claude', startedIn: null,
    review: { key: req.key, host: req.host, number: req.number, sha: 'abcdef0', url: req.url } });
  const state = vi.spyOn(workspace, 'state');
  const first = runtime.startReview(req);
  const calls = state.mock.calls.length;
  const second = runtime.startReview(req);
  expect(state.mock.calls.length).toBe(calls);
  expect(await first).toBe(await second);
  state.mockRejectedValueOnce(new Error('Automatic start refused'));
  const automatic = runtime.startReview(req, { automatic: true });
  const manual = runtime.startReview(req);
  await expect(automatic).rejects.toThrow('Automatic start refused');
  expect((await manual).id).toBe(existing.id);
});
