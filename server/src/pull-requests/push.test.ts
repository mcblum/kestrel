// Pushing against real git, with a bare repository beside it as origin: what a hook's refusal, a host's refusal and
// somebody else's push look like is git's to say. Hooks are shell scripts, which git runs with its own shell on Windows.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { publishPR } from './create.ts';
import { PRWorkflow } from './workflow.ts';
import { execRunner, githubCommands } from './github.ts';
import { gitlabCommands } from './gitlab.ts';
import { NotAllowed, CheckRefused, failureOf } from './step-failure.ts';
import { branchHead, prePushHook, pushBranch, remoteHead } from './push.ts';
import type { CommandRunner, RepoCommand } from './types.ts';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'kestrel-push-'));
  const origin = join(root, 'origin.git');
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git('init', '-q', '-b', 'main');
  // The repository's own hooks, whatever the computer's configuration says.
  git('config', 'core.hooksPath', join(cwd, '.git', 'hooks'));
  git('remote', 'add', 'origin', origin);
  const commit = (name: string) => {
    writeFileSync(join(cwd, name), `${name}\n`);
    git('add', '.');
    git('commit', '-q', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const hook = (dir: string, name: string, script: string) => {
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    const path = join(dir, 'hooks', name);
    writeFileSync(path, `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o755);
  };
  const ran = join(root, 'ran');
  const command: RepoCommand = async (bin, args) => (await execRunner(bin, args, { cwd, timeoutMs: 20_000 })).stdout.trim();
  commit('base');
  git('push', '-q', 'origin', 'main');
  git('checkout', '-q', '-b', 'feat');
  return {
    cwd, git, commit, command, ran,
    prePush: (script: string) => hook(join(cwd, '.git'), 'pre-push', script),
    preReceive: (script: string) => hook(origin, 'pre-receive', script),
    timesRun: () => (existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n').length : 0),
  };
}
const refusal = (pushed: Promise<unknown>): Promise<CheckRefused> => pushed.then(() => { throw new Error('it was pushed'); }, (error: unknown) => error as CheckRefused);

describe('pushBranch', () => {
  it('pushes the branch though another one is checked out', async () => {
    const repo = repository();
    const head = repo.commit('one');
    repo.git('checkout', '-q', '-b', 'next', 'main');
    await pushBranch(repo.command, 'feat');
    expect(await remoteHead(repo.command, 'feat')).toBe(head);
    await expect(branchHead(repo.command, 'gone')).rejects.toThrow('no longer in this repository');
  });

  it('tells a hook’s refusal, whatever the hook prints, with the commit and the hook it is about', async () => {
    const repo = repository();
    const head = repo.commit('one');
    repo.prePush('echo " ! [rejected] x -> x (fetch first)" >&2; echo "fatal: connection reset" >&2; echo "diff is too large to scan" >&2; exit 3');
    const error = await refusal(pushBranch(repo.command, 'feat'));
    expect(error).toBeInstanceOf(CheckRefused);
    expect(error.check).toEqual({ by: 'hook', commit: head, hook: await prePushHook(repo.command) });
    expect(failureOf(error).kind).toBe('check');
    expect(error.output).toContain('too large to scan');
    expect(await remoteHead(repo.command, 'feat')).toBeNull();
  });

  it('tells the host’s refusal apart, which nobody can skip here', async () => {
    const repo = repository();
    repo.commit('one');
    repo.prePush('exit 0');
    repo.preReceive('echo "push declined: a secret was found" >&2; exit 1');
    const error = await refusal(pushBranch(repo.command, 'feat'));
    expect(error.check).toMatchObject({ by: 'host' });
    expect(error.check.hook).toBeUndefined();
  });

  it('never forces over somebody else’s commit, and says it is no check’s refusal', async () => {
    const repo = repository();
    repo.commit('one');
    repo.prePush('exit 0');
    await pushBranch(repo.command, 'feat');
    const theirs = repo.commit('theirs');
    repo.git('push', '-q', 'origin', 'feat');
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    repo.commit('mine');
    const error = await refusal(pushBranch(repo.command, 'feat', { again: true }));
    expect(error).not.toBeInstanceOf(CheckRefused);
    expect(failureOf(error).kind).toBe('other');
    expect(await remoteHead(repo.command, 'feat')).toBe(theirs);
  });

  it('skips the hook only for the commit and the hook the user was asked about', async () => {
    const repo = repository();
    const asked = repo.commit('one');
    repo.prePush(`echo x >> "${repo.ran.replaceAll('\\', '/')}"; exit 1`);
    const { check } = await refusal(pushBranch(repo.command, 'feat'));
    const skip = { commit: asked, hook: check.hook! };
    const later = repo.commit('two');
    expect(await refusal(pushBranch(repo.command, 'feat', { again: true, skip, guard: check.hook }))).toBeInstanceOf(CheckRefused);
    expect(repo.timesRun()).toBe(2);
    expect(await remoteHead(repo.command, 'feat')).toBeNull();
    await pushBranch(repo.command, 'feat', { again: true, skip: { ...skip, commit: later }, guard: check.hook });
    expect(repo.timesRun()).toBe(2);
    expect(await remoteHead(repo.command, 'feat')).toBe(later);
    // As after any other first push: a plain `git pull` or `git push` knows where to go.
    expect(repo.git('rev-parse', '--abbrev-ref', 'feat@{upstream}')).toBe('origin/feat');
  });

  it('takes no tag along past a skipped hook, though git is set to send tags with their commits', async () => {
    const repo = repository();
    const asked = repo.commit('one');
    repo.git('config', 'push.followTags', 'true');
    repo.git('tag', '-a', 'v1', '-m', 'v1');
    repo.prePush('exit 1');
    const { check } = await refusal(pushBranch(repo.command, 'feat'));
    await pushBranch(repo.command, 'feat', { skip: { commit: asked, hook: check.hook! }, guard: check.hook });
    expect(await remoteHead(repo.command, 'feat')).toBe(asked);
    expect(repo.git('ls-remote', '--tags', 'origin')).toBe('');
  });

  it('offers no skip when the hook changes while it refuses, and keeps the one that ran to compare with', async () => {
    const repo = repository();
    const head = repo.commit('one');
    repo.prePush('echo "# another" >> "$0"; exit 1');
    const before = await prePushHook(repo.command);
    const error = await refusal(pushBranch(repo.command, 'feat'));
    expect(error).toMatchObject({ changed: true, check: { by: 'hook', commit: head, hook: before } });
    expect(await prePushHook(repo.command)).not.toEqual(before);
  });

  it('pushes again, asking nobody, when the branch moved while the hook refused', async () => {
    const repo = repository();
    repo.commit('one');
    repo.prePush(`git ${ID.join(' ')} commit -q --allow-empty -m later; exit 1`);
    const error = await refusal(pushBranch(repo.command, 'feat'));
    expect(error).not.toBeInstanceOf(CheckRefused);
    expect(failureOf(error).kind).toBe('temporary');
  });

  it('pushes again when only the repository it fetches from has the commit', async () => {
    const repo = repository();
    const head = repo.commit('one');
    await pushBranch(repo.command, 'feat');
    const other = join(repo.cwd, '..', 'other.git');
    execFileSync('git', ['init', '-q', '--bare', other]);
    repo.git('remote', 'set-url', '--push', 'origin', other);
    await pushBranch(repo.command, 'feat', { again: true });
    expect(await remoteHead(repo.command, 'feat', other)).toBe(head);
    repo.prePush(`echo x >> "${repo.ran.replaceAll('\\', '/')}"`);
    await pushBranch(repo.command, 'feat', { again: true });
    expect(repo.timesRun()).toBe(0);
  });

  it('pushes nothing when it is taken back while a retry asks the host what it has', async () => {
    const repo = repository();
    const old = repo.commit('one');
    await pushBranch(repo.command, 'feat');
    repo.commit('two');
    let granted = true;
    const ran: string[] = [];
    const command: RepoCommand = async (bin, args) => {
      ran.push(args[0]!);
      const said = await repo.command(bin, args);
      if (args[0] === 'ls-remote') granted = false;
      return said;
    };
    await expect(pushBranch(command, 'feat', { again: true, allowed: async () => granted })).rejects.toBeInstanceOf(NotAllowed);
    expect(ran).toContain('ls-remote');
    expect(ran).not.toContain('push');
    expect(await remoteHead(repo.command, 'feat')).toBe(old);
  });

  it('lets git try when the host cannot be asked what it has', async () => {
    const repo = repository();
    const head = repo.commit('one');
    repo.git('config', 'remote.origin.uploadpack', 'false');
    await expect(remoteHead(repo.command, 'feat')).rejects.toThrow();
    await pushBranch(repo.command, 'feat', { again: true });
    repo.git('config', '--unset', 'remote.origin.uploadpack');
    expect(await remoteHead(repo.command, 'feat')).toBe(head);
  });

  it('does not push again what the host has already, though the answer was lost', async () => {
    const repo = repository();
    repo.commit('one');
    repo.prePush(`echo x >> "${repo.ran.replaceAll('\\', '/')}"`);
    await pushBranch(repo.command, 'feat');
    await pushBranch(repo.command, 'feat', { again: true });
    expect(repo.timesRun()).toBe(1);
  });

  it('pushes nothing once the hook that refused was changed, removed or turned off', async () => {
    const repo = repository();
    const head = repo.commit('one');
    repo.prePush('exit 1');
    const { check } = await refusal(pushBranch(repo.command, 'feat'));
    const options = { again: true, guard: check.hook!, skip: { commit: head, hook: check.hook! } };
    repo.prePush('exit 0');
    expect(await refusal(pushBranch(repo.command, 'feat', options))).toMatchObject({ changed: true });
    repo.git('config', 'core.hooksPath', '/dev/null');
    expect(await refusal(pushBranch(repo.command, 'feat', options))).toMatchObject({ changed: true });
    expect(await remoteHead(repo.command, 'feat')).toBeNull();
  });
});

describe('publishPR, tried again', () => {
  const form = { title: 'T', body: 'B', base: 'main', draft: false };
  /** Real git, with the host's own command answered from `requests`. */
  const host = (repo: ReturnType<typeof repository>, bin: 'gh' | 'glab', requests: () => object[]) => {
    const created: string[] = [];
    const run: CommandRunner = async (command, args, options) => {
      if (command === 'git') return execRunner(command, args, options);
      expect(command).toBe(bin);
      if (args[1] === 'list') return { stdout: JSON.stringify(requests()) };
      created.push(args.join(' '));
      return { stdout: bin === 'gh' ? 'https://github.com/o/r/pull/9' : 'https://h/o/r/-/merge_requests/9' };
    };
    return { run, created };
  };

  it.each([['gh', githubCommands], ['glab', gitlabCommands]] as const)('takes a request opened and merged meanwhile as the answer, never opening a second (%s)', async (bin, commands) => {
    const repo = repository();
    const head = repo.commit('one');
    const at = (ms: number) => new Date(ms).toISOString();
    const request = (created: number) => ({ iid: 7, state: 'merged', url: 'https://h/7', web_url: 'https://h/7', headRefOid: head, sha: head, createdAt: at(created), created_at: at(created) });
    let requests: object[] = [];
    let lists = 0;
    // The first list asks for open requests only, and the merged one is not among them.
    const { run, created } = host(repo, bin, () => (lists++ % 2 === 0 ? [] : requests));
    const now = Date.now();
    requests = [request(now)];
    expect(await publishPR(repo.cwd, 'feat', form, { run, commands, again: { since: now } })).toEqual({ url: 'https://h/7' });
    expect(created).toEqual([]);
    // One from before this workflow is not its request.
    requests = [request(now - 3_600_000)];
    await publishPR(repo.cwd, 'feat', form, { run, commands, again: { since: now } });
    expect(created).toHaveLength(1);
  });

  it('sends what was fixed since to a request found open', async () => {
    const repo = repository();
    repo.commit('one');
    const { run, created } = host(repo, 'gh', () => [{ url: 'https://github.com/o/r/pull/7' }]);
    await pushBranch(repo.command, 'feat');
    const fixed = repo.commit('fix');
    expect(await publishPR(repo.cwd, 'feat', form, { run, again: {} })).toEqual({ url: 'https://github.com/o/r/pull/7' });
    expect(created).toEqual([]);
    expect(await remoteHead(repo.command, 'feat')).toBe(fixed);
  });
});

describe('a workflow whose push the hook refuses, on real git', () => {
  it('gives it to the agent, asks the user once, and skips the hook only on their word', async () => {
    const repo = repository();
    const head = repo.commit('one');
    repo.prePush(`echo x >> "${repo.ran.replaceAll('\\', '/')}"; echo "the diff is too large to scan (68 MB)" >&2; exit 1`);
    const workspace = new Workspace(memoryPersistence());
    await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', branch: 'feat', startedIn: null, landedIn: null, groupId: null });
    const pushes: string[][] = [];
    const run: CommandRunner = async (command, args, options) => {
      if (command !== 'git') return { stdout: args[1] === 'list' ? '[]' : 'https://github.com/o/r/pull/9' };
      if (args.includes('push')) pushes.push([...args]);
      return execRunner(command, args, options);
    };
    const asked: string[] = [];
    const workflow = new PRWorkflow({
      workspace, ready: async () => undefined, review: async () => { throw new Error('no review here'); }, reviewState: async () => ({ review: null, held: false }),
      pullRequest: () => undefined, autopilot: async () => undefined, complete: async () => ({ changed: [], unpinned: [], askFollowup: false }),
      publish: async (_session, form, branch, how) => { await publishPR(repo.cwd, branch!, form, { run, ...how }); return { number: 9, host: 'github' }; },
      repair: { send: async (_session, text) => { asked.push(text); await workspace.setState('author', 'running', ''); }, busy: () => false, minutes: async () => 60 },
    });
    const record = async () => (await workspace.prWorkflowRecords()).author!;
    try {
      await workspace.setPRWorkflow('author', { choices: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, index: 0, status: 'working', line: '', branch: 'feat', form: { title: 'T', body: 'B', base: 'main', draft: false } });
      await workspace.background.quiesce();
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('> the diff is too large to scan (68 MB)');
      // The session has moved on to another branch, with a file it has not committed: neither is touched.
      repo.git('checkout', '-q', '-b', 'next', 'main');
      writeFileSync(join(repo.cwd, 'unfinished'), 'x');
      await workspace.setState('author', 'done', '');
      workflow.nudge();
      await workspace.background.quiesce();
      const { id, repair, line, status } = await record();
      expect(status).toBe('needs your input');
      expect(line).toContain(`Skip every check of this hook once for commit ${head.slice(0, 7)}`);
      expect(pushes.flat()).not.toContain('--no-verify');
      expect(await remoteHead(repo.command, 'feat')).toBeNull();
      await workflow.skipCheck('author', id, repair!.question!.check!.id, head);
      await workspace.background.quiesce();
      expect(await remoteHead(repo.command, 'feat')).toBe(head);
      expect(repo.timesRun()).toBe(2);
      expect(pushes.filter((args) => args.includes('--no-verify'))).toHaveLength(1);
      expect(await record()).toMatchObject({ number: 9, index: 1 });
      expect(repo.git('status', '--porcelain')).toBe('?? unfinished');
    } finally {
      await workflow.stop();
    }
  });
});
