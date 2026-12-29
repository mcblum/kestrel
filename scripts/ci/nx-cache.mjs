// Which shared Nx cache rights this CI job has: prints `write`, `read` or `off` (DEVELOPMENT.md, "The shared Nx cache").
// Only a protected branch's own pipeline writes. What a merge request built could otherwise be replayed on main
// (CVE-2025-36852), so a merge request reads with a token the server refuses writes from. This file cannot enforce
// that, since a merge request runs its own copy: the server does, with the project setting that keeps protected
// variables out of merge requests.
//
// Nx stops the whole run when the server refuses a token, so it is tried first. A cache that is missing,
// down or misconfigured makes a job slower, never red.
const TIMEOUT = 3000;

/** GitLab gives a merge request between two protected branches the protected variables unless the project says no. The
 *  job is then already running the merge request's code with the write token in reach, too late to take it back. */
const exposed = env => env.CI_PIPELINE_SOURCE === 'merge_request_event' && !!env.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN;

export function rights(env) {
  if (!env.NX_SELF_HOSTED_REMOTE_CACHE_SERVER) return 'off';
  if (exposed(env)) return 'off';
  if (env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME?.startsWith('github-pr/')) return 'off';
  const trusted = env.CI_COMMIT_REF_PROTECTED === 'true' && env.CI_PIPELINE_SOURCE !== 'merge_request_event';
  if (trusted && env.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN) return 'write';
  return env.NX_CACHE_READ_TOKEN ? 'read' : 'off';
}

/** Null when the server answers this token as a cache does, otherwise what is wrong. Never repeats the token. A proxy
 *  with no cache behind it answers 404 as well, and Nx stops at the first upload to one. Only a cache asks for a token. */
export async function problem(server, token, timeout = TIMEOUT) {
  const status = async headers => {
    const response = await fetch(`${server.replace(/\/+$/, '')}/v1/cache/1`, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(timeout),
    });
    await response.body?.cancel();
    return response.status;
  };
  try {
    const [known, unknown] = await Promise.all([status({ authorization: `Bearer ${token}` }), status({})]);
    if (known !== 200 && known !== 404) return `it answered ${known}`;
    return unknown === 401 ? null : `it answered ${unknown} without a token, where a cache answers 401`;
  } catch (error) {
    return error.name === 'TimeoutError' ? 'it did not answer in time' : 'it cannot be reached';
  }
}

export async function decide(env, timeout) {
  const chosen = rights(env);
  if (exposed(env)) {
    return { chosen, reason: 'WARNING: this merge request was given the write token. Clear "Allow merge request pipelines ' +
      'to access protected variables and runners" in the project\'s CI/CD settings, then replace the token' };
  }
  if (chosen === 'off') return { chosen, reason: 'not set up for this job' };
  const token = chosen === 'write' ? env.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN : env.NX_CACHE_READ_TOKEN;
  const wrong = await problem(env.NX_SELF_HOSTED_REMOTE_CACHE_SERVER, token, timeout);
  return wrong ? { chosen: 'off', reason: wrong } : { chosen, reason: 'ready' };
}

if (import.meta.main) {
  const { chosen, reason } = await decide(process.env);
  console.error(`Shared Nx cache: ${chosen} (${reason})`);
  console.log(chosen);
}
