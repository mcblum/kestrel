// Clean-up never counts a saved artifact against a worktree (kestrel-artifacts.md, section 9): an untracked file whose
// bytes are a kept version is a copy; anything else not committed still counts.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeRepo } from '../test-repo.ts';
import type { ArtifactRecord } from '@kestrel/agent-contract/shared/artifacts';
import { dropCopies, savedCopiesOf, uncommittedInWorktree } from './copies.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const record = (id: string, texts: string[], removed = false): ArtifactRecord => ({
  v: 1, id, scope: { kind: 'account' }, createdAt: 1, fields: { name: [1, `${id}.md`], ...(removed ? { removed: [2, 2] } : {}) },
  versions: texts.map((t, n) => ({ id: `${id}-v${n}`, at: n + 1, size: Buffer.byteLength(t), mediaType: 'text/markdown', sha256: sha(t), chunks: 1, by: { kind: 'user' as const } })), dropped: [],
});

describe('artifact copies in a worktree', () => {
  it('sets apart an untracked copy of a kept version and counts everything else', async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'out'));
    writeFileSync(join(repo, 'out', 'report.md'), '# Report\n');
    writeFileSync(join(repo, 'scratch.txt'), 'not saved\n');
    writeFileSync(join(repo, 'a.txt'), '# Report\n'); // a tracked file changed to the same bytes still counts
    writeFileSync(join(repo, 'gone.md'), '# Removed\n');
    const saved = savedCopiesOf([record('r', ['# Old\n', '# Report\n']), record('x', ['# Removed\n'], true)]);
    const found = await uncommittedInWorktree(repo, saved);
    expect(found.copies).toEqual(['out/report.md']);
    expect(found.others).toBe(3);
    await dropCopies(repo, [...found.copies, '../outside.md'], saved);
    expect(existsSync(join(repo, 'out', 'report.md'))).toBe(false);
    expect(await uncommittedInWorktree(repo, saved)).toEqual({ others: 3, copies: [] });
  });

  it('keeps a copy that changed after it was found, puts it back and refuses', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'report.md'), '# Report\n');
    const saved = savedCopiesOf([record('r', ['# Report\n'])]);
    const found = await uncommittedInWorktree(repo, saved);
    expect(found.copies).toEqual(['report.md']);
    writeFileSync(join(repo, 'report.md'), '# Report, edited since\n');
    await expect(dropCopies(repo, found.copies, saved)).rejects.toThrow(/Kept the worktree: report.md changed/);
    expect(readFileSync(join(repo, 'report.md'), 'utf8')).toBe('# Report, edited since\n');
    // Nothing is left beside the worktree.
    expect(readdirSync(dirname(repo)).filter((n) => n.includes('-copies-'))).toEqual([]);
  });

  it('never deletes through a folder that became a link to somewhere outside', async () => {
    const repo = makeRepo();
    const outside = join(dirname(repo), `outside-${Date.now()}`);
    mkdirSync(outside);
    writeFileSync(join(outside, 'report.md'), '# Report\n');
    mkdirSync(join(repo, 'out'));
    writeFileSync(join(repo, 'out', 'report.md'), '# Report\n');
    const saved = savedCopiesOf([record('r', ['# Report\n'])]);
    const found = await uncommittedInWorktree(repo, saved);
    expect(found.copies).toEqual(['out/report.md']);
    rmSync(join(repo, 'out'), { recursive: true });
    symlinkSync(outside, join(repo, 'out'));
    await expect(dropCopies(repo, found.copies, saved)).rejects.toThrow(/Kept the worktree/);
    expect(readFileSync(join(outside, 'report.md'), 'utf8')).toBe('# Report\n');
  });

  it('never deletes a file reached through a folder swapped for a link after it was looked at, and says where it is', async () => {
    const repo = makeRepo();
    const outside = join(dirname(repo), `outside-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(outside);
    writeFileSync(join(outside, 'report.md'), '# Report\n');
    mkdirSync(join(repo, 'out'));
    writeFileSync(join(repo, 'out', 'report.md'), '# Report\n');
    const saved = savedCopiesOf([record('r', ['# Report\n'])]);
    const swap = () => {
      rmSync(join(repo, 'out'), { recursive: true });
      symlinkSync(outside, join(repo, 'out'));
    };
    const refused = await dropCopies(repo, ['out/report.md'], saved, { beforeMove: swap }).then(() => null, (e: Error) => e.message);
    expect(refused).toMatch(/Kept the worktree: out\/report.md changed/);
    // The file that arrived is not the one looked at: kept, not put back through the link, and named where it is.
    const at = /out\/report.md is at (.+?)\.$/.exec(refused!)?.[1];
    expect(at && readFileSync(at, 'utf8')).toBe('# Report\n');
  });

  it('puts a changed copy back without replacing a file made in its place meanwhile, and says where it is', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'report.md'), '# Report\n');
    const saved = savedCopiesOf([record('r', ['# Report\n'])]);
    const refused = await dropCopies(repo, ['report.md'], saved, {
      // Edited in place after it was looked at (the same file on disk), then a new file made at its name after the move.
      beforeMove: () => writeFileSync(join(repo, 'report.md'), '# Edited\n'),
      afterMove: () => writeFileSync(join(repo, 'report.md'), '# Made meanwhile\n'),
    }).then(() => null, (e: Error) => e.message);
    expect(readFileSync(join(repo, 'report.md'), 'utf8')).toBe('# Made meanwhile\n');
    const at = /report.md is at (.+?)\.$/.exec(refused!)?.[1];
    expect(at && readFileSync(at, 'utf8')).toBe('# Edited\n');
  });

  it('never unlinks by path when a folder changes while a changed copy is linked back, and keeps the copy aside', async () => {
    const repo = makeRepo();
    const outside = join(dirname(repo), `outside-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(outside);
    mkdirSync(join(repo, 'out'));
    writeFileSync(join(repo, 'out', 'report.md'), '# Report\n');
    const saved = savedCopiesOf([record('r', ['# Report\n'])]);
    const refused = await dropCopies(repo, ['out/report.md'], saved, {
      // Edited in place after it was looked at, so it is no longer a copy and is linked back.
      beforeMove: () => writeFileSync(join(repo, 'out', 'report.md'), '# Edited\n'),
      // The folder swapped for a link to a folder outside, holding a file of its own at that name, after the link back.
      afterLink: () => {
        renameSync(join(repo, 'out'), join(repo, 'out-before'));
        writeFileSync(join(outside, 'report.md'), '# Not ours\n');
        symlinkSync(outside, join(repo, 'out'));
      },
    }).then(() => null, (e: Error) => e.message);
    expect(refused).toMatch(/Kept the worktree: out\/report.md changed/);
    expect(refused).toMatch(/left as it is/);
    // Nothing deleted: the file outside, the name linked back, and the copy aside all still there.
    expect(readFileSync(join(outside, 'report.md'), 'utf8')).toBe('# Not ours\n');
    expect(existsSync(join(repo, 'out-before', 'report.md'))).toBe(true);
    const at = /out\/report.md is at (.+?), and/.exec(refused!)?.[1];
    expect(at && existsSync(at)).toBe(true);
  });

  it('counts every file when nothing is saved', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'new.md'), '# New\n');
    expect(await uncommittedInWorktree(repo, savedCopiesOf([]))).toEqual({ others: 1, copies: [] });
  });
});
