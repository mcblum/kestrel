// An open release cut into a line on the host (release-lines-plan.md, B.6: "refuses when the line already has an open
// cut request, linking to it"): an open request into the line from a `release-cut/<version>` branch, under any prefix.
// gh: `gh pr list --base <line> --state open`; glab: `glab mr list --target-branch=<line>` (open ones). Runners are
// injected; tests reach no host.
import type { HostKind } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import { execRunner } from '../pull-requests/github.ts';
import type { CommandRunner } from '../pull-requests/types.ts';

const LIST_TIMEOUT_MS = 15_000;
const CUT_BRANCH = /(^|\/)release-cut\/[^/]+$/;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const https = (value: unknown): string | null => (typeof value === 'string' && /^https:\/\/\S+$/.test(value) ? value : null);

/** The first open cut among a host's open requests into the line, by its address. Pure. */
export function openCutIn(host: HostKind, json: string): string | null {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) return null;
  for (const item of parsed.filter(isObject)) {
    const head = host === 'github' ? item.headRefName : item.source_branch;
    const url = https(host === 'github' ? item.url : item.web_url);
    if (typeof head === 'string' && CUT_BRANCH.test(head) && url) return url;
  }
  return null;
}

/** gh's own ceiling on one list; past it the answer is said to be incomplete rather than read as all of them. */
export const GH_LIST_LIMIT = 1000;

/**
 * Every open request into the line (review round 1, finding 11): gh with its ceiling raised from the default 30, and
 * GitLab's API paged to the end, since glab's list stops at one page.
 */
export function openCutArgs(host: HostKind, line: string): [string, string[]] {
  return host === 'github'
    ? ['gh', ['pr', 'list', `--base=${line}`, '--state=open', '--limit', String(GH_LIST_LIMIT), '--json', 'url,headRefName']]
    : ['glab', ['api', '--paginate', `projects/:id/merge_requests?state=opened&target_branch=${encodeURIComponent(line)}&per_page=100`]];
}

/** The open cut into `line` on the host; null when there is none. A host that cannot be asked is said as a refusal by the caller. */
export async function openCutOnHost(cwd: string, host: HostKind, line: string, run: CommandRunner = execRunner): Promise<string | null> {
  const [bin, args] = openCutArgs(host, line);
  let stdout: string;
  try {
    ({ stdout } = await run(bin, args, { cwd, timeoutMs: LIST_TIMEOUT_MS }));
  } catch (error) {
    throw new Refused(`Kestrel could not ask the host for open release cuts into ${line}, so it does not cut now: ${error instanceof Error ? error.message : String(error)}`);
  }
  const listed: unknown = JSON.parse(stdout);
  if (host === 'github' && Array.isArray(listed) && listed.length >= GH_LIST_LIMIT) throw new Refused(`${line} has ${GH_LIST_LIMIT} or more open requests, more than Kestrel checks for an open release cut. Close some first.`);
  return openCutIn(host, stdout);
}
