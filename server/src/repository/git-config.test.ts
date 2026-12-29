// A repository's config is locked by whoever writes it (`.git/config.lock`), and git never waits for it. Real git in
// temporary repositories, with the lock held by a file of the test's own (empty and read-only, as an agent's command
// sandbox leaves it there for as long as its command runs) or by another process writing all the time.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renameBranch } from '../branch-rename.ts';
import { cutFrom, recordBase, recordedBase, recordedBases } from './branch-bases.ts';
import { addNewBranchWorktree, addWorktreeOn, deleteBranch } from './git-branches.ts';
import { configLockSaid, ConfigLocked, writeConfig } from './git-config.ts';
import { git } from './git-run.ts';
import { baseOf, changedFiles, createWorktree, removeWorktree, worktreeStart } from '../git.ts';
import { preparePR } from '../pull-requests/create.ts';
import { execRunner } from '../pull-requests/github.ts';
import { pushBranch } from '../pull-requests/push.ts';
import type { RepoCommand } from '../pull-requests/types.ts';
import { makeRepo } from '../test-repo.ts';
import { testTempDir } from '../test-temp.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { deleteBranchIfMerged } from '../worktree-landing.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const timers: NodeJS.Timeout[] = [];
afterEach(() => {
  timers.splice(0).forEach(clearTimeout);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const out = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const config = (cwd: string, key: string): string => { try { return out(cwd, 'config', '--get', key); } catch { return ''; } };
const branches = (cwd: string): string[] => out(cwd, 'branch', '--format=%(refname:short)').split('\n').sort();
const worktrees = (cwd: string): number => out(cwd, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
const SHORT = { waitMs: 150 };
const until = (is: () => boolean) => vi.waitFor(() => expect(is()).toBe(true), { timeout: 15_000, interval: 50 });
function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`);
  out(cwd, 'add', '.');
  out(cwd, 'commit', '-q', '-m', file);
  return out(cwd, 'rev-parse', 'HEAD');
}

/** Takes the repository's config lock, as another git would; `forMs`: lets go of it after that long. */
function hold(repo: string, forMs?: number): string {
  const lock = join(repo, '.git', 'config.lock');
  writeFileSync(lock, '', { flag: 'wx', mode: 0o444 });
  if (forMs !== undefined) timers.push(setTimeout(() => rmSync(lock, { force: true }), forMs));
  return lock;
}

function place() {
  const repo = realpathSync(makeRepo());
  return { repo, dir: join(realpathSync(testTempDir('kestrel-data-')), 'worktrees') };
}

/** `place` with a bare repository beside it as origin, `main` pushed there. */
function withOrigin() {
  const at = place();
  const origin = testTempDir('kestrel-origin-');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  out(at.repo, 'remote', 'add', 'origin', origin);
  out(at.repo, 'push', '-q', 'origin', 'main');
  return { ...at, origin };
}

describe('starting a worktree while the config is locked', () => {
  it('starts at once with its base though the lock stays, and leaves the lock', async () => {
    const { repo, dir } = place();
    const lock = hold(repo);
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    expect(await recordedBase(wt.path, wt.branch)).toMatchObject({ branch: wt.branch, base: wt.base, baseRef: 'main' });
    commit(wt.path, 'mine.txt');
    expect(await baseOf(wt.path, wt.branch)).toBe(wt.base);
    // Its base lies on main: it moves along when the branch is rebased onto newer work there.
    const landed = commit(repo, 'landed.txt');
    out(wt.path, 'rebase', '-q', 'main');
    expect(await baseOf(wt.path, wt.branch)).toBe(landed);
    expect((await changedFiles(wt.path, landed)).map((f) => f.path)).toEqual(['mine.txt']);
    // A fork starts from there, still under the lock.
    const fork = await createWorktree(repo, dir, '5678abcd-0', 'Fork', 'kestrel', await worktreeStart(wt.path, wt.branch));
    expect(await recordedBase(repo, fork.branch)).toMatchObject({ base: landed, baseRef: 'main' });
    expect(existsSync(lock)).toBe(true);
    expect(config(repo, `branch.${wt.branch}.kestrelbase`)).toBe('');
  });

  it('copies the base to the config when that is free, for an older Kestrel', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    expect([config(repo, `branch.${wt.branch}.kestrelbase`), config(repo, `branch.${wt.branch}.kestrelbaseref`)]).toEqual([wt.base, 'main']);
  });

  it('starts several at once while another process keeps writing the config', async () => {
    const { repo, dir } = place();
    // Another program: takes the lock, writes, lets go, over and over, as no queue of Kestrel's can prevent.
    const program = `const fs=require('fs'),c=process.argv[1],l=c+'.lock';const wait=(ms)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
      console.log('on');for(let i=0;;i++){try{fs.writeFileSync(l,'',{flag:'wx'});}catch{wait(3);continue}
      fs.writeFileSync(l,fs.readFileSync(c,'utf8').replace(/\\n*\\[other\\][^[]*/,'\\n')+'[other]\\n\\tn = '+i+'\\n');wait(12);fs.renameSync(l,c);wait(12)}`;
    const other = spawn(process.execPath, ['-e', program, join(repo, '.git', 'config')], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise((resolve) => other.stdout.once('data', resolve));
      const made = await Promise.all(['a', 'b', 'c', 'd'].map((c) => createWorktree(repo, dir, `${c.repeat(8)}-0`, 'Part', 'kestrel')));
      for (const wt of made) {
        expect(await recordedBase(repo, wt.branch)).toMatchObject({ base: wt.base, baseRef: 'main' });
      }
      expect(Number(config(repo, 'other.n'))).toBeGreaterThan(0);
    } finally {
      const ended = new Promise((resolve) => other.once('exit', resolve));
      other.kill();
      await ended;
    }
  });
});

describe('a worktree that could not be added', () => {
  it('takes away what a failing checkout hook left, so starting again works', async () => {
    const { repo, dir } = place();
    const hook = join(repo, '.git', 'hooks', 'post-checkout');
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);
    await expect(createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel')).rejects.toThrow(/worktree/);
    expect([branches(repo), worktrees(repo)]).toEqual([['main'], 1]);
    rmSync(hook);
    await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
  });

  it('leaves the worktree another process has there, on the same branch, with what is in it', async () => {
    const { repo, dir } = place();
    out(repo, 'branch', 'feat');
    const path = join(dir, 'x');
    out(repo, 'worktree', 'add', '-q', path, 'feat');
    writeFileSync(join(path, 'dirty.txt'), 'theirs\n');
    await expect(addWorktreeOn(repo, path, 'feat')).rejects.toThrow(/git worktree failed/);
    expect(readFileSync(join(path, 'dirty.txt'), 'utf8')).toBe('theirs\n');
    expect(worktrees(repo)).toBe(2);
  });

  it.skipIf(process.platform === 'win32')('leaves the worktree and the branch another process took as soon as the branch was made', async () => {
    const { repo, dir } = place();
    const path = join(dir, 'x');
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(repo, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh\n[ "$1" = committed ] || exit 0\ngrep -q refs/heads/feat || exit 0\n[ -e '${path}' ] || { git worktree add -q '${path}' feat && echo theirs > '${path}/dirty.txt'; }\n`, { mode: 0o755 });
    await expect(addNewBranchWorktree(repo, { path, branch: 'feat', start: 'main' })).rejects.toThrow(/git worktree failed/);
    expect(readFileSync(join(path, 'dirty.txt'), 'utf8')).toBe('theirs\n');
    expect(out(path, 'rev-parse', 'HEAD')).toBe(out(repo, 'rev-parse', 'feat'));
  });

  it.skipIf(process.platform === 'win32')('runs the checkout hook as git does for a new worktree: in it, with its files there', async () => {
    const { repo, dir } = place();
    const said = join(testTempDir('kestrel-said-'), 'said');
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\necho "$* $(pwd) $(git status --porcelain | wc -l | tr -d ' ')" >> '${said}'\n`, { mode: 0o755 });
    out(repo, 'worktree', 'add', '-q', '-b', 'plain', join(dir, 'plain'));
    await addNewBranchWorktree(repo, { path: join(dir, 'ours'), branch: 'ours', start: 'main' });
    const [plain, ours] = readFileSync(said, 'utf8').trim().split('\n');
    expect(ours).toBe(plain!.replace(/plain/, 'ours'));
    expect(ours).toMatch(/^0+ [0-9a-f]+ 1 .* 0$/);
  });

  it.skipIf(process.platform === 'win32')('runs the checkout hook with a git from before `git hook`, and counts its failure', async () => {
    const { repo, dir } = place();
    const bin = testTempDir('kestrel-bin-');
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$1" in hook) echo "git: 'hook' is not a git command." >&2; exit 1;; --version) echo 'git version 2.34.1'; exit;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const hook = join(repo, '.git', 'hooks', 'post-checkout');
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\necho ran > "$(git rev-parse --show-toplevel)/../ran"\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    expect(existsSync(join(dir, 'ran'))).toBe(true);
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    await expect(createWorktree(repo, dir, '5678abcd-0', 'Next', 'kestrel')).rejects.toThrow(/git checkout failed/);
    expect(worktrees(repo)).toBe(2);
  });

  it('leaves a branch of that name it did not make', async () => {
    const { repo, dir } = place();
    out(repo, 'branch', 'kestrel/fix-it-1234abcd');
    await expect(createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel')).rejects.toThrow(/already exists/);
    expect(branches(repo)).toEqual(['kestrel/fix-it-1234abcd', 'main']);
  });

  it('keeps a recorded base it did not write: other branches are measured against it', async () => {
    const { repo, dir } = place();
    out(repo, 'config', 'branch.old.kestrelbase', out(repo, 'rev-parse', 'HEAD'));
    await expect(addNewBranchWorktree(repo, { path: join(dir, 'x'), branch: 'old', start: 'HEAD' }, async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect(branches(repo)).toEqual(['main']);
    expect(config(repo, 'branch.old.kestrelbase')).not.toBe('');
  });

  it('tracks origin\'s branch as git would, once the lock is let go', async () => {
    const { repo, dir } = withOrigin();
    out(repo, 'push', '-q', 'origin', 'main:feat');
    hold(repo, 150);
    await addNewBranchWorktree(repo, { path: join(dir, 'x'), branch: 'feat', start: 'origin/feat', track: true });
    expect([config(repo, 'branch.feat.remote'), config(repo, 'branch.feat.merge')]).toEqual(['origin', 'refs/heads/feat']);
    out(repo, 'config', 'branch.autoSetupMerge', 'false');
    out(repo, 'push', '-q', 'origin', 'main:plain');
    await addNewBranchWorktree(repo, { path: join(dir, 'y'), branch: 'plain', start: 'origin/plain', track: true });
    expect(config(repo, 'branch.plain.remote')).toBe('');
  });
});

describe('writing the config', () => {
  it('reports any other failure at once, in git\'s words', async () => {
    const { repo } = place();
    const began = performance.now();
    await expect(writeConfig(repo, 'nosection', 'x', { waitMs: 20_000 })).rejects.toThrow(/git config failed in .*section/);
    writeFileSync(join(repo, '.git', 'config'), '[broken\n');
    await expect(writeConfig(repo, 'a.b', 'x', { waitMs: 20_000 })).rejects.toThrow(/git config failed in .*bad config/);
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it.skipIf(process.platform === 'win32')('knows the lock whatever language git speaks', async () => {
    const { repo } = place();
    const bin = testTempDir('kestrel-bin-');
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    // A git with a translation installed, which the C locale turns off.
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$LC_ALL" != C ] && [ "$1" = config ]; then echo 'Fehler: Konnte Konfigurationsdatei nicht sperren' >&2; exit 255; fi\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8');
    hold(repo, 150);
    await writeConfig(repo, 'a.b', 'x');
    vi.unstubAllEnvs();
    expect(config(repo, 'a.b')).toBe('x');
  });

  it('tells a held lock from a folder that cannot be written, on each system', () => {
    const said = (why: string) => `error: could not lock config file C:/a: b/.git/config${why}\r\n`;
    expect(configLockSaid(said(': File exists'), 'linux')).toBe('held');
    expect(configLockSaid(said(': File exists'), 'windows')).toBe('held');
    // Windows says this of a lock file that is just being deleted.
    expect(configLockSaid(said(': Permission denied'), 'windows')).toBe('held');
    expect(configLockSaid(said(': Permission denied'), 'mac')).toBeNull();
    // Renaming or removing a section gives no reason.
    expect(configLockSaid(said(''), 'mac')).toBe('unsaid');
    expect(configLockSaid('error: Unable to create \'/r/.git/index.lock\': File exists.', 'linux')).toBeNull();
  });

  it('says who can hold a lasting lock before it speaks of removing it, and never removes it', async () => {
    const { repo } = place();
    const lock = hold(repo);
    const refused = await writeConfig(repo, 'a.b', 'x', SHORT).catch((e: unknown) => e as Error) as Error;
    expect(refused).toBeInstanceOf(ConfigLocked);
    expect(refused.message).toContain(lock);
    expect(refused.message).toMatch(/running in another session.*you can remove it/);
    expect(existsSync(lock)).toBe(true);
  });
});

describe('a recorded base', () => {
  it('is read from the config where an older Kestrel put it, for its own branch and to recover another\'s', async () => {
    const { repo } = place();
    const base = out(repo, 'rev-parse', 'HEAD');
    out(repo, 'config', 'branch.old.x.kestrelbase', base);
    out(repo, 'config', 'branch.old.x.kestrelbaseref', 'main');
    expect(await recordedBase(repo, 'old.x')).toEqual({ base, baseRef: 'main' });
    out(repo, 'checkout', '-q', '-b', 'mine');
    commit(repo, 'mine.txt');
    hold(repo);
    expect(await baseOf(repo, 'mine')).toBe(base);
    expect(await recordedBase(repo, 'mine')).toMatchObject({ base, baseRef: 'main' });
  });

  it('is found again after an agent renamed the branch under the lock', async () => {
    const { repo, dir } = place();
    hold(repo);
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    // Git renames it and then fails.
    expect(() => out(wt.path, 'branch', '-m', 'theirs')).toThrow();
    expect(await baseOf(wt.path, 'theirs')).toBe(wt.base);
    expect(await recordedBase(wt.path, 'theirs')).toMatchObject({ base: wt.base, baseRef: 'main' });
  });

  it('stays the session\'s own after renames, though another worktree started from its latest commit', async () => {
    const { repo, dir } = withOrigin();
    const lock = hold(repo);
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    rmSync(lock, { force: true });
    const mine = commit(wt.path, 'mine.txt');
    await createWorktree(repo, dir, '5678abcd-0', 'Part', 'kestrel', { head: mine, base: mine, baseRef: wt.branch });
    for (const name of ['theirs', 'theirs-2']) {
      out(wt.path, 'branch', '-m', name);
      // The request's form, asked before anything read the base under the new name.
      expect((await preparePR(wt.path, name, false, { base: 'main' })).inherited).toBe(0);
      expect(await baseOf(wt.path, name)).toBe(wt.base);
      expect(await recordedBase(wt.path, name)).toMatchObject({ base: wt.base, baseRef: 'main' });
      expect((await changedFiles(wt.path, wt.base)).map((f) => f.path)).toEqual(['mine.txt']);
    }
    // A branch cut from it is this session's work too.
    out(wt.path, 'checkout', '-q', '-b', 'more');
    expect(await baseOf(wt.path, 'more')).toBe(wt.base);
  });

  it.each([
    ['renamed by git', false, true],
    ['renamed while the config is locked', true, true],
    ['renamed where git keeps no logs', false, false],
    ['renamed where git keeps no logs, while the config is locked', true, false],
  ])('is not that of a branch that had the name before: both %s', async (_name, locked, logs) => {
    const { repo, dir } = withOrigin();
    out(repo, 'config', 'core.logAllRefUpdates', String(logs));
    const parent = await createWorktree(repo, dir, '1234abcd-0', 'Parent', 'kestrel');
    const tip = commit(parent.path, 'parent.txt');
    const child = await createWorktree(repo, dir, '5678abcd-0', 'Child', 'kestrel', { head: tip, base: tip, baseRef: parent.branch });
    commit(child.path, 'child.txt');
    if (locked) hold(repo);
    const rename = (cwd: string, to: string) => { try { out(cwd, 'branch', '-m', to); } catch (error) { if (!locked) throw error; } };
    rename(child.path, 'moved');
    rename(parent.path, child.branch);
    rename(child.path, parent.branch);
    // Both names now belong to the other. The form, the diff and the record agree, whichever is asked first.
    expect((await preparePR(child.path, parent.branch, false, { base: 'main' })).inherited).toBe(1);
    expect((await preparePR(parent.path, child.branch, false, { base: 'main' })).inherited).toBe(0);
    expect([await baseOf(parent.path, child.branch), await baseOf(child.path, parent.branch)]).toEqual([parent.base, tip]);
    expect((await changedFiles(parent.path, parent.base)).map((f) => f.path)).toEqual(['parent.txt']);
    expect(await recordedBase(repo, child.branch)).toMatchObject({ base: parent.base, baseRef: 'main' });
    expect(await recordedBase(repo, parent.branch)).toMatchObject({ base: tip });
  });

  it.each([['was read before', true], ['was never read', false]])('is taken from the earlier start where git\'s logs are gone, and still is in a worktree made again (it %s)', async (_name, seen) => {
    const { repo, dir } = withOrigin();
    const parent = await createWorktree(repo, dir, '1234abcd-0', 'Parent', 'kestrel');
    const tip = commit(parent.path, 'parent.txt');
    const child = await createWorktree(repo, dir, '5678abcd-0', 'Child', 'kestrel', { head: tip, base: tip, baseRef: parent.branch });
    out(child.path, 'branch', '-m', 'moved');
    out(parent.path, 'branch', '-m', child.branch);
    out(repo, 'reflog', 'expire', '--expire=now', '--all');
    const whole = async () => {
      expect((await preparePR(parent.path, child.branch, false, { base: 'main' })).inherited).toBe(0);
      const base = await baseOf(parent.path, child.branch);
      expect(base).toBe(parent.base);
      expect((await changedFiles(parent.path, base!)).map((f) => f.path)).toEqual(['parent.txt']);
    };
    if (seen) await whole();
    // Twice: what the second is made from is what the first left.
    for (let i = 0; i < 2; i++) {
      await removeWorktree(repo, parent.path);
      expect(await recordedBase(repo, child.branch)).toMatchObject({ base: parent.base, baseRef: 'main' });
      await addWorktreeOn(repo, parent.path, child.branch);
      await whole();
    }
    expect(await baseOf(child.path, 'moved')).toBe(tip);
  });

  it('is not written into another checkout that took the place of the worktree, which is not removed either', async () => {
    const [{ repo, dir }, own, other] = [place(), withOrigin(), withOrigin()];
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    // Each has no recorded base yet, so one would be recovered from origin's main.
    const linked = join(own.dir, 'linked');
    out(other.repo, 'worktree', 'add', '-q', '-b', 'linked', linked);
    // A copy of a worktree's folder names a worktree that is registered somewhere else.
    const copy = join(dir, 'copy');
    mkdirSync(copy);
    writeFileSync(join(copy, '.git'), readFileSync(join(wt.path, '.git')));
    const state = (at: string) => [readFileSync(join(at, '.git', 'config'), 'utf8'), existsSync(join(at, '.git', 'kestrel')) ? readdirSync(join(at, '.git', 'kestrel', 'bases')) : null];
    out(wt.path, 'checkout', '-q', '-b', 'unread');
    const before = [repo, own.repo, other.repo].map(state);
    for (const path of [own.repo, linked, copy]) for (const force of [false, true]) await expect(removeWorktree(repo, path, force)).rejects.toThrow(/git worktree failed/);
    expect([repo, own.repo, other.repo].map(state)).toEqual(before);
    expect([own.repo, linked, copy].every((path) => existsSync(join(path, '.git')))).toBe(true);
    expect(existsSync(join(out(linked, 'rev-parse', '--absolute-git-dir'), 'kestrel-base.json'))).toBe(false);
    // Its own is settled as before.
    await removeWorktree(repo, wt.path);
    expect(await recordedBase(repo, 'unread')).toMatchObject({ base: wt.base });
  });

  it('is the worktree\'s own where the name was a branch\'s from elsewhere and git\'s logs are gone', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    commit(wt.path, 'mine.txt');
    await recordBase(repo, 'elsewhere', { base: commit(repo, 'landed.txt'), baseRef: null });
    out(wt.path, 'branch', '-m', 'elsewhere');
    out(repo, 'reflog', 'expire', '--expire=now', '--all');
    expect(await recordedBase(wt.path, 'elsewhere')).toMatchObject({ base: wt.base, baseRef: 'main' });
  });

  it.each([['Kestrel made', true], ['git made', false]])('is each branch\'s own when both were made at one commit in one second, and one worktree switches between them (branches %s)', async (_name, ours) => {
    const { repo, dir } = place();
    vi.stubEnv('GIT_COMMITTER_DATE', '2026-01-02T03:04:05Z');
    const old = out(repo, 'rev-parse', 'HEAD');
    const tip = commit(repo, 'landed.txt');
    const [a, b] = [{ head: tip, base: old, baseRef: 'main' }, { head: tip, base: tip, baseRef: 'main' }];
    const made = async (id: string, name: string, start: typeof a) => {
      if (ours) return createWorktree(repo, dir, id, name, 'kestrel', start);
      const path = join(dir, name);
      out(repo, 'worktree', 'add', '-q', '-b', name, path, start.head);
      await recordBase(path, name, start);
      await baseOf(path, name);
      return { path, branch: name, base: start.base };
    };
    const first = await made('1234abcd-0', 'first', a);
    const second = await made('5678abcd-0', 'second', b);
    await removeWorktree(repo, second.path);
    out(first.path, 'checkout', '-q', second.branch);
    expect(await recordedBase(first.path, second.branch)).toMatchObject({ base: tip });
    expect(await recordedBase(first.path, first.branch)).toMatchObject({ base: old });
    // Gone, its name no longer tells the two apart where git made them.
    out(repo, 'branch', '-D', first.branch);
    expect(await recordedBase(first.path, second.branch)).toMatchObject({ base: ours ? tip : old });
  });

  it('is not that of a deleted branch whose name a new one took', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    const tip = commit(wt.path, 'mine.txt');
    out(repo, 'branch', 'gone', tip);
    await recordBase(repo, 'gone', { base: tip, baseRef: null });
    out(repo, 'branch', '-D', 'gone');
    out(wt.path, 'checkout', '-q', '-b', 'gone');
    expect(await baseOf(wt.path, 'gone')).toBe(wt.base);
  });

  it('is kept in a worktree an older Kestrel made, once it was read there, and goes with the worktree', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    const file = join(out(wt.path, 'rev-parse', '--absolute-git-dir'), 'kestrel-base.json');
    rmSync(file);
    await baseOf(wt.path, wt.branch);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ branch: wt.branch, base: wt.base, baseRef: 'main', born: expect.stringMatching(/^[0-9a-f]{40}$/) });
    await removeWorktree(repo, wt.path);
    expect(existsSync(file)).toBe(false);
  });

  it('of the worktree is not given to a branch from elsewhere', async () => {
    const { repo, dir } = place();
    const old = out(repo, 'rev-parse', 'HEAD');
    out(repo, 'branch', 'elsewhere');
    commit(repo, 'landed.txt');
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    commit(wt.path, 'mine.txt');
    await recordBase(repo, 'elsewhere-start', { base: old, baseRef: null });
    out(wt.path, 'checkout', '-q', '-b', 'other', 'elsewhere');
    commit(wt.path, 'other.txt');
    expect(await baseOf(wt.path, 'other')).toBe(old);
  });

  it.skipIf(process.platform === 'win32')('is read past pipes, links, oversized and wrongly named files, which are never waited for', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    const base = wt.base;
    const folder = join(repo, '.git', 'kestrel', 'bases');
    const nameOf = async (branch: string) => {
      const before = new Set(readdirSync(folder));
      await recordBase(repo, branch, { base, baseRef: 'main' });
      return join(folder, readdirSync(folder).find((name) => !before.has(name))!);
    };
    const bad = [];
    for (const branch of ['pipe', 'endless', 'link', 'large', 'broken', 'folder']) bad.push(await nameOf(branch));
    const [pipe, endless, link, large, broken, inside] = bad as [string, string, string, string, string, string];
    // Good in themselves: only how they are there is wrong.
    renameSync(link, join(folder, 'elsewhere'));
    symlinkSync(join(folder, 'elsewhere'), link);
    const text = readFileSync(large, 'utf8');
    writeFileSync(large, text + ' '.repeat(100_000));
    writeFileSync(broken, '{"branch":');
    for (const file of [pipe, endless, inside]) rmSync(file);
    execFileSync('mkfifo', [pipe]);
    symlinkSync('/dev/zero', endless);
    mkdirSync(inside);
    // A record under another's name, and a pipe under a name no record has.
    writeFileSync(join(folder, `${'0'.repeat(40)}.json`), JSON.stringify({ branch: 'misplaced', base, baseRef: 'trap' }));
    execFileSync('mkfifo', [join(folder, 'x.json')]);
    // The config's copies would answer in their place.
    for (const branch of ['pipe', 'endless', 'link', 'large', 'broken', 'folder']) out(repo, 'config', '--remove-section', `branch.${branch}`);
    expect((await recordedBases(repo)).map((r) => r.branch)).toEqual([wt.branch]);
    for (const branch of ['pipe', 'endless', 'link', 'large', 'broken', 'folder']) expect(await recordedBase(repo, branch)).toBeNull();
    expect([await cutFrom(wt.path, 'trap'), await cutFrom(wt.path, 'main')]).toEqual([false, true]);
    // The worktree's own record likewise.
    const own = join(out(wt.path, 'rev-parse', '--absolute-git-dir'), 'kestrel-base.json');
    rmSync(own);
    execFileSync('mkfifo', [own]);
    expect(await baseOf(wt.path, wt.branch)).toBe(base);
    out(wt.path, 'branch', '-m', 'theirs');
    expect(await baseOf(wt.path, 'theirs')).toBe(base);
  });

  it('of another repository is not removed through a link when a branch is deleted', async () => {
    const [{ repo }, { repo: other }] = [place(), place()];
    for (const at of [repo, other]) { out(at, 'branch', 'a'); await recordBase(at, 'a', { base: out(at, 'rev-parse', 'HEAD'), baseRef: null }); }
    const theirs = join(other, '.git', 'kestrel', 'bases');
    rmSync(join(repo, '.git', 'kestrel', 'bases'), { recursive: true });
    symlinkSync(theirs, join(repo, '.git', 'kestrel', 'bases'), 'junction');
    await deleteBranch(repo, 'a');
    expect(branches(repo)).toEqual(['main']);
    expect(readdirSync(theirs)).toHaveLength(1);
    expect(await recordedBase(other, 'a')).not.toBeNull();
  });

  it('is not read through a link in the folder\'s place', async () => {
    const { repo } = place();
    await recordBase(repo, 'a', { base: out(repo, 'rev-parse', 'HEAD'), baseRef: null });
    out(repo, 'config', '--remove-section', 'branch.a');
    const elsewhere = join(testTempDir('kestrel-elsewhere-'), 'kestrel');
    renameSync(join(repo, '.git', 'kestrel'), elsewhere);
    symlinkSync(elsewhere, join(repo, '.git', 'kestrel'), 'junction');
    expect([await recordedBase(repo, 'a'), await recordedBases(repo)]).toEqual([null, []]);
  });

  it('tells branches apart that differ in case, and takes one of any length', async () => {
    const { repo } = place();
    const base = out(repo, 'rev-parse', 'HEAD');
    const long = `${'é'.repeat(100)}/x`;
    for (const [branch, baseRef] of [['A', 'one'], ['a', 'two'], [long, null]] as const) await recordBase(repo, branch, { base, baseRef });
    expect([(await recordedBase(repo, 'A'))?.baseRef, (await recordedBase(repo, 'a'))?.baseRef, (await recordedBase(repo, long))?.base]).toEqual(['one', 'two', base]);
  });

  it('is never given to git as an option, nor written through a link', async () => {
    const { repo } = place();
    const base = out(repo, 'rev-parse', 'HEAD');
    await recordBase(repo, 'a', { base, baseRef: '--output=x' });
    expect(await recordedBase(repo, 'a')).toEqual({ branch: 'a', base, baseRef: null });
    const folder = join(repo, '.git', 'kestrel');
    rmSync(folder, { recursive: true });
    const elsewhere = testTempDir('kestrel-elsewhere-');
    symlinkSync(elsewhere, folder, 'junction');
    await expect(recordBase(repo, 'a', { base, baseRef: null })).rejects.toThrow(/is not a folder/);
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

describe('branches while the config is locked', () => {
  it('renames one with its config once the lock is let go', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    hold(repo, 200);
    await renameBranch(repo, wt.branch, 'kestrel/better.name-1234abcd');
    expect(out(wt.path, 'branch', '--show-current')).toBe('kestrel/better.name-1234abcd');
    expect(config(repo, 'branch.kestrel/better.name-1234abcd.kestrelbase')).toBe(wt.base);
    expect(config(repo, `branch.${wt.branch}.kestrelbase`)).toBe('');
  });

  it('renames one with its base though the lock stays, and moves its settings when it is gone', async () => {
    const { repo, dir } = place();
    const wt = await createWorktree(repo, dir, '1234abcd-0', 'Fix it', 'kestrel');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const lock = hold(repo);
    await renameBranch(repo, wt.branch, 'other', SHORT);
    expect(out(wt.path, 'branch', '--show-current')).toBe('other');
    expect(await baseOf(wt.path, 'other')).toBe(wt.base);
    expect(await recordedBase(repo, 'other')).toMatchObject({ baseRef: 'main' });
    // Still there when what was put off is first tried again.
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(config(repo, `branch.${wt.branch}.kestrelbase`)).toBe(wt.base);
    rmSync(lock, { force: true });
    await until(() => config(repo, 'branch.other.kestrelbase') === wt.base);
    expect(config(repo, `branch.${wt.branch}.kestrelbase`)).toBe('');
  });

  it('deletes one with its config, and only its own', async () => {
    const { repo } = place();
    for (const name of ['a', 'a.b', 'c']) { out(repo, 'branch', name); out(repo, 'config', `branch.${name}.kestrelbase`, 'abc1234'); }
    hold(repo, 200);
    await deleteBranch(repo, 'a');
    expect(branches(repo)).toEqual(['a.b', 'c', 'main']);
    expect([config(repo, 'branch.a.kestrelbase'), config(repo, 'branch.a.b.kestrelbase')]).toEqual(['', 'abc1234']);
    hold(repo, 200);
    expect(await deleteBranchIfMerged(repo, 'c')).toBe(true);
    expect(config(repo, 'branch.c.kestrelbase')).toBe('');
  });

  it('deletes the branch though the lock stays, and its settings when it is gone, unless there is a new one by then', async () => {
    const { repo } = place();
    for (const name of ['a', 'b']) { out(repo, 'branch', name); out(repo, 'config', `branch.${name}.kestrelbase`, 'abc1234'); }
    await recordBase(repo, 'c', { base: 'abc1234', baseRef: null });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const lock = hold(repo);
    await Promise.all([deleteBranch(repo, 'a', '-D', SHORT), deleteBranch(repo, 'b', '-D', SHORT)]);
    expect(branches(repo)).toEqual(['main']);
    out(repo, 'branch', '--no-track', 'b');
    rmSync(lock, { force: true });
    await until(() => config(repo, 'branch.a.kestrelbase') === '');
    expect(config(repo, 'branch.b.kestrelbase')).toBe('abc1234');
    expect((await recordedBase(repo, 'c'))?.base).toBe('abc1234');
    await expect(deleteBranch(repo, 'a')).rejects.toThrow(/git branch failed/);
  });
});

describe('pushing while the config is locked', () => {
  it('pushes once and tracks the branch when the lock is let go', async () => {
    const { repo, origin } = withOrigin();
    out(repo, 'checkout', '-q', '-b', 'feat');
    const pushes: string[] = [];
    const command: RepoCommand = async (bin, args) => {
      if (args[0] === 'push') pushes.push(args.join(' '));
      const { stdout } = await execRunner(bin, args, { cwd: repo, timeoutMs: 20_000 });
      // Held while git pushes, let go a moment after.
      if (args[0] === 'push') timers.push(setTimeout(() => rmSync(lock), 150));
      return stdout.trim();
    };
    const lock = hold(repo);
    await pushBranch(command, 'feat');
    expect(pushes).toHaveLength(1);
    expect(out(origin, 'rev-parse', 'feat')).toBe(await git(repo, ['rev-parse', 'HEAD']).then((s) => s.trim()));
    expect([config(repo, 'branch.feat.remote'), config(repo, 'branch.feat.merge')]).toEqual(['origin', 'refs/heads/feat']);
  });

  it.each([['records what it tracks when the lock is gone', undefined], ['leaves what somebody made it track meanwhile', 'elsewhere']])('has pushed though the lock stays, and %s', async (_name, theirs) => {
    const { repo, origin } = withOrigin();
    out(repo, 'checkout', '-q', '-b', 'feat');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const lock = hold(repo);
    const command: RepoCommand = async (bin, args) => (await execRunner(bin, args, { cwd: repo, timeoutMs: 20_000 })).stdout.trim();
    await pushBranch(command, 'feat');
    expect(out(origin, 'rev-parse', 'feat')).toBe(out(repo, 'rev-parse', 'HEAD'));
    expect(config(repo, 'branch.feat.remote')).toBe('');
    rmSync(lock, { force: true });
    if (theirs) out(repo, 'config', 'branch.feat.remote', theirs);
    if (!theirs) return until(() => config(repo, 'branch.feat.merge') === 'refs/heads/feat' && config(repo, 'branch.feat.remote') === 'origin');
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect([config(repo, 'branch.feat.remote'), config(repo, 'branch.feat.merge')]).toEqual([theirs, '']);
  });
});
