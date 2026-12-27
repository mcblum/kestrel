// Only cancel CI the host still associates with this conflicting request and commit.
// Never cancel by branch or SHA alone: pushes, releases and other PRs can share them.
import type { PullRequest } from '@kestrel/agent-contract/core';
import { execRunner } from './github.ts';
import { gitlabReadiness, pipelineChecks } from './gitlab.ts';
import type { MergeContext } from './merge.ts';
import { assertAllowed } from './push.ts';
import { NotAllowed } from './step-failure.ts';
import type { CommandRunner } from './types.ts';

const active = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

export async function cancelConflictCI(ctx: MergeContext, pr: PullRequest, stillWanted: () => Promise<boolean>, run: CommandRunner = execRunner): Promise<number> {
  const { cwd, host, hostname, repository, branch } = ctx;
  const { headSha, number } = pr;
  if (!validId(number) || !headSha || !/^[a-f0-9]{40,64}$/i.test(headSha) || pr.headBranch !== branch || pr.readiness !== 'conflicts') return 0;
  // One short budget across all requests, even when a PR has many workflows.
  const deadline = Date.now() + 5_000;
  const api = async (path: string, post = false) => {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new Error('CI cancellation timed out.');
    return run(host === 'github' ? 'gh' : 'glab',
      ['api', '--hostname', hostname, ...(post ? ['--method', 'POST'] : []), path], { cwd, timeoutMs, ...(post ? { before: () => assertAllowed(stillWanted) } : {}) });
  };
  const get = async (path: string) => JSON.parse((await api(path)).stdout);

  if (host === 'gitlab') {
    const project = 'projects/' + encodeURIComponent(repository);
    const mr = await get(project + '/merge_requests/' + number);
    if (mr.iid !== number || mr.state !== 'opened' || mr.web_url !== pr.url || mr.sha !== headSha ||
        mr.source_branch !== branch || gitlabReadiness(mr.detailed_merge_status, mr.has_conflicts) !== 'conflicts') return 0;
    const pipeline = mr.head_pipeline;
    if (!validId(pipeline?.id) || pipeline.sha !== headSha || pipeline.ref !== `refs/merge-requests/${number}/head` ||
        pipelineChecks(pipeline.status) !== 'running' || pipeline.status === 'manual' ||
        (pipeline.project_id !== undefined && pipeline.project_id !== mr.project_id)) return 0;
    if (!await stillWanted()) return 0;
    return api(project + '/pipelines/' + pipeline.id + '/cancel', true).then(() => 1, (error: unknown) => {
      if (error instanceof NotAllowed) return 0;
      throw error;
    });
  }

  const repo = 'repos/' + repository;
  const pull = await get(repo + '/pulls/' + number);
  if (pull.number !== number || pull.state !== 'open' || pull.html_url !== pr.url || pull.mergeable !== false ||
      pull.head?.sha !== headSha || pull.head.ref !== branch || !validId(pull.head.repo?.id) || pull.head.repo.id !== pull.base?.repo?.id) return 0;
  const { workflow_runs } = await get(repo + '/actions/runs?event=pull_request&head_sha=' + headSha + '&per_page=100');
  const ids = new Set<number>();
  for (const job of workflow_runs) {
    if (job.event !== 'pull_request' || job.head_sha !== headSha || job.head_branch !== branch ||
        !active.has(job.status) || !validId(job.id) || job.pull_requests?.length !== 1 ||
        job.pull_requests[0].number !== number) continue;
    ids.add(job.id);
  }
  let count = 0;
  let failed = false;
  const pending = [...ids];
  while (pending.length && await stillWanted()) {
    const results = await Promise.allSettled(pending.splice(0, 4).map(id => api(repo + '/actions/runs/' + id + '/cancel', true)));
    for (const result of results) {
      if (result.status === 'fulfilled') count++;
      else if (!(result.reason instanceof NotAllowed)) failed = true;
    }
  }
  if (failed) throw new Error('Some workflow runs could not be cancelled.');
  return count;
}
