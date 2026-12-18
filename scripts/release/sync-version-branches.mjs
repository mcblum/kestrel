#!/usr/bin/env node
// Keeps each version's branch (`feat/<x.y.z>`, RELEASING.md "Betas come from the version's branch") merged with main.
// Run by CI on main after every push: for each version's branch that main is not already in, merge main into it, as a
// merge and never a rebase, and push that merge, never forced. The branch keeps its own version in app/package.json
// (main's releases change the same line); any other conflict pushes nothing and is said on the branch's merge request,
// for a person to merge by hand.
//
//   node scripts/release/sync-version-branches.mjs --remote <url or path> [--main main]
//
// Exit 0: every version's branch has main in it. 3: at least one could not be merged (a conflict, or the branch moved
// while it was being merged); CI shows that as a warning, and the next push to main tries again. 2: something else.
//
// With KESTREL_GITLAB_TOKEN set, git reaches the remote with it (as a header, never in a URL or a log), and with
// CI_API_V4_URL and CI_PROJECT_ID also set, a conflict is said once on the branch's open merge request.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const VERSION_BRANCH = /^feat\/\d+\.\d+\.\d+$/;
export const NOT_SYNCED = 3;
const PACKAGE = 'app/package.json';
const MARKER = '<!-- kestrel: main into the version branch -->';
const VERSION_LINE = /("version"\s*:\s*")([^"]*)(")/;

/** The version app/package.json's text carries, or null. */
export const versionOf = (text) => text.match(VERSION_LINE)?.[2] ?? null;

/** The same text with its version set to `version`; nothing else changes. */
export const withVersion = (text, version) => text.replace(VERSION_LINE, (_, a, _v, c) => `${a}${version}${c}`);

function git(cwd, args, env) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  return { ok: run.status === 0, code: run.status, out: (run.stdout ?? '').trim(), err: (run.stderr ?? '').trim() };
}

function must(cwd, args, env) {
  const r = git(cwd, args, env);
  if (!r.ok) throw new Error(`git ${args[0]} failed: ${r.err || r.out}`);
  return r.out;
}

/** The environment that hands git the token as a header for this run only. */
function authEnv(token) {
  if (!token) return {};
  const basic = Buffer.from(`oauth2:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` };
}

/** One stage of a file in a conflicted merge (1 base, 2 ours, 3 theirs), or '' when that side has none. */
const stage = (cwd, n, path) => git(cwd, ['show', `:${n}:${path}`]).out;

/**
 * Settles app/package.json in a merge under way: the branch's version wins, and every other line merges as git would.
 * Returns whether the file is settled (false: a conflict elsewhere in it, left for a person).
 */
function settlePackage(cwd, unmerged) {
  if (unmerged.includes(PACKAGE)) {
    const ours = stage(cwd, 2, PACKAGE);
    const version = versionOf(ours);
    if (!version) return false;
    const dir = mkdtempSync(join(tmpdir(), 'kestrel-sync-'));
    try {
      const files = [['ours', ours], ['base', withVersion(stage(cwd, 1, PACKAGE), version)], ['theirs', withVersion(stage(cwd, 3, PACKAGE), version)]];
      for (const [name, text] of files) writeFileSync(join(dir, name), text.endsWith('\n') ? text : `${text}\n`);
      const merged = spawnSync('git', ['merge-file', '-p', join(dir, 'ours'), join(dir, 'base'), join(dir, 'theirs')], { cwd, encoding: 'utf8' });
      if (merged.status !== 0) return false;
      writeFileSync(join(cwd, PACKAGE), merged.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    must(cwd, ['add', PACKAGE]);
  }
  return true;
}

/** Keeps the branch's version when main's change to the line merged without a conflict. */
function keepVersion(cwd, branchRef) {
  const before = versionOf(git(cwd, ['show', `${branchRef}:${PACKAGE}`]).out);
  const now = git(cwd, ['show', `:0:${PACKAGE}`]);
  if (!before || !now.ok || versionOf(now.out) === before) return;
  writeFileSync(join(cwd, PACKAGE), withVersion(now.out, before));
  must(cwd, ['add', PACKAGE]);
}

/** Merges main into one version's branch and pushes it. Returns what happened, in words, and whether it is synced. */
export function syncBranch(cwd, { remote, branch, main, env }) {
  const theirs = `refs/remotes/sync/${main}`;
  const ours = `refs/remotes/sync/${branch}`;
  if (git(cwd, ['merge-base', '--is-ancestor', theirs, ours]).ok) return { synced: true, said: `${branch}: already has ${main}.` };
  must(cwd, ['checkout', '-q', '-B', 'kestrel-sync', ours]);
  const message = `Merge branch '${main}' into ${branch}`;
  const merge = git(cwd, ['merge', '--no-ff', '--no-commit', '--no-edit', theirs]);
  const unmerged = merge.ok ? [] : must(cwd, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
  if (!merge.ok && unmerged.length === 0) {
    git(cwd, ['merge', '--abort']);
    throw new Error(`git merge failed: ${merge.err || merge.out}`);
  }
  const packageSettled = settlePackage(cwd, unmerged);
  const left = unmerged.filter((f) => f !== PACKAGE || !packageSettled);
  if (left.length > 0) {
    git(cwd, ['merge', '--abort']);
    return { synced: false, conflicts: left, said: `${branch}: merging ${main} conflicts in ${left.join(', ')}; nothing was pushed.` };
  }
  keepVersion(cwd, ours);
  must(cwd, ['commit', '-q', '--no-verify', '-m', message]);
  const push = git(cwd, ['push', '-q', remote, `HEAD:refs/heads/${branch}`], env);
  if (!push.ok) return { synced: false, said: `${branch}: the merge was not pushed (${push.err || 'refused'}); the next push to ${main} tries again.` };
  return { synced: true, said: `${branch}: merged ${main} and pushed ${must(cwd, ['rev-parse', '--short', 'HEAD'])}.` };
}

/** Says a conflict once on the branch's open merge request; the same files again say nothing more. */
async function sayConflict({ api, project, token, branch, main, files, sha }) {
  const headers = { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' };
  const base = `${api}/projects/${encodeURIComponent(project)}`;
  const mrs = await (await fetch(`${base}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}&target_branch=${encodeURIComponent(main)}`, { headers })).json();
  const mr = Array.isArray(mrs) ? mrs[0] : null;
  if (!mr) return `${branch}: no open merge request to say it on.`;
  const list = files.map((f) => `- \`${f}\``).join('\n');
  const notes = await (await fetch(`${base}/merge_requests/${mr.iid}/notes?sort=desc&order_by=created_at&per_page=20`, { headers })).json();
  const last = Array.isArray(notes) ? notes.find((n) => n.body?.includes(MARKER)) : null;
  if (last?.body.includes(list)) return `${branch}: already said on !${mr.iid}.`;
  const body = `${MARKER}\nMerging \`${main}\` (${sha.slice(0, 8)}) into \`${branch}\` conflicts, so CI pushed nothing. These files need a person:\n\n${list}\n\nMerge \`${main}\` into the branch by hand (a merge, not a rebase). The version in \`${PACKAGE}\` is kept as the branch has it.`;
  const posted = await fetch(`${base}/merge_requests/${mr.iid}/notes`, { method: 'POST', headers, body: JSON.stringify({ body }) });
  return posted.ok ? `${branch}: said on !${mr.iid}.` : `${branch}: could not comment on !${mr.iid} (${posted.status}).`;
}

export async function run(argv, { cwd = process.cwd(), env = process.env, log = console.log } = {}) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const remote = opt('--remote');
  const main = opt('--main', 'main');
  if (!remote) throw new Error('usage: sync-version-branches.mjs --remote <url or path> [--main main]');
  const auth = authEnv(env.KESTREL_GITLAB_TOKEN);
  must(cwd, ['fetch', '-q', '--no-tags', remote, `+refs/heads/${main}:refs/remotes/sync/${main}`, '+refs/heads/feat/*:refs/remotes/sync/feat/*'], auth);
  const branches = must(cwd, ['for-each-ref', '--format=%(refname:strip=3)', 'refs/remotes/sync/feat/'])
    .split('\n')
    .filter((b) => VERSION_BRANCH.test(b));
  if (branches.length === 0) log('No version branch (feat/<x.y.z>) to keep merged.');
  const sha = must(cwd, ['rev-parse', `refs/remotes/sync/${main}`]);
  let allSynced = true;
  for (const branch of branches) {
    const result = syncBranch(cwd, { remote, branch, main, env: auth });
    log(result.said);
    if (result.synced) continue;
    allSynced = false;
    if (result.conflicts && env.KESTREL_GITLAB_TOKEN && env.CI_API_V4_URL && env.CI_PROJECT_ID) {
      log(await sayConflict({ api: env.CI_API_V4_URL, project: env.CI_PROJECT_ID, token: env.KESTREL_GITLAB_TOKEN, branch, main, files: result.conflicts, sha }));
    }
  }
  return allSynced ? 0 : NOT_SYNCED;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    },
  );
}
