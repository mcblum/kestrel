// On a merge request into a release line (release/<x>.<y>): does every commit come from the default branch?
// RELEASING.md, "Patches and backports": a fix lands on main first and reaches a line by `git cherry-pick -x`, which
// writes "(cherry picked from commit <sha>)" into the message. A commit passes when one such line names a commit the
// default branch holds. A merge commit never passes: what it resolved landed nowhere else, so it is listed for review.
// A request labelled `release-only` (a version bump, a fix for that line alone) is not checked.
//
//   node scripts/ci/check-backport-origin.mjs
//
// Reads CI_MERGE_REQUEST_DIFF_BASE_SHA, CI_COMMIT_SHA, CI_MERGE_REQUEST_LABELS and CI_DEFAULT_BRANCH, and expects
// origin/<default branch> to be fetched. Exit 0 every commit is a backport (or the label says it need not be), 1 a
// commit is not, with each one listed, 2 cannot tell. The CI job allows failure: it warns, and blocks nothing yet.
import { execFileSync, spawnSync } from 'node:child_process';

export const RELEASE_ONLY = 'release-only';
const PICKED = /^\(cherry picked from commit ([0-9a-f]{7,40})\)$/gm;

/** The commits each `(cherry picked from commit <sha>)` line of a message names. */
export function pickedFrom(message) {
  return [...message.matchAll(PICKED)].map(m => m[1]);
}

/**
 * @param {{ sha: string, subject: string, message: string, merge?: boolean }[]} commits
 * @param {{ labels?: string, onDefaultBranch: (sha: string) => boolean }} options
 * @returns {{ skipped: boolean, offenders: { sha: string, subject: string, why: string }[] }}
 */
export function judge(commits, { labels = '', onDefaultBranch }) {
  if (labels.split(',').includes(RELEASE_ONLY)) return { skipped: true, offenders: [] };
  const offenders = [];
  for (const { sha, subject, message, merge = false } of commits) {
    const picked = pickedFrom(message);
    if (merge) offenders.push({ sha, subject, why: 'a merge commit: review what it changes by hand, or cherry-pick the commits it brings' });
    else if (!picked.length) offenders.push({ sha, subject, why: 'no "(cherry picked from commit …)" line: use git cherry-pick -x' });
    else if (!picked.some(onDefaultBranch)) offenders.push({ sha, subject, why: `${picked.join(', ')} is not on the default branch` });
  }
  return { skipped: false, offenders };
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

function run(env) {
  const base = env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  const head = env.CI_COMMIT_SHA;
  const target = `origin/${env.CI_DEFAULT_BRANCH || 'main'}`;
  if (![base, head].every(sha => /^[0-9a-f]{40}$/.test(sha ?? ''))) {
    console.error('!! cannot tell: no merge request comparison (CI_MERGE_REQUEST_DIFF_BASE_SHA, CI_COMMIT_SHA)');
    return 2;
  }
  // Every commit, merges included: --parents gives each commit's parents after it, so a merge has two or more.
  const commits = git('rev-list', '--parents', '--reverse', `${base}..${head}`).split('\n').filter(Boolean)
    .map(line => line.split(' '))
    .map(([sha, ...parents]) => ({ sha, merge: parents.length > 1, subject: git('log', '-1', '--format=%s', sha).trim(),
      message: git('log', '-1', '--format=%B', sha) }));
  const onDefaultBranch = sha => spawnSync('git', ['merge-base', '--is-ancestor', sha, target]).status === 0;
  const { skipped, offenders } = judge(commits, { labels: env.CI_MERGE_REQUEST_LABELS ?? '', onDefaultBranch });
  if (skipped) {
    console.log(`Labelled ${RELEASE_ONLY}: these commits are for the release line alone.`);
    return 0;
  }
  if (!offenders.length) {
    console.log(`Every commit (${commits.length}) was cherry-picked from ${target}.`);
    return 0;
  }
  console.log(`A fix lands on ${target} first, then reaches a release line with git cherry-pick -x. Label the merge request ${RELEASE_ONLY} if these commits are for this line alone.`);
  for (const { sha, subject, why } of offenders) console.log(`  ${sha.slice(0, 12)} ${subject}: ${why}`);
  return 1;
}

if (import.meta.main) {
  try {
    process.exit(run(process.env));
  } catch (error) {
    console.error(`!! cannot tell: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
