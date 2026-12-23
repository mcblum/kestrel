// For tests only: a project's repository as a person has it, a clone of an `origin` that lives in a bare repository
// beside it, so pushes, fetches and remote-tracking branches behave as with a Git host. Nothing here reaches a network.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';
import { ProjectVersions } from './project-versions.ts';
import { hostTagRef, remoteRef, repoGit, type RepoGit } from './git.ts';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com', GIT_CONFIG_NOSYSTEM: '1' };

export interface TestRepo {
  /** The bare repository standing in for the host. */
  origin: string;
  /** The project's checkout, cloned from it. */
  clone: string;
  git(...args: string[]): string;
  /** Writes files and commits them on the branch checked out now; answers the commit. */
  commit(subject: string, files: Record<string, string>, body?: string): string;
  /** Pushes branches to origin and fetches, as a person's pushes and an earlier read by Kestrel would leave the clone. */
  push(...branches: string[]): void;
  /** Pushes tags to origin and fetches, likewise. */
  pushTags(...tags: string[]): void;
  done(): void;
}

export function testRepo(defaultBranch = 'main'): TestRepo {
  const root = mkdtempSync(join(tmpdir(), 'release-lines-'));
  const origin = join(root, 'origin.git');
  const clone = join(root, 'clone');
  execFileSync('git', ['init', '--quiet', '--bare', `--initial-branch=${defaultBranch}`, origin], { env: ENV });
  execFileSync('git', ['init', '--quiet', `--initial-branch=${defaultBranch}`, clone], { env: ENV });
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: clone, env: ENV, encoding: 'utf8' }).trim();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', origin);
  // `git clone` records the host's default branch on every version of git. A fetch does so only from 2.48 on, so record it
  // here and keep newer versions from doing it, or a test could pass on one git and fail on another.
  git('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${defaultBranch}`);
  git('config', 'remote.origin.followRemoteHEAD', 'never');
  return {
    origin,
    clone,
    git,
    commit(subject, files, body) {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(clone, path)), { recursive: true });
        writeFileSync(join(clone, path), text);
      }
      git('add', '--all');
      git('commit', '--quiet', '-m', subject, ...(body ? ['-m', body] : []));
      return git('rev-parse', 'HEAD');
    },
    push(...branches) {
      git('push', '--quiet', 'origin', ...branches.map((b) => `refs/heads/${b}:refs/heads/${b}`));
      git('fetch', '--quiet', 'origin');
      git('fetch', '--quiet', '--refmap=', 'origin', `+refs/heads/*:${remoteRef('*')}`);
    },
    pushTags(...tags) {
      git('push', '--quiet', 'origin', ...tags.map((t) => `refs/tags/${t}:refs/tags/${t}`));
      git('fetch', '--quiet', '--no-tags', '--refmap=', 'origin', `+refs/tags/*:${hostTagRef('*')}`);
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Reads and writes the project's version as the server does, in scratch copies beside the repository. */
export const versionsFor = (r: TestRepo): ProjectVersions => new ProjectVersions(scratchOf(r));
export const scratchOf = (r: TestRepo): string => join(r.clone, '..', 'scratch');

/** A `package.json`-like file's text with `version` at `field` (dotted), formatted as a person would keep it. */
export function versionFile(version: string, field = 'version'): string {
  const keys = field.split('.');
  const value = keys.reduceRight<unknown>((inner, key) => ({ [key]: inner }), version);
  return `${JSON.stringify({ name: 'shop', ...(value as object), private: true }, null, 2)}\n`;
}

/** Git in a checkout whose host does not answer a fetch, while every other command (a push too) still works: the
 * remote-tracking refs stay as the last fetch left them. */
export const fetchFails = (cwd: string): RepoGit => {
  const git = repoGit(cwd);
  return (args, opts) => (args[0] === 'fetch' ? Promise.reject(new Refused(`git fetch failed in ${cwd}: the host did not answer`)) : git(args, opts));
};
