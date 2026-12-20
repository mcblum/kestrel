// `merge_part` for a part on another computer, and the merge tried in a throwaway worktree for git older than 2.38
// (shared/own-worktree.ts), against real repositories: a bare `origin` on disk stands in for the host, a clone for the
// computer the part ran on, and the caller's own clone for this one. No network.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { NO_ELSEWHERE, unknownSession, type ElsewhereRecord } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import { gitTooOld, notAPart, partOfAnother, partNotOnOrigin, partNotReported, partWorking, type PartElsewhere } from '@kestrel/agent-contract/shared/own-worktree';
import type { Session, SessionState } from '@kestrel/agent-contract/model';
import { OwnWorktreeParts, type PartsDeps } from './parts.ts';
import { trialMerge, tryMergeInWorktree } from './merge.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', `change ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

/** `origin`, the caller's clone on its branch `lead` (pushed), and the other computer's clone with the part's branch cut from it. */
function repos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-part-elsewhere-')));
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = (name: string) => {
    const dir = join(root, name);
    git(root, 'clone', '-q', origin, dir);
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    git(dir, 'config', 'commit.gpgsign', 'false');
    return dir;
  };
  const here = clone('here');
  commit(here, 'a.txt', 'one\n');
  git(here, 'push', '-q', 'origin', 'main');
  git(here, 'checkout', '-q', '-b', 'lead');
  const from = commit(here, 'lead.txt', 'lead\n');
  git(here, 'push', '-q', 'origin', 'lead');
  const there = clone('there');
  git(there, 'checkout', '-q', '-b', 'kestrel/parser', from);
  return { root, origin, here, there, from };
}

const ID = 'part-1';
const MACHINE = { id: 'mini', name: 'Mac mini' };

/** The parts service over a lead session in `here` and its child on Mac mini, with what its record holds. */
function parts(r: ReturnType<typeof repos>, part: Partial<PartElsewhere>, state: SessionState = 'done', trial?: PartsDeps['trial']) {
  const lead = { id: 'lead', title: 'Lead', state: 'done', worktreePath: r.here, branch: 'lead', worktreeDiscarded: false } as unknown as Session;
  let record: ElsewhereRecord = { ...NO_ELSEWHERE, children: [{ childId: ID, parentId: 'lead', machine: MACHINE, title: 'Parser', project: 'app', startedAt: 1, part: { intoId: 'lead', from: { branch: 'lead', sha: r.from }, ...part } }] };
  const scratch = join(r.root, 'scratch');
  const service = new OwnWorktreeParts({
    sessions: async () => [lead],
    relations: async () => ({ links: [{ id: 'elsewhere|child|part-1', parentId: 'lead', childId: ID, kind: 'delegate' }], workstreams: [] }),
    working: () => false,
    writerIn: () => null,
    worktreeOwnerOf: (id) => id,
    setOwnWorktree: async () => { throw new Error('a part elsewhere has no session row here'); },
    elsewhere: async () => record,
    setPartElsewhere: async (childId, next) => { record = { ...record, children: record.children.map((c) => (c.childId === childId ? { ...c, part: next } : c)) }; },
    // The account's view: a part of the workstream that another session started, on another computer.
    accountSession: async (id) => (id === 'other-part' ? { title: 'Lexer', machine: 'Build box', starter: { id: 'member', title: 'Member' } } : id === 'lone' ? { title: 'Lone', machine: 'Build box', starter: null } : null),
    headState: async () => state,
    scratch: () => scratch,
    ...(trial ? { trial } : {}),
    now: () => 7,
  });
  return { service, record: () => record.children[0]!.part!, scratch };
}

const untouched = (dir: string) => ({ head: git(dir, 'rev-parse', 'HEAD'), status: git(dir, 'status', '--porcelain') });

describe('merge_part for a part on another computer', () => {
  it('fetches its branch from origin at the reported commit and merges it, as a merge commit', async () => {
    const r = repos();
    const head = commit(r.there, 'parser.txt', 'parsed\n');
    git(r.there, 'push', '-q', 'origin', 'kestrel/parser');
    const p = parts(r, { branch: 'kestrel/parser', head, pushed: true });
    const told = await p.service.merge('lead', ID);
    expect(told).toMatch(/^Merged "Parser" \(`kestrel\/parser` at [0-9a-f]{7}\) into `lead`/);
    expect(git(r.here, 'show', 'HEAD:parser.txt')).toBe('parsed');
    expect(git(r.here, 'log', '-1', '--format=%P').split(' ')).toContain(head);
    expect(p.record()).toMatchObject({ branch: 'kestrel/parser', pushed: true, merge: { status: 'merged', head, at: 7 } });
  });

  it('a conflict leaves the caller’s worktree exactly as it was and is recorded', async () => {
    const r = repos();
    const head = commit(r.there, 'lead.txt', 'theirs\n');
    git(r.there, 'push', '-q', 'origin', 'kestrel/parser');
    commit(r.here, 'lead.txt', 'ours\n');
    writeFileSync(join(r.here, 'scratch-note.txt'), 'uncommitted, elsewhere\n');
    const before = untouched(r.here);
    const p = parts(r, { branch: 'kestrel/parser', head, pushed: true });
    expect(await p.service.merge('lead', ID)).toMatch(/conflicts in `lead\.txt`\. Nothing was changed/);
    expect(untouched(r.here)).toEqual(before);
    expect(p.record().merge).toMatchObject({ status: 'conflict', head, files: ['lead.txt'] });
  });

  it('refuses, saying what to do, while its branch or its commit is not on origin', async () => {
    const r = repos();
    const head = commit(r.there, 'parser.txt', 'parsed\n');
    const before = untouched(r.here);
    // Never pushed at all.
    await expect(parts(r, { branch: 'kestrel/parser', head, pushed: false }).service.merge('lead', ID)).rejects.toThrow(partNotOnOrigin('Parser', 'kestrel/parser', head, 'Mac mini'));
    // Pushed once, then a later commit that was not.
    git(r.there, 'push', '-q', 'origin', 'kestrel/parser');
    const later = commit(r.there, 'parser.txt', 'more\n');
    await expect(parts(r, { branch: 'kestrel/parser', head: later, pushed: false }).service.merge('lead', ID)).rejects.toThrow(partNotOnOrigin('Parser', 'kestrel/parser', later, 'Mac mini'));
    expect(untouched(r.here)).toEqual(before);
  });

  it('refuses while it works there, and before its report named a branch', async () => {
    const r = repos();
    await expect(parts(r, {}, 'running').service.merge('lead', ID)).rejects.toThrow(partWorking('Parser'));
    await expect(parts(r, {}, 'done').service.merge('lead', ID)).rejects.toThrow(partNotReported('Parser', 'Mac mini'));
  });

  it('names who merges a part another session started on another computer, and says an unknown id may not be published yet', async () => {
    const r = repos();
    const p = parts(r, {});
    const before = untouched(r.here);
    await expect(p.service.merge('lead', 'other-part')).rejects.toThrow(partOfAnother('Lexer', 'Build box', 'Member', 'member'));
    await expect(p.service.merge('lead', 'lone')).rejects.toThrow(notAPart('Lone', 'lone'));
    await expect(p.service.merge('lead', 'nobody')).rejects.toThrow(unknownSession('nobody'));
    expect(unknownSession('nobody')).toMatch(/not published it here yet, or in a project kept off Kestrel Connect/);
    expect(untouched(r.here)).toEqual(before);
  });

  it('merges the same way when git is older than 2.38 (the throwaway worktree)', async () => {
    const r = repos();
    const head = commit(r.there, 'parser.txt', 'parsed\n');
    git(r.there, 'push', '-q', 'origin', 'kestrel/parser');
    const p = parts(r, { branch: 'kestrel/parser', head, pushed: true }, 'done', (worktree, into, part, scratch) => trialMerge('worktree', worktree, into, part, scratch));
    expect(await p.service.merge('lead', ID)).toMatch(/^Merged "Parser"/);
    expect(git(r.here, 'show', 'HEAD:parser.txt')).toBe('parsed');
    expect(git(r.here, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });
});

describe('the merge tried in a throwaway worktree (git older than 2.38)', () => {
  /** The caller's repository with `ours` and `theirs` branched from one commit. */
  function branches(conflict: boolean) {
    const r = repos();
    const base = git(r.here, 'rev-parse', 'HEAD');
    const ours = commit(r.here, conflict ? 'lead.txt' : 'ours.txt', 'ours\n');
    git(r.here, 'checkout', '-q', '-b', 'theirs', base);
    const theirs = commit(r.here, conflict ? 'lead.txt' : 'theirs.txt', 'theirs\n');
    git(r.here, 'checkout', '-q', 'lead');
    return { ...r, ours, theirs, scratch: join(r.root, 'scratch') };
  }
  const left = (r: { here: string; scratch: string }) => ({ worktrees: git(r.here, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, scratch: existsSync(r.scratch) ? readdirSync(r.scratch) : [] });

  it('says a clean merge is clean, and removes the throwaway worktree', async () => {
    const r = branches(false);
    const before = untouched(r.here);
    expect(await tryMergeInWorktree(r.here, r.ours, r.theirs, r.scratch)).toEqual({ clean: true });
    expect(left(r)).toEqual({ worktrees: 1, scratch: [] });
    expect(untouched(r.here)).toEqual(before);
  });

  it('names the conflicting files, leaves the caller’s worktree untouched, and removes the throwaway worktree', async () => {
    const r = branches(true);
    const before = untouched(r.here);
    expect(await tryMergeInWorktree(r.here, r.ours, r.theirs, r.scratch)).toEqual({ clean: false, files: ['lead.txt'] });
    expect(left(r)).toEqual({ worktrees: 1, scratch: [] });
    expect(untouched(r.here)).toEqual(before);
  });

  it('removes the throwaway worktree when git fails too', async () => {
    const r = branches(false);
    await expect(tryMergeInWorktree(r.here, r.ours, 'f'.repeat(40), r.scratch)).rejects.toThrow(/could not test the merge/);
    expect(left(r)).toEqual({ worktrees: 1, scratch: [] });
  });

  it('git too old even for that is refused with the reason, and nothing is made', async () => {
    const r = branches(false);
    await expect(trialMerge('too-old', r.here, r.ours, r.theirs, r.scratch, '2.16.0')).rejects.toThrow(gitTooOld('2.16.0'));
    expect(left(r)).toEqual({ worktrees: 1, scratch: [] });
  });

  it('the fast way and the fallback agree', async () => {
    for (const conflict of [false, true]) {
      const r = branches(conflict);
      const fast = await trialMerge('merge-tree', r.here, r.ours, r.theirs, r.scratch);
      const slow = await trialMerge('worktree', r.here, r.ours, r.theirs, r.scratch);
      expect(slow).toEqual(fast);
    }
  });
});
