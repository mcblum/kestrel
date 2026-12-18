// A delegated part in a worktree of its own (shared/own-worktree.ts) as it really runs: real repositories and worktrees,
// fake agents. The caller's changed files are committed and the part starts from that exact commit, it works alongside a
// writing guest, every refusal says why, and `merge_part` either commits a clean merge or leaves the caller's worktree
// exactly as it was and records the conflict until one side changes.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { FakeAgents, until, type Turn } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import { unmergedCommits } from './own-worktree/merge.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (cwd: string, file: string, text: string, message = `change ${file}`) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', message);
};
const PART = 'You work in a worktree of your own';

type Script = (turn: Turn) => void | Promise<void>;

/** A lead session in a real repository, whose turns run `lead` and whose parts run `part` (both on one fake agent). */
async function world() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-own-'))));
  const project = await runtime.registerProject(makeRepo(), 'app');
  const scripts: { lead: Script; part: Script; guest: Script } = { lead: () => undefined, part: () => undefined, guest: () => undefined };
  agents.script = (turn) => (turn.text.includes(PART) ? scripts.part(turn) : turn.text.includes('part of the task of the session') ? scripts.guest(turn) : scripts.lead(turn));
  const sessions = async () => (await workspace.state()).sessions;
  const session = async (id: string) => (await sessions()).find((s) => s.id === id)!;
  const results: Record<string, { text: string; isError?: boolean }> = {};
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await agents.settled();
      for (const s of await sessions()) await runtime.idle(s.id);
    }
  };
  /** A lead in Auto: delegating asks no card. It writes `lead.txt` (uncommitted) before delegating, unless told not to. */
  const lead = async (tasks: object[], opts: { dirty?: boolean } = {}) => {
    scripts.lead = async (turn) => {
      if (turn.text !== 'go') return;
      if (opts.dirty !== false) writeFileSync(join(turn.options.directory, 'lead.txt'), 'lead work\n');
      results.delegate = await turn.options.tools.delegate({ tasks: tasks as never });
    };
    const started = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go', permission: 'auto' });
    await until(() => results.delegate !== undefined, 'the delegate answer');
    return started;
  };
  /** The lead calls `merge_part` in a turn of its own. */
  const merge = async (leadId: string, partId: string, opts: { settle?: boolean } = {}) => {
    delete results.merge;
    scripts.lead = async (turn) => {
      if (turn.text === 'merge it') results.merge = await turn.options.tools.mergePart({ session: partId });
    };
    await runtime.reply(leadId, 'merge it');
    await until(() => results.merge !== undefined, 'the merge answer');
    if (opts.settle !== false) await settle();
    return results.merge!;
  };
  const partOf = async (leadId: string) => {
    const s = await workspace.state();
    const id = s.links.find((l) => l.parentId === leadId && s.sessions.find((x) => x.id === l.childId)?.ownWorktree)?.childId;
    return s.sessions.find((x) => x.id === id)!;
  };
  return { workspace, runtime, agents, project, scripts, sessions, session, results, settle, lead, merge, partOf };
}

describe('delegate with worktree "own"', () => {
  it('commits the caller’s changed files and starts the part from that exact commit, in a worktree of its own', async () => {
    const w = await world();
    const leadSession = await w.lead([{ project: 'app', brief: 'Build the parser', role: 'build', title: 'Parser', worktree: 'own' }]);
    await w.settle();
    const host = await w.session(leadSession.id);
    const part = await w.partOf(leadSession.id);
    // The lead's file was committed on its branch; nothing of it is left uncommitted.
    expect(git(host.worktreePath!, 'status', '--porcelain')).toBe('');
    expect(git(host.worktreePath!, 'log', '-1', '--format=%s')).toBe('chore: work so far, before "Parser" branches from it');
    const sha = git(host.worktreePath!, 'rev-parse', 'HEAD');
    // Not a guest: a worktree and branch of its own, cut from that commit, which is its base.
    expect(part.hostId).toBeUndefined();
    expect(part.worktreePath).not.toBe(host.worktreePath);
    expect(part.branch).not.toBe(host.branch);
    expect(git(part.worktreePath!, 'rev-parse', 'HEAD')).toBe(sha);
    expect(part.ownWorktree).toMatchObject({ intoId: host.id, from: { branch: host.branch, sha } });
    // Its brief says so; it runs confined, never in Bypass.
    const start = w.agents.starts.find((s) => s.prompt.includes(PART))!;
    expect(start.prompt).toContain(`branch cut from \`${host.branch}\` at ${sha.slice(0, 7)}`);
    expect(start.options.directory).toBe(part.worktreePath);
    expect(start.options.permission).not.toBe('bypass');
    expect(w.results.delegate!.text).toContain('"worktree":"own"');
    // The view says where it stands.
    expect((await w.session(part.id)).part).toMatchObject({ state: 'awaiting-merge', from: { branch: host.branch, sha } });
  });

  it('runs alongside a writing guest in the caller’s worktree, which the caller keeps', async () => {
    const w = await world();
    let releaseGuest!: () => void;
    const guestHeld = new Promise<void>((r) => (releaseGuest = r));
    let partRan = false;
    w.scripts.guest = () => guestHeld;
    w.scripts.part = () => {
      partRan = true;
    };
    const leadSession = await w.lead([
      { project: 'app', brief: 'Restyle the inputs', role: 'design', title: 'Inputs' },
      { project: 'app', brief: 'Build the parser', role: 'build', title: 'Parser', worktree: 'own' },
    ]);
    expect(w.results.delegate!.isError).toBeFalsy();
    await until(() => partRan, 'the part ran while the guest was writing');
    const guest = (await w.sessions()).find((s) => s.hostId === leadSession.id)!;
    expect(guest.state).toBe('running');
    releaseGuest();
    await w.settle();
  });

  it('reports the branch and commit of its work to the caller', async () => {
    const w = await world();
    w.scripts.part = (turn) => commit(turn.options.directory, 'parser.ts', 'export {}\n');
    const leadSession = await w.lead([{ project: 'app', brief: 'Build the parser', role: 'build', title: 'Parser', worktree: 'own' }]);
    await w.settle();
    const part = await w.partOf(leadSession.id);
    const head = git(part.worktreePath!, 'rev-parse', 'HEAD');
    const told = w.agents.turns.filter((t) => t.text.includes('Your delegated session')).map((t) => t.text).join('\n');
    expect(told).toContain(`Its work is on \`${part.branch}\` at ${head.slice(0, 7)}`);
    expect(told).toContain('call merge_part with its id');
    expect(part.ownWorktree?.head).toBe(head);
  });

  describe('refusals carry a reason', () => {
    it.each([
      [{ role: 'review' }, /review or verify part reads your work where it is/],
      [{ role: undefined }, /task with a role/],
      [{ worktree: 'shared' }, /"own" or left out/],
    ])('%o', async (change, words) => {
      const w = await world();
      await w.lead([{ project: 'app', brief: 'Do the part', role: 'build', title: 'Part', worktree: 'own', ...change }]);
      expect(w.results.delegate).toMatchObject({ isError: true, text: expect.stringMatching(words) });
    });

    it('a part in another project already has a worktree of its own', async () => {
      const w = await world();
      await w.runtime.registerProject(makeRepo(), 'other');
      await w.lead([{ project: 'other', brief: 'Do the part', role: 'build', title: 'Part', worktree: 'own' }]);
      expect(w.results.delegate).toMatchObject({ isError: true, text: expect.stringMatching(/already works in a worktree of its own/) });
    });

    it('a plain-folder project has no worktrees', async () => {
      const w = await world();
      const plain = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-')));
      mkdirSync(join(plain, 'docs'));
      const notes = await w.runtime.registerProject(plain, 'notes');
      w.scripts.lead = async (turn) => {
        if (turn.text === 'go') w.results.delegate = await turn.options.tools.delegate({ tasks: [{ project: 'notes', brief: 'Write it', role: 'build', title: 'Notes', worktree: 'own' }] });
      };
      await w.runtime.start({ agent: 'claude', projectId: notes.id, prompt: 'go', permission: 'auto' });
      await until(() => w.results.delegate !== undefined, 'the answer');
      expect(w.results.delegate).toMatchObject({ isError: true, text: expect.stringMatching(/notes is a plain folder, not a git repository, so it has no worktrees/) });
    });

    it('the caller’s files cannot be committed: nothing is started', async () => {
      const w = await world();
      const hooks = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-hooks-')));
      writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
      git(w.project.folders[0]!.path, 'config', 'core.hooksPath', hooks);
      const leadSession = await w.lead([{ project: 'app', brief: 'Build the parser', role: 'build', title: 'Parser', worktree: 'own' }]);
      expect(w.results.delegate).toMatchObject({ isError: true, text: expect.stringMatching(/could not commit this session's changes/) });
      expect((await w.workspace.state()).links.filter((l) => l.parentId === leadSession.id)).toEqual([]);
    });
  });
});

describe('merge_part', () => {
  it('merges a finished part’s branch into the caller’s branch as a merge commit', async () => {
    const w = await world();
    w.scripts.part = (turn) => commit(turn.options.directory, 'parser.ts', 'export {}\n');
    const leadSession = await w.lead([{ project: 'app', brief: 'Build the parser', role: 'build', title: 'Parser', worktree: 'own' }]);
    await w.settle();
    const part = await w.partOf(leadSession.id);
    const told = await w.merge(leadSession.id, part.id);
    expect(told.isError).toBeFalsy();
    expect(told.text).toMatch(/^Merged "Parser"/);
    const host = await w.session(leadSession.id);
    expect(git(host.worktreePath!, 'log', '-1', '--format=%s %P')).toMatch(new RegExp(`^Merge branch '${part.branch}' `));
    expect(git(host.worktreePath!, 'show', 'HEAD:parser.ts')).toBe('export {}');
    expect((await w.session(part.id)).part?.state).toBe('merged');
    // Merged, nothing is unmerged any more: the clean-up may take it.
    expect(await unmergedCommits(host.worktreePath!, part.branch!, host.branch)).toBe(0);
  });

  it('a conflict leaves the caller’s worktree exactly as it was, is recorded, and is retried once a side changed', async () => {
    const w = await world();
    w.scripts.part = (turn) => commit(turn.options.directory, 'a.txt', 'part\n');
    const leadSession = await w.lead([{ project: 'app', brief: 'Change a', role: 'build', title: 'A', worktree: 'own' }], { dirty: false });
    await w.settle();
    const host = await w.session(leadSession.id);
    const part = await w.partOf(leadSession.id);
    commit(host.worktreePath!, 'a.txt', 'lead\n');
    writeFileSync(join(host.worktreePath!, 'scratch.txt'), 'not committed\n');
    const before = { head: git(host.worktreePath!, 'rev-parse', 'HEAD'), status: git(host.worktreePath!, 'status', '--porcelain'), a: git(host.worktreePath!, 'show', ':a.txt') };
    expect(await unmergedCommits(host.worktreePath!, part.branch!, host.branch)).toBe(1);

    const told = await w.merge(leadSession.id, part.id);
    expect(told.text).toMatch(/conflicts in `a.txt`. Nothing was changed/);
    expect({ head: git(host.worktreePath!, 'rev-parse', 'HEAD'), status: git(host.worktreePath!, 'status', '--porcelain'), a: git(host.worktreePath!, 'show', ':a.txt') }).toEqual(before);
    expect((await w.session(part.id)).part).toMatchObject({ state: 'conflict', files: ['a.txt'] });

    // Nothing changed on either side: it would conflict again.
    expect(await w.merge(leadSession.id, part.id)).toMatchObject({ isError: true, text: expect.stringMatching(/Nothing changed on either side/) });

    // The part brings the lead's branch in and resolves it; then the merge goes through.
    w.scripts.part = (turn) => {
      const dir = turn.options.directory;
      try {
        git(dir, 'merge', '-q', host.branch!);
      } catch {
        commit(dir, 'a.txt', 'both\n', 'resolve');
      }
    };
    await w.runtime.reply(part.id, `${PART}: bring the lead's branch in and resolve a.txt`);
    await w.settle();
    expect((await w.session(part.id)).part?.state).toBe('awaiting-merge');
    const again = await w.merge(leadSession.id, part.id);
    expect(again.text).toMatch(/^Merged "A"/);
    expect(git(host.worktreePath!, 'show', 'HEAD:a.txt')).toBe('both');
    expect((await w.session(part.id)).part?.state).toBe('merged');
  });

  it('never overwrites an ignored file in the caller’s worktree that the part started tracking: the merge is refused and the file is as it was', async () => {
    const w = await world();
    // The part starts tracking a path the caller keeps as an ignored local file.
    w.scripts.part = (turn) => {
      writeFileSync(join(turn.options.directory, 'local.cfg'), 'from the part\n');
      git(turn.options.directory, 'add', '-f', 'local.cfg');
      git(turn.options.directory, 'commit', '-q', '-m', 'track local.cfg');
    };
    const leadSession = await w.lead([{ project: 'app', brief: 'Track the config', role: 'build', title: 'Config', worktree: 'own' }], { dirty: false });
    await w.settle();
    const host = await w.session(leadSession.id);
    const part = await w.partOf(leadSession.id);
    const common = git(host.worktreePath!, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    mkdirSync(join(common, 'info'), { recursive: true });
    appendFileSync(join(common, 'info', 'exclude'), '\nlocal.cfg\n');
    writeFileSync(join(host.worktreePath!, 'local.cfg'), 'the caller’s own\n');
    // Ignored: git status does not list it, so neither the trial merge nor the overlap check can see it.
    expect(git(host.worktreePath!, 'status', '--porcelain')).toBe('');
    const head = git(host.worktreePath!, 'rev-parse', 'HEAD');

    const told = await w.merge(leadSession.id, part.id);
    expect(told.isError).toBe(true);
    expect(readFileSync(join(host.worktreePath!, 'local.cfg'), 'utf8')).toBe('the caller’s own\n');
    expect(git(host.worktreePath!, 'rev-parse', 'HEAD')).toBe(head);
    // Nothing is left half merged, and the part is still to be merged.
    expect(existsSync(join(git(host.worktreePath!, 'rev-parse', '--path-format=absolute', '--git-dir'), 'MERGE_HEAD'))).toBe(false);
    expect((await w.session(part.id)).part?.state).not.toBe('merged');
  });

  it('refuses while the part has uncommitted files, naming them, and for a session that is not such a part', async () => {
    const w = await world();
    w.scripts.part = (turn) => writeFileSync(join(turn.options.directory, 'loose.ts'), 'x\n');
    const leadSession = await w.lead([{ project: 'app', brief: 'Build it', role: 'build', title: 'Loose', worktree: 'own' }]);
    await w.settle();
    const part = await w.partOf(leadSession.id);
    expect(await w.merge(leadSession.id, part.id)).toMatchObject({ isError: true, text: expect.stringMatching(/has files it has not committed: `loose.ts`/) });
    expect(await w.merge(leadSession.id, leadSession.id)).toMatchObject({ isError: true, text: expect.stringMatching(/not started with a worktree of its own/) });
  });

  it('refuses while the part is working, and to a session that did not start it', async () => {
    const w = await world();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let started = false;
    w.scripts.part = () => ((started = true), held);
    const leadSession = await w.lead([{ project: 'app', brief: 'Build it', role: 'build', title: 'Busy', worktree: 'own' }]);
    await until(() => started, 'the part at work');
    await w.runtime.idle(leadSession.id);
    const part = await w.partOf(leadSession.id);
    expect(await w.merge(leadSession.id, part.id, { settle: false })).toMatchObject({ isError: true, text: expect.stringMatching(/"Busy" is still working/) });
    release();
    await w.settle();
    // Another session of the project has no say over it.
    let other: { text: string; isError?: boolean } | undefined;
    w.scripts.lead = async (turn) => {
      if (turn.text === 'meddle') other = await turn.options.tools.mergePart({ session: part.id });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'meddle', permission: 'auto' });
    await until(() => other !== undefined, 'the stranger’s answer');
    expect(other).toMatchObject({ isError: true, text: expect.stringMatching(/not a part you started/) });
  });
});
