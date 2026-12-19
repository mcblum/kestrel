// A project folder moved on disk (GitHub issue 1): pointing it at its new place keeps its id, mends
// its sessions' worktrees with git, and offers the other folders the same move would fix.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createWorktree } from './git.ts';
import type { Session } from '@kestrel/agent-contract/model';
import { memoryPersistence } from './persistence/memory.ts';
import { folderThere, pendingRollbacks, relocateFolder, retryRollbacks, relocateMoved, repairWorktrees, type RepairWorktrees } from './project-relocate.ts';
import { createProject } from './project-store.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { makeRepo } from './test-repo.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const temp = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

/** A repository at `<parent>/<name>`. */
function repoAt(parent: string, name: string): string {
  const made = makeRepo();
  const at = join(parent, name);
  renameSync(made, at);
  return at;
}

const session = (id: string, projectId: string, folderId: string, worktreePath: string): Session => ({
  id, title: id, agent: 'claude', state: 'done', note: '', startedIn: projectId, startedFolderId: folderId, landedIn: null,
  worktreePath, branch: 'k', worktreeDiscarded: false, groupId: null, createdAt: 1, updatedAt: 1,
});

describe('moving a project folder', () => {
  it('keeps the folder id and its default, and mends the worktrees of its sessions', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const before = temp('kestrel-old-');
    const after = temp('kestrel-new-');
    const repo = repoAt(before, 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'aaaaaaaa-1', 'Work', 'kestrel');
    await db.insertSession(session('aaaaaaaa-1', project.id, folder.id, wt.path));

    renameSync(repo, join(after, 'site'));
    const moved = await relocateFolder(ws, project.id, folder.id, join(after, 'site'));

    expect(moved.project.folders).toEqual([{ id: folder.id, path: join(after, 'site'), isGit: true }]);
    expect(moved.project.defaultFolderId).toBe(folder.id);
    expect(moved.repaired).toBe(1);
    expect(moved.problems).toEqual([]);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(join(after, 'site'));
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt.path, encoding: 'utf8' })).toBe('');
  });

  it('offers the other folders that moved the same way, and moves them together', async () => {
    const ws = new Workspace(memoryPersistence());
    const before = temp('kestrel-old-');
    const after = temp('kestrel-new-');
    const site = repoAt(before, 'site');
    const shop = repoAt(before, 'shop');
    const notes = join(before, 'notes');
    mkdirSync(notes);
    const a = await createProject(ws, { name: 'Site', folders: [site] });
    const b = await createProject(ws, { name: 'Shop', folders: [shop, notes] });
    for (const name of ['site', 'shop', 'notes']) renameSync(join(before, name), join(after, name));

    const first = await relocateFolder(ws, a.id, a.folders[0]!.id, join(after, 'site'));
    expect(first.move).toEqual({ from: before, to: after });
    expect(first.offers.map((o) => [o.projectName, o.to])).toEqual([['Shop', join(after, 'shop')], ['Shop', join(after, 'notes')]]);

    const rest = await relocateMoved(ws, first.offers);
    expect(rest).toEqual({ moved: 2, repaired: 0, problems: [] });
    const shopNow = (await ws.state()).projects.find((p) => p.id === b.id)!;
    expect(shopNow.folders.map((f) => [f.id, f.path, f.isGit])).toEqual([[b.folders[0]!.id, join(after, 'shop'), true], [b.folders[1]!.id, join(after, 'notes'), false]]);
  });

  it('offers nothing still at its old place, and nothing missing from the new one', async () => {
    const ws = new Workspace(memoryPersistence());
    const before = temp('kestrel-old-');
    const after = temp('kestrel-new-');
    const site = repoAt(before, 'site');
    const stays = repoAt(before, 'stays');
    const lost = repoAt(before, 'lost');
    const a = await createProject(ws, { name: 'Site', folders: [site] });
    await createProject(ws, { name: 'Stays', folders: [stays] });
    await createProject(ws, { name: 'Lost', folders: [lost] });
    renameSync(site, join(after, 'site'));
    renameSync(lost, join(temp('kestrel-elsewhere-'), 'lost'));
    expect(existsSync(stays)).toBe(true);

    const moved = await relocateFolder(ws, a.id, a.folders[0]!.id, join(after, 'site'));
    expect(moved.offers).toEqual([]);
  });

  it('refuses a plain folder for a git one, a folder another project has, and a folder that is not there', async () => {
    const ws = new Workspace(memoryPersistence());
    const repo = makeRepo();
    const plain = temp('kestrel-plain-');
    const other = makeRepo();
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    await createProject(ws, { name: 'Other', folders: [other] });
    const id = project.folders[0]!.id;
    renameSync(repo, join(temp('kestrel-gone-'), 'site'));
    await expect(relocateFolder(ws, project.id, id, plain)).rejects.toThrow(`${plain} is not a git repository`);
    await expect(relocateFolder(ws, project.id, id, other)).rejects.toThrow(`${other} is already in the project Other.`);
    await expect(relocateFolder(ws, project.id, id, join(plain, 'nope'))).rejects.toMatchObject({ field: join(plain, 'nope') });
    await expect(relocateFolder(ws, project.id, 'missing', repo)).rejects.toThrow('That folder is not in this project.');
    expect((await ws.state()).projects.find((p) => p.id === project.id)!.folders[0]!.path).toBe(repo);
  });

  it('refuses a new place while the folder is still at its old one (review finding 3)', async () => {
    const ws = new Workspace(memoryPersistence());
    const repo = makeRepo();
    const other = makeRepo();
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    await expect(relocateFolder(ws, project.id, project.folders[0]!.id, other)).rejects.toThrow(`${repo} is still there.`);
    expect((await ws.state()).projects[0]!.folders[0]!.path).toBe(repo);
  });

  it('counts a file left at the old place as the folder missing (review finding 4)', async () => {
    const ws = new Workspace(memoryPersistence());
    const before = temp('kestrel-old-');
    const after = temp('kestrel-new-');
    const site = repoAt(before, 'site');
    const shop = repoAt(before, 'shop');
    const a = await createProject(ws, { name: 'Site', folders: [site] });
    await createProject(ws, { name: 'Shop', folders: [shop] });
    renameSync(site, join(after, 'site'));
    renameSync(shop, join(after, 'shop'));
    writeFileSync(site, 'not a folder');
    writeFileSync(shop, 'not a folder');
    expect(folderThere(site)).toBe(false);
    const moved = await relocateFolder(ws, a.id, a.folders[0]!.id, join(after, 'site'));
    expect(moved.offers.map((o) => o.to)).toEqual([join(after, 'shop')]);
  });

  it('saves nothing when a worktree cannot be mended, and finishes when tried again (review finding 1)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const before = temp('kestrel-old-');
    const after = temp('kestrel-new-');
    const repo = repoAt(before, 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'bbbbbbbb-1', 'Work', 'kestrel');
    await db.insertSession(session('bbbbbbbb-1', project.id, folder.id, wt.path));
    renameSync(repo, join(after, 'site'));

    const failing: RepairWorktrees = async () => ({ repaired: 0, problems: ['git worktree repair failed'] });
    await expect(relocateFolder(ws, project.id, folder.id, join(after, 'site'), { repair: failing })).rejects.toThrow("The folder's location is unchanged");
    expect((await ws.state()).projects[0]!.folders[0]!.path).toBe(repo);

    const again = await relocateFolder(ws, project.id, folder.id, join(after, 'site'));
    expect(again).toMatchObject({ repaired: 1, problems: [] });
    expect(again.project.folders[0]!.path).toBe(join(after, 'site'));
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt.path, encoding: 'utf8' })).toBe('');
  });

  it('moves only the folders the dialog showed, each only while still where it was shown (review finding 2)', async () => {
    const ws = new Workspace(memoryPersistence());
    const before = temp('kestrel-old-');
    const after = temp('kestrel-new-');
    const site = repoAt(before, 'site');
    const shop = repoAt(before, 'shop');
    const late = repoAt(before, 'late');
    const a = await createProject(ws, { name: 'Site', folders: [site] });
    const b = await createProject(ws, { name: 'Shop', folders: [shop] });
    const c = await createProject(ws, { name: 'Late', folders: [late] });
    for (const name of ['site', 'shop']) renameSync(join(before, name), join(after, name));
    const first = await relocateFolder(ws, a.id, a.folders[0]!.id, join(after, 'site'));
    expect(first.offers.map((o) => o.projectName)).toEqual(['Shop']);
    // While the dialog is open, Late goes missing the same way: it was not shown, so it is not moved.
    renameSync(late, join(after, 'late'));
    const stale = { ...first.offers[0]!, from: '/somewhere/else' };
    expect(await relocateMoved(ws, [stale])).toMatchObject({ moved: 0, problems: [expect.stringContaining('has changed since')] });
    expect(await relocateMoved(ws, first.offers)).toEqual({ moved: 1, repaired: 0, problems: [] });
    const now = (await ws.state()).projects;
    expect(now.find((p) => p.id === b.id)!.folders[0]!.path).toBe(join(after, 'shop'));
    expect(now.find((p) => p.id === c.id)!.folders[0]!.path).toBe(late);
  });

  it('runs two relocations of one folder one after the other: the second is checked against the first (review finding 5)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const before = temp('kestrel-old-');
    const repo = repoAt(before, 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'cccccccc-1', 'Work', 'kestrel');
    await db.insertSession(session('cccccccc-1', project.id, folder.id, wt.path));
    const one = join(temp('kestrel-one-'), 'site');
    const two = join(temp('kestrel-two-'), 'site');
    renameSync(repo, one);
    cpSync(one, two, { recursive: true });

    const [first, second] = await Promise.allSettled([relocateFolder(ws, project.id, folder.id, one), relocateFolder(ws, project.id, folder.id, two)]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining(`${one} is still there.`) } });
    expect((await ws.state()).projects[0]!.folders[0]!.path).toBe(one);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(one);
  });

  it('refuses at the save when the folder came back during the mend, and points the real worktree back at it (review finding 3)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'dddddddd-1', 'Work', 'kestrel');
    await db.insertSession(session('dddddddd-1', project.id, folder.id, wt.path));
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    const asked: string[] = [];
    const repair: RepairWorktrees = async (to, worktrees) => {
      asked.push(to);
      const done = await repairWorktrees(to, worktrees);
      // The folder is put back (a copy, with its worktree records) while the first mend runs.
      if (asked.length === 1) cpSync(moved, repo, { recursive: true });
      return done;
    };
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair })).rejects.toThrow(`${repo} is back.`);
    expect(asked).toEqual([moved, repo]);
    expect((await ws.state()).projects[0]!.folders[0]!.path).toBe(repo);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(repo);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: wt.path, encoding: 'utf8' }).trim()).toBe(join(repo, '.git'));
  });

  it('records a rollback that failed, and its retry points exactly that worktree back (review finding 3)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'eeeeeeee-1', 'Work', 'kestrel');
    await db.insertSession(session('eeeeeeee-1', project.id, folder.id, wt.path));
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    let calls = 0;
    const repair: RepairWorktrees = async (to, worktrees) => {
      calls++;
      if (calls === 1) {
        const done = await repairWorktrees(to, worktrees);
        cpSync(moved, repo, { recursive: true });
        return done;
      }
      return { repaired: 0, problems: ['git worktree repair failed'] };
    };
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair })).rejects.toThrow('could not all be pointed back');
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(moved);

    expect(await pendingRollbacks(ws)).toEqual([{ projectId: project.id, folderId: folder.id, from: repo, to: moved, worktrees: [wt.path] }]);

    expect(await retryRollbacks(ws)).toBe(1);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(repo);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: wt.path, encoding: 'utf8' }).trim()).toBe(join(repo, '.git'));
    expect(await pendingRollbacks(ws)).toEqual([]);
    expect(await retryRollbacks(ws)).toBe(0);
  });

  it('rolls a forward mend that partly failed back when the folder is at its old place', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'ffffffff-1', 'Work', 'kestrel');
    await db.insertSession(session('ffffffff-1', project.id, folder.id, wt.path));
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    let calls = 0;
    const repair: RepairWorktrees = async (to, worktrees) => {
      calls++;
      const done = await repairWorktrees(to, worktrees);
      if (calls === 1) {
        cpSync(moved, repo, { recursive: true });
        return { ...done, problems: ['one more worktree failed'] };
      }
      return done;
    };
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair })).rejects.toThrow("The folder's location is unchanged");
    expect(calls).toBe(2);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(repo);
  });

  it('retries a failed rollback of an older session in a project with several folders, from the record (review finding 3)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const docs = repoAt(temp('kestrel-docs-'), 'docs');
    const project = await createProject(ws, { name: 'Site', folders: [docs, repo] });
    const folder = project.folders[1]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'abababab-1', 'Old', 'kestrel');
    // Recorded before sessions remembered their folder: matched by the repository its .git names.
    await db.insertSession({ ...session('abababab-1', project.id, folder.id, wt.path), startedFolderId: null });
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    let calls = 0;
    const repair: RepairWorktrees = async (to, worktrees) => {
      calls++;
      if (calls > 1) return { repaired: 0, problems: ['git worktree repair failed'] };
      const done = await repairWorktrees(to, worktrees);
      cpSync(moved, repo, { recursive: true });
      return done;
    };
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair })).rejects.toThrow('could not all be pointed back');
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(moved);

    expect(await retryRollbacks(ws)).toBe(1);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: wt.path, encoding: 'utf8' }).trim()).toBe(join(repo, '.git'));
  });

  it('never touches a worktree pointed elsewhere by hand: only recorded rollbacks are retried (review finding 8)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'cdcdcdcd-1', 'Work', 'kestrel');
    await db.insertSession(session('cdcdcdcd-1', project.id, project.folders[0]!.id, wt.path));
    // Someone moves the repository and repairs the worktree by hand, then a copy is put back at the saved path.
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    execFileSync('git', ['worktree', 'repair', wt.path], { cwd: moved });
    cpSync(moved, repo, { recursive: true });

    expect(await retryRollbacks(ws)).toBe(0);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(moved);
  });

  it('records a partly done mend while the folder is still gone, and retries once it is back (review finding 3)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'efefefef-1', 'Work', 'kestrel');
    await db.insertSession(session('efefefef-1', project.id, folder.id, wt.path));
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    const partly: RepairWorktrees = async (to, worktrees) => ({ ...(await repairWorktrees(to, worktrees)), problems: ['another worktree failed'] });
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair: partly })).rejects.toThrow("The folder's location is unchanged");
    expect(await pendingRollbacks(ws)).toEqual([{ projectId: project.id, folderId: folder.id, from: repo, to: moved, worktrees: [wt.path] }]);

    // Not back yet: the retry waits and keeps the record.
    expect(await retryRollbacks(ws)).toBe(0);
    expect(await pendingRollbacks(ws)).toHaveLength(1);
    // The user puts the folder back instead.
    cpSync(moved, repo, { recursive: true });
    expect(await retryRollbacks(ws)).toBe(1);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: wt.path, encoding: 'utf8' }).trim()).toBe(join(repo, '.git'));
    expect(await pendingRollbacks(ws)).toEqual([]);
  });

  it('keeps an earlier attempt\'s record when a second attempt fails, and a later move mends both (review finding 9)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const docs = repoAt(temp('kestrel-docs-'), 'docs');
    const project = await createProject(ws, { name: 'Site', folders: [docs, repo] });
    const folder = project.folders[1]!;
    const data = join(temp('kestrel-data-'), 'worktrees');
    const wtA = await createWorktree(repo, data, 'a1a1a1a1-1', 'A', 'kestrel');
    const wtB = await createWorktree(repo, data, 'b2b2b2b2-1', 'B', 'kestrel');
    // Older sessions: matched only by the repository their .git names.
    await db.insertSession({ ...session('a1a1a1a1-1', project.id, folder.id, wtA.path), startedFolderId: null });
    await db.insertSession({ ...session('b2b2b2b2-1', project.id, folder.id, wtB.path), startedFolderId: null });
    const one = join(temp('kestrel-one-'), 'site');
    const two = join(temp('kestrel-two-'), 'site');
    renameSync(repo, one);
    cpSync(one, two, { recursive: true });
    // `git worktree repair` from a repository fixes every worktree it knows, so a mend that reached only the
    // first worktree is written by hand: its `.git` file names the destination, the other is left as it was.
    const onlyFirst: RepairWorktrees = async (to, worktrees) => {
      const marker = join(worktrees[0]!, '.git');
      writeFileSync(marker, readFileSync(marker, 'utf8').replace(/gitdir: .*\/\.git\//, `gitdir: ${to}/.git/`));
      return { repaired: 1, problems: ['the other worktree failed'] };
    };
    const common = (path: string) => execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: path, encoding: 'utf8' }).trim();

    await expect(relocateFolder(ws, project.id, folder.id, one, { repair: onlyFirst })).rejects.toThrow("The folder's location is unchanged");
    expect(readFileSync(join(wtA.path, '.git'), 'utf8')).toContain(one);
    await expect(relocateFolder(ws, project.id, folder.id, two, { repair: onlyFirst })).rejects.toThrow("The folder's location is unchanged");
    expect(readFileSync(join(wtA.path, '.git'), 'utf8')).toContain(one);
    expect(readFileSync(join(wtB.path, '.git'), 'utf8')).toContain(two);
    expect((await pendingRollbacks(ws)).map((r) => [r.to, r.worktrees])).toEqual([[one, [wtA.path]], [two, [wtB.path]]]);

    await relocateFolder(ws, project.id, folder.id, one);
    expect(common(wtA.path)).toBe(join(one, '.git'));
    expect(common(wtB.path)).toBe(join(one, '.git'));
    expect(await pendingRollbacks(ws)).toEqual([]);
  });

  it('keeps a recorded worktree that was not on disk when the folder moved, and mends it toward the new place when it is back (review finding 9)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'c3c3c3c3-1', 'Work', 'kestrel');
    await db.insertSession(session('c3c3c3c3-1', project.id, folder.id, wt.path));
    const one = join(temp('kestrel-one-'), 'site');
    const two = join(temp('kestrel-two-'), 'site');
    renameSync(repo, one);
    cpSync(one, two, { recursive: true });
    // A refused attempt toward `one` left the worktree naming it.
    const partly: RepairWorktrees = async (to, worktrees) => ({ ...(await repairWorktrees(to, worktrees)), problems: ['another worktree failed'] });
    await expect(relocateFolder(ws, project.id, folder.id, one, { repair: partly })).rejects.toThrow("The folder's location is unchanged");
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toContain(one);

    // The worktree is unavailable (an unmounted disk) while the folder is moved to `two`.
    const away = join(temp('kestrel-away-'), 'wt');
    renameSync(wt.path, away);
    await relocateFolder(ws, project.id, folder.id, two);
    expect(await pendingRollbacks(ws)).toEqual([{ projectId: project.id, folderId: folder.id, from: two, to: one, worktrees: [wt.path] }]);
    expect(await retryRollbacks(ws)).toBe(0);
    expect(await pendingRollbacks(ws)).toHaveLength(1);

    // Back, still naming `one`: the retry points it at where the folder is saved now.
    renameSync(away, wt.path);
    expect(await retryRollbacks(ws)).toBe(1);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: wt.path, encoding: 'utf8' }).trim()).toBe(join(two, '.git'));
    expect(await pendingRollbacks(ws)).toEqual([]);
  });

  it('drops a recorded worktree no session holds any more, without touching it on disk (review finding 11)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'd4d4d4d4-1', 'Work', 'kestrel');
    await db.insertSession(session('d4d4d4d4-1', project.id, folder.id, wt.path));
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    const partly: RepairWorktrees = async (to, worktrees) => ({ ...(await repairWorktrees(to, worktrees)), problems: ['another worktree failed'] });
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair: partly })).rejects.toThrow("The folder's location is unchanged");
    cpSync(moved, repo, { recursive: true });
    await db.updateSession('d4d4d4d4-1', { worktreeDiscarded: true });
    await ws.changeProjects(async () => undefined);
    // Its directory is still on disk: the retry never rewrites it (review finding 11).
    const marker = readFileSync(join(wt.path, '.git'), 'utf8');
    expect(marker).toContain(moved);
    expect(await retryRollbacks(ws)).toBe(0);
    expect(readFileSync(join(wt.path, '.git'), 'utf8')).toBe(marker);
    expect(await pendingRollbacks(ws)).toEqual([]);
  });

  it('keeps a record while its worktree\'s .git cannot be read, and mends it once it can (review finding 9)', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'e5e5e5e5-1', 'Work', 'kestrel');
    await db.insertSession(session('e5e5e5e5-1', project.id, folder.id, wt.path));
    const moved = join(temp('kestrel-new-'), 'site');
    renameSync(repo, moved);
    const partly: RepairWorktrees = async (to, worktrees) => ({ ...(await repairWorktrees(to, worktrees)), problems: ['another worktree failed'] });
    await expect(relocateFolder(ws, project.id, folder.id, moved, { repair: partly })).rejects.toThrow("The folder's location is unchanged");
    cpSync(moved, repo, { recursive: true });

    // The marker cannot be read for now: nothing is retired.
    const marker = join(wt.path, '.git');
    const text = readFileSync(marker, 'utf8');
    writeFileSync(marker, 'not readable as a worktree link');
    expect(await retryRollbacks(ws)).toBe(0);
    expect(await pendingRollbacks(ws)).toHaveLength(1);

    writeFileSync(marker, text);
    expect(await retryRollbacks(ws)).toBe(1);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: wt.path, encoding: 'utf8' }).trim()).toBe(join(repo, '.git'));
    expect(await pendingRollbacks(ws)).toEqual([]);
  });

  it('saves the new place and the records together: a save stopped part way loses neither (review finding 10)', async () => {
    const inner = memoryPersistence();
    let failSettle = false;
    // A store whose write of the records fails inside the save's transaction, as a stop part way would.
    const db = new Proxy(inner, {
      get(target, key, receiver) {
        if (key !== 'transaction') return Reflect.get(target, key, receiver);
        return (fn: (tx: typeof inner) => Promise<unknown>) =>
          target.transaction((tx) =>
            fn(new Proxy(tx, {
              get(t, k, r) {
                if (failSettle && (k === 'putSetting' || k === 'deleteSetting')) return async () => { throw new Error('stopped'); };
                return Reflect.get(t, k, r);
              },
            })),
          );
      },
    });
    const ws = new Workspace(db);
    const repo = repoAt(temp('kestrel-old-'), 'site');
    const project = await createProject(ws, { name: 'Site', folders: [repo] });
    const folder = project.folders[0]!;
    const wt = await createWorktree(repo, join(temp('kestrel-data-'), 'worktrees'), 'f6f6f6f6-1', 'Work', 'kestrel');
    await inner.insertSession(session('f6f6f6f6-1', project.id, folder.id, wt.path));
    const one = join(temp('kestrel-one-'), 'site');
    const two = join(temp('kestrel-two-'), 'site');
    renameSync(repo, one);
    cpSync(one, two, { recursive: true });
    const partly: RepairWorktrees = async (to, worktrees) => ({ ...(await repairWorktrees(to, worktrees)), problems: ['another worktree failed'] });
    await expect(relocateFolder(ws, project.id, folder.id, one, { repair: partly })).rejects.toThrow("The folder's location is unchanged");
    const before = await pendingRollbacks(ws);
    expect(before).toHaveLength(1);

    renameSync(wt.path, join(temp('kestrel-away-'), 'wt'));
    failSettle = true;
    await expect(relocateFolder(ws, project.id, folder.id, two)).rejects.toThrow('stopped');
    failSettle = false;
    expect((await ws.state()).projects[0]!.folders[0]!.path).toBe(repo);
    expect(await pendingRollbacks(ws)).toEqual(before);
  });
});
