// A merged request as a backport needs it (release-lines-plan.md, B.4 step 2): how the host merged it and the request's
// own commits, read from gh and glab with injected runners (no host is reached), and from the fake host.
import { describe, expect, it } from 'vitest';
import type { CommandRunner } from './types.ts';
import { fakeMergedRequests } from './fake.ts';
import { githubMerged, gitlabMerged, mapGhMerged, mapGlabMerged } from './merged.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const M = 'c'.repeat(40);

const ghJson = (over: Record<string, unknown> = {}) => JSON.stringify({ number: 7, title: 'Fix the crash', state: 'MERGED', isDraft: false, url: 'https://github.com/acme/shop/pull/7', baseRefName: 'main', headRefName: 'fix', mergeCommit: { oid: M }, commits: [{ oid: A, messageHeadline: 'First' }, { oid: B, messageHeadline: 'Second' }], ...over });

describe('mapGhMerged', () => {
  it('keeps the merge commit and the request\'s commits, oldest first; the method is decided from Git', () => {
    expect(mapGhMerged(ghJson())).toEqual({ host: 'github', number: 7, title: 'Fix the crash', url: 'https://github.com/acme/shop/pull/7', state: 'merged', baseBranch: 'main', mergeSha: M, method: null, commits: [{ sha: A, subject: 'First', parents: null }, { sha: B, subject: 'Second', parents: null }] });
  });

  it('has no merge commit for a request that is still open', () => {
    expect(mapGhMerged(ghJson({ state: 'OPEN', mergeCommit: null }))).toMatchObject({ state: 'open', mergeSha: null });
  });
});

describe('mapGlabMerged', () => {
  const view = { iid: 12, title: 'Fix', state: 'merged', web_url: 'https://gitlab.example.com/acme/shop/-/merge_requests/12', target_branch: 'main', sha: B, merge_commit_sha: null, squash_commit_sha: null, squash: false };
  const commits = [{ id: B, title: 'Second', parent_ids: [A] }, { id: A, title: 'First', parent_ids: ['d'.repeat(40)] }];

  it('reads a merge commit as merge', () => {
    expect(mapGlabMerged({ ...view, merge_commit_sha: M }, commits)).toMatchObject({ method: 'merge', mergeSha: M });
  });

  it('reads a squash without a merge commit as squash', () => {
    expect(mapGlabMerged({ ...view, squash: true, squash_commit_sha: M }, commits)).toMatchObject({ method: 'squash', mergeSha: M });
  });

  it('reads neither as a fast-forward, with the request\'s commits oldest first and their parents', () => {
    expect(mapGlabMerged(view, commits)).toMatchObject({ host: 'gitlab', number: 12, method: 'fast-forward', mergeSha: B, baseBranch: 'main', commits: [{ sha: A, subject: 'First', parents: 1 }, { sha: B, subject: 'Second', parents: 1 }] });
  });
});

describe('the readers', () => {
  it('asks gh for the request with its commits', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (bin, args) => { calls.push([bin, ...args]); return { stdout: ghJson() }; };
    const read = await githubMerged(run).mergedRequest('/repo', 7);
    expect(read).toMatchObject({ state: 'ready', value: { number: 7, mergeSha: M } });
    expect(calls[0]!.slice(0, 4)).toEqual(['gh', 'pr', 'view', '7']);
    expect(calls[0]!.at(-1)).toMatch(/commits/);
  });

  it('asks glab for the merge request and then its commits', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (bin, args) => {
      calls.push([bin, ...args]);
      return { stdout: args[0] === 'mr' ? JSON.stringify({ iid: 12, title: 'Fix', state: 'merged', web_url: 'https://gitlab.example.com/x/-/merge_requests/12', target_branch: 'main', sha: B, merge_commit_sha: M }) : JSON.stringify([{ id: B, title: 'Second', parent_ids: [A] }]) };
    };
    const read = await gitlabMerged(run).mergedRequest('/repo', 12);
    expect(read).toMatchObject({ state: 'ready', value: { method: 'merge', commits: [{ sha: B }] } });
    expect(calls.map((c) => c.slice(0, 2))).toEqual([['glab', 'mr'], ['glab', 'api']]);
    expect(calls[1]!.join(' ')).toMatch(/merge_requests\/12\/commits/);
  });

  it('says the host has no such request, apart from failing to ask', async () => {
    const missing: CommandRunner = async () => { throw Object.assign(new Error('fail'), { stderr: 'GraphQL: Could not resolve to a PullRequest with the number of 99.' }); };
    expect(await githubMerged(missing).mergedRequest('/repo', 99)).toEqual({ state: 'ready', value: null });
    const down: CommandRunner = async () => { throw Object.assign(new Error('fail'), { stderr: 'connection refused' }); };
    expect((await githubMerged(down).mergedRequest('/repo', 99)).state).toBe('unavailable');
  });
});

describe('fakeMergedRequests', () => {
  it('answers the records a test gives it, and null for any other number', async () => {
    const record = mapGhMerged(ghJson());
    const host = fakeMergedRequests([record]);
    expect(await host.mergedRequest('/repo', 7)).toEqual({ state: 'ready', value: record });
    expect(await host.mergedRequest('/repo', 8)).toEqual({ state: 'ready', value: null });
  });
});
