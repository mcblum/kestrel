// What a project's read command said stands only while the tags and branches it could look at are as they were.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommandSource } from '@kestrel/release-lines';
import { repoGit } from './git.ts';
import { testRepo, versionsFor, type TestRepo } from './test-repo.ts';
import { VersionReads } from './version-reads.ts';
import { versionOfLine } from './versions.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));
const source: CommandSource = { from: 'commands', read: 'git describe --tags --abbrev=0', set: 'true', files: ['a.txt'] };

/** Reads whose command, refs and clock the test sets; each run waits for `go`. */
function reads() {
  const at = { refs: 'one', said: '1.0.0' as string | Error, runs: 0, now: 0, go: Promise.resolve() };
  const r = new VersionReads(async () => {
    at.runs += 1;
    const { said } = at;
    await at.go;
    if (said instanceof Error) throw said;
    return said;
  }, async () => at.refs, () => at.now);
  return { at, r, read: () => r.read('/repo', 'abc', source), peek: () => r.peek('/repo', 'abc', source) };
}

describe('VersionReads', () => {
  it('reads a commit once while nothing changes, and again when the tags or branches do, showing what it knew meanwhile', async () => {
    const { at, r, read, peek } = reads();
    expect(await peek()).toBeNull();
    await r.settled();
    expect([await peek(), await read(), at.runs]).toEqual([{ ok: true, value: '1.0.0' }, { ok: true, value: '1.0.0' }, 1]);
    Object.assign(at, { refs: 'two', said: '1.0.1' });
    expect(await peek()).toEqual({ ok: true, value: '1.0.0', reading: true });
    await r.settled();
    expect([await peek(), at.runs]).toEqual([{ ok: true, value: '1.0.1' }, 2]);
    Object.assign(at, { refs: 'three', said: '1.0.2' });
    expect(await read()).toEqual({ ok: true, value: '1.0.2' });
  });

  it('does not keep to a version read while the refs changed, though they change back', async () => {
    const { at, read, peek } = reads();
    let go = (): void => undefined;
    at.go = new Promise((done) => { go = done; });
    const first = read();
    await new Promise((next) => setImmediate(next));
    at.refs = 'two';
    go();
    expect(await first).toEqual({ ok: true, value: '1.0.0' });
    Object.assign(at, { refs: 'one', said: '1.0.1' });
    expect(await peek()).toEqual({ ok: true, value: '1.0.0', reading: true });
    expect(await read()).toEqual({ ok: true, value: '1.0.1' });
  });

  it('keeps a failure for a moment only', async () => {
    const { at, read } = reads();
    at.said = new Error('broke');
    expect([await read(), await read(), at.runs]).toEqual([{ ok: false, reason: 'broke' }, { ok: false, reason: 'broke' }, 1]);
    Object.assign(at, { now: 60_001, said: '1.0.0' });
    expect(await read()).toEqual({ ok: true, value: '1.0.0' });
  });
});

it('a line says the version of a tag added to a commit that was read already', async () => {
  const r = testRepo();
  repos.push(r);
  const sha = r.commit('one', { 'a.txt': '1' });
  r.git('tag', '1.0.0');
  r.pushTags('1.0.0');
  const versions = versionsFor(r);
  const says = () => versionOfLine(repoGit(r.clone), sha, 'main', source, null, versions.command(r.clone, source, 'peek'));
  await says();
  await versions.settled();
  expect(await says()).toEqual({ version: '1.0.0', problem: null, since: sha });
  r.git('-c', 'user.name=T', 'tag', '-a', '-m', 'next', '1.0.1');
  r.pushTags('1.0.1');
  expect(await says()).toMatchObject({ version: '1.0.0', reading: true });
  await versions.settled();
  expect(await says()).toEqual({ version: '1.0.1', problem: null, since: sha });
});
