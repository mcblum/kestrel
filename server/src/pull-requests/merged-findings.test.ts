// Findings left undecided leave with the request that was merged: what is about the merged work closes, what came later stays.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ready, unavailable, type ChatMessage, type PullRequest } from '@kestrel/agent-contract/core';
import { sanitizeReviewEnd, type ReviewEnd, type RoundFindings } from '@kestrel/agent-contract/reviews';
import { openCardsOf, reviewCardsOf, DEFAULT_ATTENTION_PREFS } from '@kestrel/agent-contract/sessions';
import { FindingActions } from '../finding-actions.ts';
import { ReviewEndActions } from '../review-end.ts';
import { manualTimers } from '../background/runner.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { AttentionWatch } from './attention-watch.ts';
import { mapGhItem } from './github.ts';
import { mapGlabMergeRequest } from './gitlab.ts';
import { closeMergedFindings, MergedHistory, mergedRequests, type Contained, type MergedRequest } from './merged-findings.ts';
import { ReviewedCommits } from './reviewed-commit.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const WORK = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
const MERGED = Date.parse('2026-12-24T10:00:00Z');
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 7, title: 'Work', state: 'merged', checks: 'passing', review: 'none', url: '', headSha: HEAD, mergedAt: MERGED, ...over });
const lookup = (...pullRequests: PullRequest[]) => ready({ host: 'github' as const, pullRequests });
const round = (reviewerId: string, reviewed: string | undefined = WORK): RoundFindings => ({
  ...(reviewed ? { reviewed } : {}),
  reviewer: 'Reviewer', reviewerId, round: 1, rounds: 1, verdict: 'findings', summary: '', final: true,
  findings: [{ id: 'f1', brief: 'One.', priority: 'medium', blocking: false, refs: [] }],
});
const end = (reviewerId: string, card: string, over: Partial<ReviewEnd> = {}): ReviewEnd => ({ reviewer: 'Reviewer', reviewerId, rounds: 1, card, state: 'open', ...over });
const message = (id: string, over: Partial<ChatMessage>): ChatMessage => ({ id, author: 'agent', time: '', text: '', ...over });

function conversation(start: ChatMessage[]) {
  let messages = start;
  const settled = vi.fn(async () => undefined);
  const base = {
    messages: () => messages,
    showCard: (_id: string, card: { id: string; roundFindings?: RoundFindings; reviewEnd?: ReviewEnd }) => {
      messages = messages.map((m) => (m.id === card.id ? { ...m, ...(card.roundFindings ? { roundFindings: card.roundFindings } : {}), ...(card.reviewEnd ? { reviewEnd: card.reviewEnd } : {}) } : m));
    },
    send: async () => { throw new Error('nothing is sent for a merge'); },
  };
  const ends = new ReviewEndActions({ ...base, stateOf: async () => ({ state: 'attention', note: 'Needs you · Review findings' }), settle: settled });
  const findings = new FindingActions(base);
  // Only HEAD's history has the reviewed work.
  const inHead = async (commit: string, head: string): Promise<Contained> => commit === WORK && head === HEAD;
  const mergeWith = (contains: typeof inHead, ...merged: MergedRequest[]) => closeMergedFindings({
    cards: () => reviewCardsOf(messages), contains,
    closeEnd: (s, id) => ends.settleCard(s, id), closeRound: (s, id) => findings.close(s, id),
  }, 's', merged.length ? merged : [{ head: HEAD, mergedAt: MERGED }]);
  const merge = (...merged: MergedRequest[]) => mergeWith(inHead, ...merged);
  return { merge, mergeWith, add: (m: ChatMessage) => { messages = [...messages, m]; }, ends, settled, open: () => openCardsOf(messages)?.reviews ?? [], at: (id: string) => messages.find((m) => m.id === id)! };
}
const reviewedAt = (at: number, reviewed?: string) => conversation([message('r1', { roundFindings: round('a', reviewed), at }), message('e1', { reviewEnd: end('a', 'r1') })]);

describe('what was merged', () => {
  it('reads the merge time from both hosts, for a merged request only', () => {
    expect(mapGhItem({ number: 7, state: 'MERGED', mergedAt: '2026-12-24T10:00:00Z' }).mergedAt).toBe(MERGED);
    expect(mapGhItem({ number: 7, state: 'OPEN', mergedAt: null }).mergedAt).toBeUndefined();
    expect(mapGlabMergeRequest({ iid: 7, state: 'merged', merged_at: '2026-12-24T10:00:00.250Z' }).mergedAt).toBe(MERGED + 250);
    expect(mapGlabMergeRequest({ iid: 7, state: 'merged', merged_at: 'nonsense' }).mergedAt).toBeUndefined();
  });

  it('names the merged requests only, and none whose commit the host does not give', () => {
    expect(mergedRequests(lookup(pr(), pr({ number: 8, state: 'open' }), pr({ number: 9, state: 'closed' }), pr({ number: 10, headSha: undefined })))).toEqual([{ head: HEAD, mergedAt: MERGED }]);
    expect(mergedRequests(unavailable('offline'))).toEqual([]);
  });
});

describe('the commits', () => {
  const work = () => {
    const repo = makeRepo();
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const commit = (file: string) => { writeFileSync(join(repo, file), file); git('add', '.'); git('commit', '-q', '-m', file); return git('rev-parse', 'HEAD'); };
    return { repo, git, commit };
  };

  it('a round is of the commit checked out from its start to its end, on every turn of it', async () => {
    const { repo, commit } = work();
    const sha = commit('b.txt');
    const rounds = new ReviewedCommits();
    await rounds.start('r', 1, repo);
    await rounds.start('r', 1, repo);
    expect(await rounds.of('r', 1, repo)).toBe(sha);
    // Another round, one whose start was not seen (a restart), and a session without a worktree.
    expect(await rounds.of('r', 2, repo)).toBeUndefined();
    expect(await new ReviewedCommits().of('r', 1, repo)).toBeUndefined();
    expect(await rounds.of('r', 1, null)).toBeUndefined();
    const next = commit('c.txt');
    await rounds.start('r', 2, repo);
    expect(await rounds.of('r', 2, repo)).toBe(next);
  });

  it('a round is of no commit when the checkout changed while it was read', async () => {
    const { repo, git, commit } = work();
    commit('b.txt');
    const during = async (change: () => void) => {
      const rounds = new ReviewedCommits();
      await rounds.start('r', 1, repo);
      change();
      // A later turn of the round does not start it over.
      await rounds.start('r', 1, repo);
      return rounds.of('r', 1, repo);
    };
    expect(await during(() => undefined)).toBeDefined();
    expect(await during(() => commit('c.txt'))).toBeUndefined();
    expect(await during(() => { git('checkout', '-q', 'HEAD~1'); git('checkout', '-q', '-'); })).toBeUndefined();
    expect(await during(() => writeFileSync(join(repo, 'd.txt'), 'not committed'))).toBeUndefined();
    // Uncommitted when the round started, committed when it ended.
    expect(await during(() => commit('d.txt'))).toBeUndefined();
  });

  it('a round is of no commit when a file was edited, or made, and put back while it was read', async () => {
    const { repo, git, commit } = work();
    mkdirSync(join(repo, 'src'));
    commit('src/b.txt');
    const during = async (change: () => void) => {
      const rounds = new ReviewedCommits();
      await rounds.start('r', 1, repo);
      change();
      expect(git('status', '--porcelain')).toBe('');
      return rounds.of('r', 1, repo);
    };
    const file = join(repo, 'src/b.txt');
    const { atime, mtime } = statSync(file);
    expect(await during(() => { writeFileSync(file, 'other text'); writeFileSync(file, 'src/b.txt'); utimesSync(file, atime, mtime); })).toBeUndefined();
    expect(await during(() => { writeFileSync(file, 'other text'); git('checkout', '--', 'src/b.txt'); })).toBeUndefined();
    expect(await during(() => { writeFileSync(join(repo, 'src/new.txt'), 'new'); rmSync(join(repo, 'src/new.txt')); })).toBeUndefined();
    // Reading changes nothing, and neither does work in a directory git ignores.
    writeFileSync(join(repo, '.gitignore'), 'out\n');
    mkdirSync(join(repo, 'out'));
    commit('c.txt');
    expect(await during(() => { readFileSync(file); git('diff', 'HEAD~1'); writeFileSync(join(repo, 'out/log'), 'x'); })).toBe(git('rev-parse', 'HEAD'));
  });

  it('a round is of no commit where git does not report every change', async () => {
    const { repo, git, commit } = work();
    commit('b.txt');
    const read = async () => {
      const rounds = new ReviewedCommits();
      await rounds.start('r', 1, repo);
      return rounds.of('r', 1, repo);
    };
    expect(await read()).toBeDefined();
    git('update-index', '--assume-unchanged', 'b.txt');
    expect(await read()).toBeUndefined();
    git('update-index', '--no-assume-unchanged', 'b.txt');
    // An empty directory: git status is clean, and what is made in it and removed would not be seen.
    mkdirSync(join(repo, 'empty'));
    expect(await read()).toBeUndefined();
  });

  it('a round is of no commit when a tracked link leads to anything but a tracked file', async () => {
    const linked = async (target: string, during: (repo: string) => void = () => undefined) => {
      const { repo, git, commit } = work();
      writeFileSync(join(repo, '.gitignore'), 'out\n');
      mkdirSync(join(repo, 'src'));
      mkdirSync(join(repo, 'out'));
      writeFileSync(join(repo, 'out/notes'), 'first');
      symlinkSync('../a.txt', join(repo, 'out/link'));
      mkdirSync(join(repo, 'src/out'));
      writeFileSync(join(repo, 'src/out/cache'), 'first');
      symlinkSync('a.txt', join(repo, 'file'));
      commit('src/b.txt');
      symlinkSync(target, join(repo, 'src/link'));
      git('add', '.');
      git('commit', '-q', '-m', 'link');
      const rounds = new ReviewedCommits();
      await rounds.start('r', 1, repo);
      during(repo);
      expect(git('status', '--porcelain')).toBe('');
      return (await rounds.of('r', 1, repo)) === git('rev-parse', 'HEAD');
    };
    expect(await linked('../out/notes', (repo) => writeFileSync(join(repo, 'out/notes'), 'read by the reviewer'))).toBe(false);
    // A directory shows the ignored files in it as if they were tracked: read here as src/link/out/cache.
    for (const target of ['.', '../src', '..']) expect([target, await linked(target, (repo) => writeFileSync(join(repo, 'src/out/cache'), 'read by the reviewer'))]).toEqual([target, false]);
    // Outside the worktree, nothing at all, an absolute path, through an ignored link, and back up through a tracked one.
    for (const target of ['../../elsewhere', 'missing', '/etc/hosts', '../out/link', '../file/../a.txt']) expect([target, await linked(target)]).toEqual([target, false]);
    // A tracked file, and another tracked link to one, are part of what was read.
    for (const target of ['b.txt', '../a.txt', '../src/b.txt', '../file']) expect([target, await linked(target)]).toEqual([target, true]);
  });

  it('a round is of no commit when a chain of tracked links ends in a directory', async () => {
    const { repo, git, commit } = work();
    writeFileSync(join(repo, '.gitignore'), 'cache\n');
    mkdirSync(join(repo, 'src/cache'), { recursive: true });
    writeFileSync(join(repo, 'src/cache/output'), 'first');
    symlinkSync('src', join(repo, 'alias'));
    symlinkSync('alias', join(repo, 'alias2'));
    commit('src/b.txt');
    const rounds = new ReviewedCommits();
    await rounds.start('r', 1, repo);
    writeFileSync(join(repo, 'alias2/cache/output'), 'read by the reviewer');
    expect(git('status', '--porcelain')).toBe('');
    expect(await rounds.of('r', 1, repo)).toBeUndefined();
  });

  it('a round is of no commit where git keeps no reflog to see a move in', async () => {
    const { repo, git } = work();
    git('reflog', 'expire', '--expire=all', '--all');
    const rounds = new ReviewedCommits();
    await rounds.start('r', 1, repo);
    expect(await rounds.of('r', 1, repo)).toBeUndefined();
  });

  it('a merged request contains its earlier commits, and not those of another branch or made after it', async () => {
    const { repo, git, commit } = work();
    git('checkout', '-q', '-b', 'feat/a');
    const reviewed = commit('a1.txt');
    const head = commit('a2.txt');
    const later = commit('a3.txt');
    git('checkout', '-q', '-b', 'feat/b', 'main');
    const other = commit('b1.txt');
    const history = new MergedHistory(async () => { throw new Error('nothing to fetch'); });
    expect(await history.contains(repo, reviewed, head)).toBe(true);
    expect(await history.contains(repo, later, head)).toBe(false);
    expect(await history.contains(repo, other, head)).toBe(false);
  });

  it('fetches a merged commit pushed from elsewhere, and asks again only later when it could not', async () => {
    const there = work();
    const here = work();
    const reviewed = there.commit('b.txt');
    const head = there.commit('c.txt');
    let now = 0;
    let online = false;
    const fetch = vi.fn(async (repo: string) => {
      if (!online) throw new Error('offline');
      execFileSync('git', ['fetch', '-q', '--no-write-fetch-head', there.repo, 'main'], { cwd: repo, stdio: 'ignore' });
    });
    const history = new MergedHistory(fetch, () => now);
    const minutes = (n: number) => n * 60_000;
    expect(await history.contains(here.repo, reviewed, head)).toEqual({ againIn: minutes(5) });
    now = minutes(1);
    expect(await history.contains(here.repo, reviewed, head)).toEqual({ againIn: minutes(4) });
    expect(fetch).toHaveBeenCalledTimes(1);
    // Twice as long after each failure, up to an hour.
    for (const wait of [10, 20, 40, 60, 60]) {
      now += minutes(60);
      expect(await history.contains(here.repo, reviewed, head)).toEqual({ againIn: minutes(wait) });
    }
    online = true;
    now += minutes(60);
    expect(await history.contains(here.repo, reviewed, head)).toBe(true);
  });
});

describe('findings of merged work', () => {
  it('closes the open review end without counting it as the user carrying on, and the session stops needing them', async () => {
    const c = reviewedAt(MERGED - 1000);
    await c.merge();
    expect(c.open()).toEqual([]);
    expect(c.at('e1').reviewEnd).toMatchObject({ state: 'closed' });
    expect(c.at('e1').reviewEnd!.continued).toBeUndefined();
    expect(c.settled).toHaveBeenCalledOnce();
  });

  it('closes a last round no review end decides, and every reviewer\'s', async () => {
    const c = conversation([message('r1', { roundFindings: round('a'), at: MERGED - 1000 }), message('r2', { roundFindings: round('b'), at: MERGED - 500 }), message('e2', { reviewEnd: end('b', 'r2') })]);
    await c.merge();
    expect(c.open()).toEqual([]);
    expect(c.at('r1').roundFindings!.closed).toBe(true);
  });

  it('keeps findings whose commit the merged requests do not contain, whatever the times say', async () => {
    const c = reviewedAt(MERGED - 1000);
    await c.merge({ head: OTHER, mergedAt: MERGED + 60_000 });
    expect(c.open()).toHaveLength(1);
    await c.merge({ head: OTHER, mergedAt: MERGED + 60_000 }, { head: HEAD, mergedAt: MERGED });
    expect(c.open()).toEqual([]);
  });

  it('keeps a card that does not say which commit it is about', async () => {
    const c = conversation([message('r1', { roundFindings: { ...round('a'), reviewed: undefined }, at: MERGED - 1000 }), message('e1', { reviewEnd: end('a', 'r1') })]);
    await c.merge();
    expect(c.open()).toHaveLength(1);
  });

  it('keeps a card made after the merge, as exactly as the host dates it', async () => {
    const open = async (madeAt: number, mergedAt: number) => {
      const c = reviewedAt(madeAt);
      await c.merge({ head: HEAD, mergedAt });
      return c.open().length;
    };
    // Whole seconds: the same second may be either side of the merge, and the work is known to be in it.
    expect(await Promise.all([open(MERGED + 250, MERGED), open(MERGED + 900, MERGED), open(MERGED + 1000, MERGED)])).toEqual([0, 0, 1]);
    // Fractions: the order is known.
    expect(await Promise.all([open(MERGED + 200, MERGED + 250), open(MERGED + 900, MERGED + 250)])).toEqual([0, 1]);
  });

  it('leaves a card the user restored, also after a reload', async () => {
    const c = reviewedAt(MERGED - 1000);
    await c.merge();
    await c.ends.act('s', 'e1', 'reopen');
    await c.merge();
    expect(c.open()).toHaveLength(1);
    expect(sanitizeReviewEnd(JSON.parse(JSON.stringify(c.at('e1').reviewEnd)))).toMatchObject({ state: 'open', reopened: true });
    await c.ends.act('s', 'e1', 'close');
    expect(c.open()).toEqual([]);
  });
});

describe('while git is asked', () => {
  const asked = () => {
    let answer!: (contained: Contained) => void;
    const contains = vi.fn(() => new Promise<Contained>((resolve) => { answer = resolve; }));
    return { contains, answer: (contained: Contained) => answer(contained) };
  };

  it('leaves a card the user closed and restored meanwhile', async () => {
    const c = reviewedAt(MERGED - 1000);
    const git = asked();
    const merging = c.mergeWith(git.contains);
    await c.ends.act('s', 'e1', 'close');
    await c.ends.act('s', 'e1', 'reopen');
    git.answer(true);
    await merging;
    expect(c.open()).toHaveLength(1);
    expect(c.at('e1').reviewEnd).toMatchObject({ state: 'open', reopened: true });
  });

  it('leaves the card of a round that came meanwhile, and the one it replaced', async () => {
    const c = conversation([message('r1', { roundFindings: round('a'), at: MERGED - 1000 })]);
    const git = asked();
    const merging = c.mergeWith(git.contains);
    c.add(message('r2', { roundFindings: { ...round('a', OTHER), round: 2, rounds: 2 }, at: MERGED - 500 }));
    git.answer(true);
    await merging;
    expect(c.at('r1').roundFindings!.closed).toBeUndefined();
    expect(c.at('r2').roundFindings!.closed).toBeUndefined();
  });

  it('says when to ask again only while a card still waits for an answer', async () => {
    const c = reviewedAt(MERGED - 1000);
    const contains = async (_commit: string, head: string): Promise<Contained> => head === HEAD ? true : { againIn: 5000 };
    expect(await c.mergeWith(contains, { head: OTHER, mergedAt: MERGED })).toBe(5000);
    expect(c.open()).toHaveLength(1);
    // Another merged request answers for it: nothing is owed.
    expect(await c.mergeWith(contains, { head: OTHER, mergedAt: MERGED }, { head: HEAD, mergedAt: MERGED })).toBeUndefined();
    expect(c.open()).toEqual([]);
    expect(await c.mergeWith(contains, { head: OTHER, mergedAt: MERGED })).toBeUndefined();
  });
});

describe('the watcher', () => {
  const watcher = (reviews: boolean, answer: ReturnType<typeof lookup>, merged: (id: string, requests: readonly MergedRequest[]) => Promise<number | undefined>, ids = ['s']) => new AttentionWatch({
    sessions: async () => ids.map((id) => ({ id, state: 'done' as const, note: '', ...(reviews ? { openCards: { reviews: [{ reviewerId: 'a', cardId: 'r1' }] } } : {}) })),
    lookup: () => answer, prefs: async () => DEFAULT_ATTENTION_PREFS, onChange: () => () => undefined,
    raise: async () => undefined, withdraw: async () => 0, workMerged: merged, log: () => undefined,
  });

  it('acts on a request already merged at its first look: merged on another device, or while Kestrel was closed', async () => {
    const merged = vi.fn(async () => undefined);
    await watcher(true, lookup(pr()), merged).look();
    expect(merged).toHaveBeenCalledWith('s', [{ head: HEAD, mergedAt: MERGED }]);
  });

  it('does nothing without open findings, or without a merged request', async () => {
    const merged = vi.fn(async () => undefined);
    await watcher(false, lookup(pr()), merged).look();
    await watcher(true, lookup(pr({ state: 'open', mergedAt: undefined })), merged).look();
    expect(merged).not.toHaveBeenCalled();
  });

  it('looks at the other sessions when one could not be closed', async () => {
    const seen: string[] = [];
    await watcher(true, lookup(pr()), async (id) => { seen.push(id); if (id === 's') throw new Error('disk'); return undefined; }, ['s', 't']).look();
    expect(seen).toEqual(['s', 't']);
  });

  describe('when the merged commit could not be fetched', () => {
    const offline = () => {
      const timers = manualTimers();
      const c = reviewedAt(MERGED - 1000);
      const net = { online: false };
      const contains = vi.fn(async (): Promise<Contained> => net.online || { againIn: 5000 });
      const watch = new AttentionWatch({
        sessions: async () => [{ id: 's', state: 'done' as const, note: '', openCards: { reviews: c.open() } }],
        lookup: () => lookup(pr()), prefs: async () => DEFAULT_ATTENTION_PREFS, onChange: () => () => undefined,
        raise: async () => undefined, withdraw: async () => 0, workMerged: () => c.mergeWith(contains), timers,
      });
      return { timers, c, net, contains, watch };
    };

    it('looks again by itself until it can tell, and then no more', async () => {
      const { timers, c, net, contains, watch } = offline();
      await watch.look();
      expect(c.open()).toHaveLength(1);
      // Not work owed: nothing waits for it to settle.
      await watch.settled();
      timers.advance(4999);
      expect(contains).toHaveBeenCalledTimes(1);
      timers.advance(1);
      await watch.settled();
      expect(contains).toHaveBeenCalledTimes(2);
      net.online = true;
      timers.advance(5000);
      await watch.settled();
      expect(c.open()).toEqual([]);
      expect(timers.pending()).toBe(0);
    });

    it('stops looking once the card is closed by hand, and when it is stopped', async () => {
      const closed = offline();
      await closed.watch.look();
      await closed.c.ends.act('s', 'e1', 'close');
      closed.timers.advance(5000);
      await closed.watch.settled();
      expect(closed.contains).toHaveBeenCalledTimes(1);
      expect(closed.timers.pending()).toBe(0);
      const stopped = offline();
      await stopped.watch.look();
      expect(stopped.timers.pending()).toBe(1);
      stopped.watch.stop();
      expect(stopped.timers.pending()).toBe(0);
    });
  });
});
