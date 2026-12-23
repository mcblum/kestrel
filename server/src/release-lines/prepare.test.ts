// A project's own version commands on real repositories (release-lines-plan.md, B.13): run in a scratch copy of the exact
// commit, the version handed over only in the environment, and everything that does not hold refused before a cut makes
// a session. The scripts are plain Node, so they run in every platform's shell.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommandSource } from '@kestrel/release-lines';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { memorySettings } from '../suggestions/prefs.ts';
import { COMMAND_LIMITS, VersionCommands } from './commands.ts';
import { Cuts, writePatchBump } from './cut.ts';
import { fetchOrigin, repoGit } from './git.ts';
import { ProjectVersions } from './project-versions.ts';
import { scratchOf, testRepo, versionsFor, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const READ = "process.stdout.write(require('fs').readFileSync('version.txt','utf8'))";
const READ_ABOUT = `node -e "process.stdout.write(require('fs').readFileSync('app/about.txt','utf8').slice(5))"`;
const SET = "const fs=require('fs');const v=process.env.KESTREL_VERSION;fs.writeFileSync('version.txt',v+'\\n');fs.writeFileSync('app/about.txt','Shop '+v+'\\n')";
const source: CommandSource = { from: 'commands', read: 'node read.cjs', set: 'node set.cjs', files: ['version.txt', 'app/about.txt'] };

function project(scripts: { read?: string; set?: string } = {}, version = '1.4.0') {
  const r = testRepo();
  repos.push(r);
  const sha = r.commit(version, { 'version.txt': `${version}\n`, 'app/about.txt': `Shop ${version}\n`, 'read.cjs': scripts.read ?? READ, 'set.cjs': scripts.set ?? SET });
  r.push('main');
  return { r, sha };
}
const leftovers = (r: TestRepo): string[] => (existsSync(scratchOf(r)) ? readdirSync(scratchOf(r)) : []);
const worktrees = (r: TestRepo): number => r.git('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

describe('a version set by the project\'s commands', () => {
  it('reads, sets and reads back in a copy that goes, leaving the checkout as it was', async () => {
    const { r, sha } = project();
    const done = await versionsFor(r).prepare(r.clone, sha, source, null, (now) => (now === '1.4.0' ? '1.4.1' : null), { branch: 'main', outcome: 'No request opened.' });
    expect(done).toMatchObject({ current: '1.4.0', version: '1.4.1', files: ['app/about.txt', 'version.txt'] });
    expect(readFileSync(join(r.clone, 'version.txt'), 'utf8')).toBe('1.4.0\n');
    expect(r.git('status', '--porcelain')).toBe('');
    expect(leftovers(r)).toEqual([]);
    expect(worktrees(r)).toBe(1);
  });

  it('hands the version over whole, whatever a shell would make of it', async () => {
    const { r, sha } = project();
    const odd = `1.0;touch pwned $(touch pwned) \`touch pwned\` 'x' "y" && z`;
    // Windows' shell acts on these even inside a variable, so there the version is refused (below).
    const versions = new ProjectVersions(scratchOf(r), new VersionCommands(COMMAND_LIMITS, undefined, process.platform === 'win32' ? 'windows' : 'mac'));
    const done = await versions.prepare(r.clone, sha, source, null, () => odd, { branch: 'main', outcome: 'No request opened.' });
    expect(done).toMatchObject({ version: odd, files: ['app/about.txt', 'version.txt'] });
    if (done.version === null) throw new Error('nothing was written');
    expect(r.git('show', `${done.tree}:version.txt`)).toBe(odd);
  });

  it('refuses on Windows a version its shell would act on, before running anything', async () => {
    let ran = 0;
    const commands = new VersionCommands(COMMAND_LIMITS, async () => { ran += 1; return { status: 'ok' } as never; }, 'windows');
    for (const version of ['1.0&calc', '1.0|x', '%PATH%', '1.0^', '"1.0"', '1!x!']) await expect(commands.set(source, '/nowhere', version)).rejects.toThrow(/Windows' command shell/);
    expect(ran).toBe(0);
    await commands.set(source, '/nowhere', '2026.03.01-beta.1+build');
    expect(ran).toBe(1);
  });

  it('refuses a version that reads back different, naming both', async () => {
    const { r, sha } = project({ set: SET.replace("'version.txt',v+", "'version.txt','v'+v+") });
    await expect(versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'No request opened.' })).rejects.toThrow('Read back v1.4.1 instead of 1.4.1. No request opened. Check the set command in project settings.');
    expect(leftovers(r)).toEqual([]);
  });

  it('refuses a changed file the setup does not list, naming it, new files too', async () => {
    const { r, sha } = project({ set: `${SET};fs.writeFileSync('CHANGELOG new.md','x')` });
    await expect(versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'No request opened.' })).rejects.toThrow(/changed CHANGELOG new\.md, which is not in the project's version files\. No request opened\./);
    await expect(versionsFor(r).prepare(r.clone, sha, { ...source, files: ['version.txt', 'CHANGELOG new.md'] }, null, () => '1.4.1', { branch: 'main', outcome: 'x' })).rejects.toThrow(/changed app\/about\.txt/);
  });

  it('refuses a set command that commits or tags, and takes its tag back', async () => {
    const { r, sha } = project({ set: `${SET};const run=a=>require('child_process').execFileSync('git',a);run(['-c','user.name=T','-c','user.email=t@example.com','commit','-qam','release']);run(['tag','v'+v])` });
    await expect(versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'x' })).rejects.toThrow(/made a commit/);
    expect(r.git('tag', '--list')).toBe('');
  });

  it('leaves the project\'s tags, branches, stash and settings alone, however the commands end', async () => {
    const meddle = "const g=(...a)=>require('child_process').execFileSync('git',['-c','user.name=T','-c','user.email=t@example.com',...a]);g('tag','left');g('tag','-d','v1.0');g('branch','left');g('update-ref','refs/kestrel/left','HEAD');g('config','user.name','Left');";
    for (const [script, ends] of [[`${meddle}process.exit(3)`, /failed \(exit 3\)/], [`${SET};${meddle}g('stash');g('stash','apply');`, null]] as const) {
      const { r, sha } = project({ set: script });
      r.git('tag', 'v1.0');
      r.pushTags('v1.0');
      const before = [r.git('for-each-ref'), r.git('config', '--local', '--list')];
      const done = versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'x' });
      if (ends) await expect(done).rejects.toThrow(ends);
      else expect(await done).toMatchObject({ version: '1.4.1' });
      expect([r.git('for-each-ref'), r.git('config', '--local', '--list')]).toEqual(before);
      expect(leftovers(r)).toEqual([]);
      if (!ends) r.git('cat-file', '-e', (await done as { tree: string }).tree);
    }
  });

  it('sees a change the command hides in its own index or exclude file', async () => {
    const { r, sha } = project({ set: `${SET};fs.writeFileSync('read.cjs',fs.readFileSync('read.cjs','utf8')+'\\n');fs.writeFileSync('extra.txt','x');fs.mkdirSync('.git/info',{recursive:true});fs.writeFileSync('.git/info/exclude','extra.txt');require('child_process').execFileSync('git',['update-index','--assume-unchanged','read.cjs'])` });
    await expect(versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'x' })).rejects.toThrow(/changed extra\.txt, read\.cjs/);
  });

  it('reads back what Git would commit, not the working copy: a clean filter that keeps the old version is refused', async () => {
    const { r, sha } = project();
    r.git('config', 'filter.keep.clean', "node -e \"process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('1.4.0\\n'))\"");
    writeFileSync(join(r.clone, '.git', 'info', 'attributes'), 'version.txt filter=keep\n');
    await expect(versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'No request opened.' })).rejects.toThrow('Read back 1.4.0 instead of 1.4.1. No request opened.');
    await expect(versionsFor(r).prepare(r.clone, sha, { ...source, read: READ_ABOUT }, null, () => '1.4.1', { branch: 'main', outcome: 'x' })).resolves.toMatchObject({ version: '1.4.1', files: ['app/about.txt'] });
    expect(leftovers(r)).toEqual([]);
  });

  it('refuses a version kept only in a file Git ignores, though the command reads it', async () => {
    const { r } = project({ read: "const fs=require('fs');process.stdout.write(fs.existsSync('local.txt')?fs.readFileSync('local.txt','utf8'):fs.readFileSync('version.txt','utf8'))", set: "const fs=require('fs');const v=process.env.KESTREL_VERSION;fs.writeFileSync('local.txt',v);fs.writeFileSync('app/about.txt',v)" });
    const sha = r.commit('ignore', { '.gitignore': 'local.txt\n' });
    await expect(versionsFor(r).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'x' })).rejects.toThrow('Read back 1.4.0 instead of 1.4.1.');
  });

  it('has the project\'s tags to describe the commit by, from a linked worktree and a shallow or partial clone too', async () => {
    const { r, sha } = project({ read: "process.stdout.write(require('child_process').execFileSync('git',['describe','--tags','--dirty']))" });
    r.git('tag', 'v1.4.0');
    r.git('push', '--quiet', 'origin', 'v1.4.0');
    const beside = (name: string) => join(r.clone, '..', name);
    r.git('worktree', 'add', '--quiet', '--detach', beside('linked'), sha);
    r.git('--git-dir', r.origin, 'config', 'uploadpack.allowFilter', 'true');
    r.git('clone', '--quiet', '--depth=1', `file://${r.origin}`, beside('shallow'));
    r.git('clone', '--quiet', '--filter=blob:none', '--no-checkout', `file://${r.origin}`, beside('partial'));
    for (const name of ['clone', 'linked', 'shallow', 'partial']) {
      expect(await fetchOrigin(repoGit(beside(name)))).toBeNull();
      const versions = versionsFor(r);
      expect(await versions.prepare(beside(name), sha, source, null, () => null, { branch: 'main', outcome: 'x' }), name).toEqual({ current: 'v1.4.0', version: null });
    }
  });

  it('reads back from a commit of what was set, on the one it was set at, with nothing left to commit', async () => {
    const run = "const git=(...a)=>require('child_process').execFileSync('git',a,{encoding:'utf8'}).trim();";
    const say = (value: string) => `node -e "${run}process.stdout.write(${value})"`;
    const { r, sha } = project();
    const prepare = (read: string) => versionsFor(r).prepare(r.clone, sha, { ...source, read }, null, () => '1.4.1', { branch: 'main', outcome: 'x' });
    // The committed file, which a cut's commit does hold.
    expect(await prepare(say("git('show','HEAD:version.txt')"))).toMatchObject({ current: '1.4.0', version: '1.4.1' });
    // A version marked while anything is uncommitted would be another one after the cut.
    expect(await prepare(say("git('show','HEAD:version.txt')+(git('status','--porcelain')?'-dirty':'')"))).toMatchObject({ version: '1.4.1' });
    await expect(prepare(say("require('fs').readFileSync('version.txt','utf8').trim()+(git('status','--porcelain')?'':'-clean')"))).rejects.toThrow('Read back 1.4.1-clean instead of 1.4.1');
    // On the commit it was set at.
    expect(await prepare(say(`git('log','--format=%H').split('\\n')[1]==='${sha}'?'1.4.1':'1.4.0'`))).toMatchObject({ version: '1.4.1' });
    expect(r.git('for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/main');
  });

  it('describes a commit by the host\'s tags, not one the checkout alone has', async () => {
    const { r, sha } = project({ read: "process.stdout.write(require('child_process').execFileSync('git',['describe','--tags','--abbrev=0']))" });
    r.git('tag', 'v1.4.0', sha);
    r.pushTags('v1.4.0');
    const next = r.commit('next', { 'a.txt': 'a' });
    r.git('tag', 'v9.0.0');
    expect(await versionsFor(r).prepare(r.clone, next, source, null, () => null, { branch: 'main', outcome: 'x' })).toEqual({ current: 'v1.4.0', version: null });
  });

  it('ends a command that hangs, with what it started, and says how long it was given', async () => {
    const { r, sha } = project({ read: "const{spawn}=require('child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);console.error('child '+c.pid);setInterval(()=>{},1000)" });
    const versions = new ProjectVersions(scratchOf(r), new VersionCommands({ ...COMMAND_LIMITS, readMs: 1_500 }));
    const said = await versions.prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'x' }).then(() => '', (e: Error) => e.message);
    expect(said).toMatch(/The read command was still running after 2 seconds, so Kestrel ended it\. It printed: child \d+/);
    const child = Number(/child (\d+)/.exec(said)![1]);
    await expect.poll(() => { try { process.kill(child, 0); return 'running'; } catch { return 'gone'; } }, { timeout: 5_000 }).toBe('gone');
    expect(leftovers(r)).toEqual([]);
  });

  it('ends one that prints without end, and refuses one that prints nothing, several lines or fails', async () => {
    const attempt = async (read: string, limits = COMMAND_LIMITS) => {
      const { r, sha } = project({ read });
      return new ProjectVersions(scratchOf(r), new VersionCommands(limits)).prepare(r.clone, sha, source, null, () => '1.4.1', { branch: 'main', outcome: 'x' }).then(() => '', (e: Error) => e.message);
    };
    const [flood, nothing, several, failed] = await Promise.all([
      attempt("const w=()=>process.stdout.write('x'.repeat(4096),w);w()", { ...COMMAND_LIMITS, outputChars: 32 * 1024 }),
      attempt("console.error('warning: on standard error')"),
      attempt("console.log('building');console.log('1.4.0')"),
      attempt("console.error('no such tool');process.exit(3)"),
    ]);
    expect(flood).toMatch(/printed more than 32 KB/);
    expect(nothing).toMatch(/printed nothing/);
    expect(several).toMatch(/printed 2 lines/);
    expect(failed).toMatch(/failed \(exit 3\)\. It printed: no such tool/);
  });
});

describe('cutting a release with the project\'s commands', () => {
  const config: ReleaseLineConfig = { enabled: true, branchPattern: 'stable', developBranch: '', version: source, prerelease: '', notes: null };
  function cuts(r: TestRepo, over: Partial<ReleaseLineConfig> = {}) {
    const started: { branch: string; worktree: string }[] = [];
    const opened: { base: string; body: string }[] = [];
    const c = new Cuts({
      config: async () => ({ ...config, ...over }), checkout: async (projectId) => ({ projectId, path: r.clone }), baseBranch: async () => '', host: async () => 'github', openCut: async () => null, prefix: async () => '',
      versions: versionsFor(r), store: memorySettings(),
      sessions: {
        async start(args) {
          const worktree = join(r.clone, '..', `cut-${started.length}`);
          execFileSync('git', ['worktree', 'add', '--quiet', '-b', args.branch, worktree, args.at], { cwd: r.clone });
          started.push({ branch: args.branch, worktree });
          return { sessionId: 's1', worktree, branch: args.branch };
        },
        exists: async () => true, worktreeOf: async () => null, openRequest: async (_id, form) => { opened.push(form); }, requestOf: async () => null, workflowEnded: async () => null,
      },
    });
    return { c, started, opened };
  }

  it('commits every file the command changed on a fixed release branch, and lists them in the request', async () => {
    const { r } = project();
    r.git('branch', 'stable');
    r.push('stable');
    const { c, started, opened } = cuts(r);
    const cut = await c.start({ projectId: 'p1', line: 'stable', version: '1.5.0' }, null);
    expect(cut).toMatchObject({ version: '1.5.0', files: ['app/about.txt', 'version.txt'] });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: started[0]!.worktree, encoding: 'utf8' }).trim();
    expect(git('log', '--format=%s', 'origin/stable..HEAD')).toBe('chore(release): 1.5.0');
    expect(git('show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(['app/about.txt', 'version.txt']);
    expect(git('status', '--porcelain')).toBe('');
    expect(opened).toEqual([expect.objectContaining({ base: 'stable', body: expect.stringContaining('`app/about.txt`, `version.txt`') })]);
  });

  it('makes no session and opens nothing when the version does not read back', async () => {
    const { r } = project({ set: SET.replace("'version.txt',v+", "'version.txt','v'+v+") });
    r.git('branch', 'stable');
    r.push('stable');
    const { c, started, opened } = cuts(r);
    await expect(c.start({ projectId: 'p1', line: 'stable', version: '1.5.0' }, null)).rejects.toThrow(/Read back v1\.5\.0 instead of 1\.5\.0\. No request opened\./);
    expect([started, opened]).toEqual([[], []]);
  });

  it('checks the notes a cut starts with the version, and refuses when they change what is read', async () => {
    const notes = { path: 'notes/{version}.md', newFileFor: 'every' } as const;
    const readsNotes = "const fs=require('fs');process.stdout.write(fs.existsSync('notes')?'notes '+fs.readdirSync('notes')[0]:fs.readFileSync('version.txt','utf8'))";
    const plain = project();
    expect(await versionsFor(plain.r).prepare(plain.r.clone, plain.sha, source, notes, () => '1.5.0', { branch: 'main', outcome: 'x' })).toMatchObject({ files: ['app/about.txt', 'notes/1.5.0.md', 'version.txt'] });
    const { r } = project({ read: readsNotes });
    r.git('branch', 'stable');
    r.push('stable');
    const { c, started, opened } = cuts(r, { notes });
    await expect(c.start({ projectId: 'p1', line: 'stable', version: '1.5.0' }, null)).rejects.toThrow('Read back notes 1.5.0.md instead of 1.5.0. No request opened.');
    expect([started, opened]).toEqual([[], []]);
  });

  it('opens nothing when a commit hook changes the notes either', async () => {
    const { r } = project();
    r.git('branch', 'stable');
    r.push('stable');
    writeFileSync(join(r.clone, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho more >> notes/1.5.0.md\ngit add notes\n', { mode: 0o755 });
    const { c, opened } = cuts(r, { notes: { path: 'notes/{version}.md', newFileFor: 'every' } });
    await expect(c.start({ projectId: 'p1', line: 'stable', version: '1.5.0' }, null)).rejects.toThrow(/not what was checked: notes\/1\.5\.0\.md/);
    expect(opened).toEqual([]);
  });

  it('opens nothing when a commit hook changes what was checked', async () => {
    const { r } = project();
    r.git('branch', 'stable');
    r.push('stable');
    writeFileSync(join(r.clone, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho 1.4.0 > version.txt\ngit add version.txt\n', { mode: 0o755 });
    const { c, opened } = cuts(r);
    await expect(c.start({ projectId: 'p1', line: 'stable', version: '1.5.0' }, null)).rejects.toThrow(/not what was checked: version\.txt/);
    expect(opened).toEqual([]);
  });

  it('keeps a version Git cannot name a branch after, on a branch with a cleaned name', async () => {
    const { r } = project({}, 'Spring 26');
    r.git('branch', 'stable');
    r.push('stable');
    const { c, started } = cuts(r);
    expect(await c.start({ projectId: 'p1', line: 'stable', version: 'Autumn 26: ~final~' }, null)).toMatchObject({ version: 'Autumn 26: ~final~' });
    expect(readFileSync(join(started[0]!.worktree, 'version.txt'), 'utf8')).toBe('Autumn 26: ~final~\n');
    expect(started[0]!.branch).toMatch(/^release-cut\/[A-Za-z0-9.-]+$/);
  });

  it('bumps a backport through the commands, and refuses where nothing says which version is next', async () => {
    const { r } = project({}, '2026.03.09');
    const git = repoGit(r.clone);
    r.git('checkout', '--quiet', '-b', 'backport');
    await expect(writePatchBump(git, r.clone, config, 'stable', versionsFor(r))).resolves.toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
    expect(r.git('log', '-1', '--format=%s')).toMatch(/^chore\(release\): \d{4}\./);
    writeFileSync(join(r.clone, 'version.txt'), 'Spring 26\n');
    r.git('commit', '--quiet', '-am', 'a name');
    await expect(writePatchBump(git, r.clone, config, 'stable', versionsFor(r))).rejects.toThrow(/Spring 26/);
  });
});
