import { expect, test } from 'vitest';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import { cancelConflictCI } from './cancel-conflict-ci.ts';
import type { MergeContext } from './merge.ts';
import type { CommandRunner } from './types.ts';

const sha = 'a'.repeat(40);
const ctx: MergeContext = { host: 'gitlab', hostname: 'git.example.com', repository: 'org/project', branch: 'feat', cwd: '/repo' };
const pr: PullRequest = {
  number: 7, title: 'Fix', state: 'open', checks: 'running', review: 'none', readiness: 'conflicts',
  headSha: sha, headBranch: ctx.branch, url: 'https://git.example.com/org/project/-/merge_requests/7',
};
const pipeline = { id: 88, sha, ref: 'refs/merge-requests/7/head', status: 'running', project_id: 1 };
const mr = { iid: 7, project_id: 1, state: 'opened', has_conflicts: true, sha, source_branch: ctx.branch, web_url: pr.url, head_pipeline: pipeline };
const wanted = async () => true;

function host(...answers: unknown[]) {
  const writes: string[][] = [];
  const run: CommandRunner = async (bin, args) => {
    if (args.includes('POST')) {
      writes.push([bin, ...args]);
      return { stdout: '' };
    }
    return { stdout: JSON.stringify(answers.shift()) };
  };
  return { writes, run };
}

test('GitLab cancels only the current merge request pipeline, after checking the host again', async () => {
  const h = host(mr);
  expect(await cancelConflictCI(ctx, pr, wanted, h.run)).toBe(1);
  expect(h.writes).toEqual([['glab', 'api', '--hostname', ctx.hostname, '--method', 'POST', 'projects/org%2Fproject/pipelines/88/cancel']]);
});

test('no writes for a changed PR, a different pipeline, completed CI or stopped Autopilot', async () => {
  for (const change of [
    { state: 'closed' }, { has_conflicts: false }, { sha: 'b'.repeat(40) }, { iid: 8 }, { source_branch: 'main' },
    ...[{ sha: 'old' }, { ref: 'main' }, { ref: 'refs/merge-requests/8/head' }, { status: 'success' }, { project_id: 2 }]
      .map(fields => ({ head_pipeline: { ...pipeline, ...fields } })),
  ]) {
    const h = host({ ...mr, ...change });
    expect(await cancelConflictCI(ctx, pr, wanted, h.run)).toBe(0);
    expect(h.writes).toEqual([]);
  }
  const stopped = host(mr);
  expect(await cancelConflictCI(ctx, pr, async () => false, stopped.run)).toBe(0);
  expect(stopped.writes).toEqual([]);
});

test('GitHub cancels active PR workflows, leaving pushes and ambiguous or unrelated runs alone', async () => {
  const github = { ...ctx, host: 'github' as const, hostname: 'github.com' };
  const url = 'https://github.com/org/project/pull/7';
  const repo = { id: 123 };
  const pull = { number: 7, state: 'open', html_url: url, mergeable: false, head: { ref: 'feat', sha, repo }, base: { repo } };
  const job = { event: 'pull_request', head_sha: sha, head_branch: 'feat', status: 'in_progress', pull_requests: [{ number: 7 }] };
  const h = host(pull, { workflow_runs: [
    {}, { status: 'queued' }, { event: 'push' }, { status: 'completed' }, { head_sha: 'old' }, { head_branch: 'main' },
    { pull_requests: [] }, { pull_requests: [{ number: 8 }] }, { pull_requests: [{ number: 7 }, { number: 8 }] },
  ].map((fields, i) => ({ ...job, id: i + 1, ...fields })) });
  expect(await cancelConflictCI(github, { ...pr, url }, wanted, h.run)).toBe(2);
  expect(h.writes).toEqual([1, 2].map(id => ['gh', 'api', '--hostname', 'github.com', '--method', 'POST', 'repos/org/project/actions/runs/' + id + '/cancel']));
});
