import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REF_DIR_PART_BYTES_MAX, REF_PART_BYTES_MAX, refNameProblem } from './ref-name.ts';

// Names on both sides of each rule of `git check-ref-format --branch`.
const ACCEPTED = ['main', 'release/0.4', 'a./b', 'a/b/c', 'a@b', 'x/@', 'a/-b', 'x/HEAD', 'a.lockx', 'a{b}', 'é/ü', 'a#b', 'a!b', 'r'.repeat(REF_PART_BYTES_MAX), `x/${'é'.repeat(REF_PART_BYTES_MAX / 2)}`];
const REFUSED = ['a.', 'a/b.', '.a', 'a/.b', 'a..b', 'a@{b', 'a b', 'a\tb', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a//b', '/a', 'a/', '-a', 'HEAD', 'a.lock', 'a.lock/b', '.lock', 'a\x7fb', 'a\x01b', 'a/..', '..'];

describe('refNameProblem', () => {
  it('accepts what git accepts and refuses what it refuses, with a reason', () => {
    for (const name of ACCEPTED) assert.equal(refNameProblem(name), null, name);
    for (const name of REFUSED) assert.match(refNameProblem(name) ?? '', /./, JSON.stringify(name));
  });

  it('has no limit on the whole name, only on each part', () => {
    const name = `${'r'.repeat(200)}/${'s'.repeat(200)}/${'t'.repeat(200)}`;
    assert.equal(refNameProblem(name), null);
  });

  it('refuses a part longer than a file name can hold, saying it is the length', () => {
    const long = `release/${'r'.repeat(REF_PART_BYTES_MAX + 1)}`;
    assert.match(refNameProblem(long) ?? '', new RegExp(`${REF_PART_BYTES_MAX} bytes`));
    assert.match(refNameProblem(`${'d'.repeat(REF_DIR_PART_BYTES_MAX + 1)}/line`) ?? '', new RegExp(`${REF_DIR_PART_BYTES_MAX} bytes`));
    // Counted in UTF-8 bytes, as the file system counts them, not in characters.
    assert.match(refNameProblem('é'.repeat(REF_PART_BYTES_MAX / 2 + 1)) ?? '', /bytes/);
  });

  it('allows a directory part up to a whole file name, as git writes ".lock" only after the last part', () => {
    assert.equal(refNameProblem(`${'x'.repeat(251)}/line`), null);
    assert.equal(refNameProblem(`${'x'.repeat(REF_DIR_PART_BYTES_MAX)}/line`), null);
  });

  it('refuses an empty name', () => {
    assert.match(refNameProblem('') ?? '', /empty/);
  });

  it('agrees with `git check-ref-format --branch` on every name above', (t) => {
    let version: string;
    try { version = execFileSync('git', ['--version'], { encoding: 'utf8' }); } catch { t.skip('git is not installed'); return; }
    assert.match(version, /git version/);
    // Length is not git's syntax rule: check-ref-format takes a long part, and creating it then fails in the ref store.
    const syntax = [...ACCEPTED, ...REFUSED];
    for (const name of syntax) {
      let gitTakes = true;
      try { execFileSync('git', ['check-ref-format', '--branch', name], { stdio: 'ignore' }); } catch { gitTakes = false; }
      assert.equal(refNameProblem(name) === null, gitTakes, JSON.stringify(name));
    }
  });

  it('stops exactly where git can no longer create the branch in a files ref store', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'ref-name-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    try { git('init', '-q', '--ref-format=files'); } catch { t.skip('git cannot make a files ref store here'); return; }
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x');
    const creates = (name: string): boolean => { try { git('branch', name); return true; } catch { return false; } };
    const longest = `x/${'r'.repeat(REF_PART_BYTES_MAX)}`;
    const tooLong = `x/${'r'.repeat(REF_PART_BYTES_MAX + 1)}`;
    assert.equal(refNameProblem(longest), null);
    assert.equal(creates(longest), true);
    assert.ok(refNameProblem(tooLong));
    assert.equal(creates(tooLong), false);
    const longestDir = `${'d'.repeat(REF_DIR_PART_BYTES_MAX)}/line`;
    const tooLongDir = `${'e'.repeat(REF_DIR_PART_BYTES_MAX + 1)}/line`;
    assert.equal(refNameProblem(longestDir), null);
    assert.equal(creates(longestDir), true);
    assert.equal(creates(`${'x'.repeat(251)}/line`), true);
    assert.ok(refNameProblem(tooLongDir));
    assert.equal(creates(tooLongDir), false);
  });
});
