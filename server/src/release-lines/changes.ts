// The changes the Releases view counts (release-lines-plan.md, B.2): a line's commits since its version was set, each
// with the request it came from where its message says, and the develop changes a line lacks, by patch-id, so a
// cherry-picked change counts as present.
import type { HostKind } from '@kestrel/agent-contract/core';
import { SUBJECT_MAX, type UnreleasedChange } from '@kestrel/agent-contract/projects';
import type { RepoGit } from './git.ts';

/** The most develop changes counted as missing from one line; past it the count stops there. */
export const LACKS_MAX = 5_000;

const FIELD = '\x1f';
const RECORD = '\x1e';

/**
 * The request a commit's message names, as hosts write it: a squash's "Title (#123)", GitHub's "Merge pull request
 * #123", GitLab's "See merge request group/project!123". Null when it names none.
 */
export function requestNumberIn(subject: string, body: string): number | null {
  const found = /\((?:#|!)(\d{1,9})\)\s*$/.exec(subject) ?? /^Merge pull request #(\d{1,9})\b/.exec(subject) ?? /See merge request \S*!(\d{1,9})\b/.exec(body);
  const n = found ? Number(found[1]) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** `ref`'s first-parent commits after `since` (all, when null), newest first, at most `max`. */
export async function unreleasedOn(git: RepoGit, ref: string, since: string | null, host: HostKind | null, max: number): Promise<UnreleasedChange[]> {
  if (max <= 0) return [];
  const range = since ? `${since}..${ref}` : ref;
  const out = await git(['log', '--first-parent', `-n${max}`, `--format=%H${FIELD}%s${FIELD}%b${RECORD}`, range, '--']);
  return out.split(RECORD).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((record) => {
    const [sha = '', subject = '', body = ''] = record.split(FIELD);
    const number = host ? requestNumberIn(subject, body) : null;
    const change: UnreleasedChange = { sha, subject: subject.slice(0, SUBJECT_MAX) };
    return host && number !== null ? { ...change, request: { host, number } } : change;
  });
}

/** The develop changes (not merges) whose patch is on neither `lineRef` nor shared with it, newest first, at most `max`. */
export async function missingFromLine(git: RepoGit, lineRef: string, developRef: string, max = LACKS_MAX): Promise<string[]> {
  const out = await git(['log', '--no-merges', '--right-only', '--cherry-pick', `-n${max}`, '--format=%H', `${lineRef}...${developRef}`, '--']);
  return out.split('\n').filter(Boolean);
}
