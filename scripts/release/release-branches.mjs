// Which branch may publish which version: Kestrel's release process (RELEASING.md, "Branches"), not the app's channel
// rule (app/release-channel.mjs says which feed a version goes to; this says which branch may send it there).
//
//   the default branch (main)   betas only (1.2.3-beta.4)
//   release/<major>.<minor>     stable versions of that minor only (1.2.3 on release/1.2)
//   anywhere else               nothing
//
// Outside CI (no branch: a manual make-release.sh --feeds) every version is allowed, and the feeds decide.
//
//   node scripts/release/release-branches.mjs allows <branch> <default branch> <version>
//   node scripts/release/release-branches.mjs refuses <target branch> <default branch> <version>
//
// allows: exit 0 allowed (silent), 1 not from this branch (one line saying why), 2 a mistake that must fail the
// pipeline: a version of another line on a release branch, a version that is not 1.2.3 or 1.2.3-beta.4, or a branch
// without the default branch to compare it with.
// refuses: the merge request check (the check-release-version job). Exit 1 with the reason for exactly the mistakes
// allows exits 2 for, so a merge request cannot bring them to the branch; 0 otherwise.
import { parseVersion } from '../../app/release-channel.mjs';

/** A release line's branch name, as `.gitlab-ci.yml`'s `&release-line` rule matches it. */
export const RELEASE_LINE = /^release\/([0-9]+)\.([0-9]+)$/;

/**
 * @param {string | undefined} branch        CI_COMMIT_BRANCH ('' or undefined: not a branch pipeline, or not CI)
 * @param {string | undefined} defaultBranch CI_DEFAULT_BRANCH
 * @param {string} version                   app/package.json's version
 * @returns {{ code: 0 | 1 | 2, reason: string }}
 */
export function branchAllows(branch, defaultBranch, version) {
  let parsed;
  try {
    parsed = parseVersion(version);
  } catch (error) {
    return { code: 2, reason: error instanceof Error ? error.message : String(error) };
  }
  if (!branch) return { code: 0, reason: 'not a branch pipeline: the feeds decide' };
  if (!defaultBranch) return { code: 2, reason: `cannot tell what ${branch} may release: the default branch is not known` };
  const line = `${parsed.major}.${parsed.minor}`;
  const isBeta = parsed.beta !== null;
  if (branch === defaultBranch) {
    if (isBeta) return { code: 0, reason: `${branch} publishes betas` };
    return { code: 1, reason: `no release due on ${branch}: ${branch} publishes betas; stable ${version} is released from release/${line}` };
  }
  const match = RELEASE_LINE.exec(branch);
  if (!match) {
    return { code: 1, reason: `no release due on ${branch}: only ${defaultBranch} (betas) and release/<major>.<minor> (stable versions of that minor) publish` };
  }
  const branchLine = `${Number(match[1])}.${Number(match[2])}`;
  if (branchLine !== line) {
    return { code: 2, reason: `${branch} publishes stable ${branchLine}.x versions only, and app/package.json says ${version}: set a ${branchLine}.x version, or release ${version} from ${isBeta ? defaultBranch : `release/${line}`}` };
  }
  if (isBeta) return { code: 1, reason: `no release due on ${branch}: ${branch} publishes stable ${branchLine}.x versions only; betas come from ${defaultBranch}` };
  return { code: 0, reason: `${branch} publishes stable ${branchLine}.x versions` };
}

if (import.meta.main) {
  const [command, branch, defaultBranch, version] = process.argv.slice(2);
  if (!['allows', 'refuses'].includes(command) || version === undefined) {
    console.error('usage: release-branches.mjs allows|refuses <branch> <default branch> <version>');
    process.exit(2);
  }
  const { code, reason } = branchAllows(branch, defaultBranch, version);
  if (code === 1 && command === 'allows') console.log(reason);
  else if (code === 2) console.error(`!! ${reason}`);
  if (command === 'refuses') process.exit(code === 2 ? 1 : 0);
  process.exit(code);
}
