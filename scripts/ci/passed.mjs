// Whether the commit of a push to main already passed in its merge request. Merges are fast-forward only, so what lands on
// main is the very commit that was tested, and testing it again answers nothing. A merge request tests what its changes
// affect, so they have to be the changes of the push too: from the commit main was at, and into main. A merge request into
// another branch may have the same head and have tested less. Any doubt is a no, and a no runs everything.
//
// Only what a job token may do by default is used: git over HTTPS, and downloading an artifact by its merge request's ref,
// which GitLab answers from that ref's latest successful pipeline.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const TIMEOUT_MS = 20_000;
const run = promisify(execFile);
const no = reason => ({ iid: null, reason });

/** The merge requests whose head is `sha`, from what `git ls-remote` prints. */
export const headsAt = (refs, sha) => refs.split('\n').map(line => line.match(/^([0-9a-f]{40})\trefs\/merge-requests\/(\d+)\/head$/))
  .filter(match => match?.[1] === sha).map(match => match[2]);

/** What a pipeline's choice was made about, kept in chosen-checks.json. */
export const subjectOf = env => ({ sha: env.CI_COMMIT_SHA, target: env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME,
  base: env.CI_MERGE_REQUEST_DIFF_BASE_SHA });

async function mergeRequestRefs(env) {
  const { stdout } = await run('git', ['ls-remote', env.CI_REPOSITORY_URL, 'refs/merge-requests/*/head'],
    { timeout: TIMEOUT_MS, maxBuffer: 1 << 26 });
  return stdout;
}

export async function passedInMergeRequest(env, { refs = mergeRequestRefs, get = fetch } = {}) {
  const sha = env.CI_COMMIT_SHA;
  let iids;
  try {
    iids = headsAt(await refs(env), sha);
  } catch {
    // The error would repeat the address, which holds the job's token.
    return no('Cannot list the merge requests');
  }
  if (!iids.length) return no('No merge request has this commit');
  for (const iid of iids) {
    try {
      const response = await get(`${env.CI_API_V4_URL}/projects/${env.CI_PROJECT_ID}/jobs/artifacts/refs/merge-requests/${iid}/head` +
        '/raw/chosen-checks.json?job=choose-checks', { headers: { 'JOB-TOKEN': env.CI_JOB_TOKEN }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.ok) {
        // The latest pipeline that passed may be an earlier commit's.
        const { subject } = await response.json();
        const same = subject?.sha === sha && !!subject.base && subject.base === env.CI_COMMIT_BEFORE_SHA &&
          !!subject.target && subject.target === env.CI_DEFAULT_BRANCH;
        if (same) return { iid, reason: 'passed' };
      }
      console.error(`!${iid}: ${response.ok ? 'what passed last was another commit or other changes' : `GitLab answered ${response.status}`}`);
    } catch (error) {
      console.error(`!${iid}: ${error.name}`);
    }
  }
  return no('No merge request pipeline of these changes is known to have passed');
}
