import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { backportBranch } from './backport.ts';
import { refNameProblem } from './ref-name.ts';
import { branchPatternProblem, lineBranch, listLines, matchBranch, matchTag, newestTagFor, tagFor, tagPatternProblem } from './pattern.ts';

describe('branchPatternProblem', () => {
  it('takes patterns with {major} and {minor} once each and a separator between them', () => {
    for (const ok of ['release/{major}.{minor}', 'stable-{major}-{minor}', 'v{major}.{minor}.x', '{minor}/{major}/maint']) assert.equal(branchPatternProblem(ok), null, ok);
  });

  it('refuses the rest, saying why', () => {
    assert.match(branchPatternProblem('') ?? '', /Enter a branch pattern/);
    assert.match(branchPatternProblem('release/{major}') ?? '', /\{minor\}/);
    assert.match(branchPatternProblem('release/{minor}') ?? '', /\{major\}/);
    assert.match(branchPatternProblem('release/{major}.{minor}.{major}') ?? '', /once/);
    assert.match(branchPatternProblem('release/{major}{minor}') ?? '', /between/);
    assert.match(branchPatternProblem('release/{version}') ?? '', /\{version\}/);
    assert.match(branchPatternProblem('release/{major}.{minor}/{patch}') ?? '', /\{patch\}/);
    assert.match(branchPatternProblem('release/{major}.{minor}{') ?? '', /brace/);
    assert.match(branchPatternProblem('rel ease/{major}.{minor}') ?? '', /git accepts/);
    assert.match(branchPatternProblem('release/{major}..{minor}') ?? '', /git accepts/);
    // git refuses ".lock" at the end of any part, and a part starting with ".", not only the whole name's.
    assert.match(branchPatternProblem('stable.lock/{major}.{minor}') ?? '', /git accepts/);
    assert.match(branchPatternProblem('stable/.{major}.{minor}') ?? '', /git accepts/);
    assert.match(branchPatternProblem(`${'r'.repeat(200)}/{major}.{minor}`) ?? '', /at most/);
    // A part is measured in the bytes git's ref store holds, which a pattern of 200 characters can exceed.
    assert.match(branchPatternProblem(`r${'é'.repeat(130)}/{major}.{minor}`) ?? '', /at most 255 bytes/);
    assert.equal(branchPatternProblem(`${'r'.repeat(180)}/{major}.{minor}`), null);
  });

  it('refuses a digit right beside a placeholder, where numbers could run together', () => {
    assert.match(branchPatternProblem('release1{major}.{minor}') ?? '', /digit/);
    assert.match(branchPatternProblem('release/{major}.0{minor}') ?? '', /digit/);
    assert.equal(branchPatternProblem('release2/{major}.{minor}'), null);
  });

  it('refuses a pattern that is only placeholders and separators, which would match ordinary branches', () => {
    assert.match(branchPatternProblem('{major}.{minor}') ?? '', /fixed text/);
  });
});

describe('matching branches', () => {
  it('reads the numbers of a line branch and refuses look-alikes', () => {
    const p = 'release/{major}.{minor}';
    assert.deepEqual(matchBranch(p, 'release/0.4'), { major: 0, minor: 4 });
    assert.deepEqual(matchBranch(p, 'release/12.30'), { major: 12, minor: 30 });
    for (const no of ['release/0.4.1', 'release/0.4-hotfix', 'release/04.1', 'release/a.4', 'release/0.', 'xrelease/0.4', 'release/0x4', 'origin/release/0.4', 'release/0.4/x', 'release/1e3.4', 'release/9007199254740993.0']) {
      assert.equal(matchBranch(p, no), null, no);
    }
  });

  it('treats the fixed text of the pattern literally, never as a regular expression', () => {
    assert.deepEqual(matchBranch('v{major}.{minor}.x', 'v1.2.x'), { major: 1, minor: 2 });
    assert.equal(matchBranch('v{major}.{minor}.x', 'v1a2bx'), null);
  });

  it('reads patterns with minor before major', () => {
    assert.deepEqual(matchBranch('{minor}/{major}/maint', '3/1/maint'), { major: 1, minor: 3 });
  });

  it('returns null for a pattern it would refuse', () => {
    assert.equal(matchBranch('release/{major}', 'release/1'), null);
  });

  it('names the branch of a line', () => {
    assert.equal(lineBranch('release/{major}.{minor}', { major: 0, minor: 4 }), 'release/0.4');
    assert.equal(lineBranch('{minor}/{major}/maint', { major: 1, minor: 3 }), '3/1/maint');
  });

  it('lists the lines among branches, newest first, without duplicates', () => {
    const lines = listLines('release/{major}.{minor}', ['main', 'release/0.4', 'release/0.10', 'release/0.9', 'release/1.0', 'feature/x', 'release/0.4']);
    assert.deepEqual(lines.map(l => l.branch), ['release/1.0', 'release/0.10', 'release/0.9', 'release/0.4']);
    assert.deepEqual(lines[0], { branch: 'release/1.0', major: 1, minor: 0 });
  });
});

describe('tag patterns', () => {
  it('takes {version} once and nothing else', () => {
    assert.equal(tagPatternProblem('v{version}'), null);
    assert.equal(tagPatternProblem('{version}'), null);
    assert.equal(tagPatternProblem('app-{version}-final'), null);
    assert.match(tagPatternProblem('v') ?? '', /\{version\}/);
    assert.match(tagPatternProblem('v{version}{version}') ?? '', /once/);
    assert.match(tagPatternProblem('v{major}') ?? '', /\{major\}/);
    assert.match(tagPatternProblem('v {version}') ?? '', /git accepts/);
    assert.match(tagPatternProblem('x.lock/v{version}') ?? '', /git accepts/);
  });

  it('reads a version from a tag and writes a tag for a version', () => {
    const v = matchTag('v{version}', 'v0.4.9');
    assert.ok(v);
    assert.equal(tagFor('v{version}', v), 'v0.4.9');
    assert.equal(matchTag('v{version}', '0.4.9'), null);
    assert.equal(matchTag('v{version}', 'v0.4'), null);
    assert.ok(matchTag('v{version}', 'v1.0.0-rc.1'));
  });

  it('finds the newest tag of a line', () => {
    const tags = ['v0.4.1', 'v0.4.10', 'v0.4.9', 'v0.5.0-beta.1', 'v0.4.11-rc.1', 'junk', 'v0.3.20'];
    assert.deepEqual(newestTagFor('v{version}', tags, { major: 0, minor: 4 }), { tag: 'v0.4.11-rc.1', version: '0.4.11-rc.1' });
    assert.deepEqual(newestTagFor('v{version}', tags, { major: 0, minor: 4 }, { releasesOnly: true }), { tag: 'v0.4.10', version: '0.4.10' });
    assert.equal(newestTagFor('v{version}', tags, { major: 2, minor: 0 }), null);
  });
});

describe('names at the largest numbers a pattern can be filled with', () => {
  const MAX = Number.MAX_SAFE_INTEGER;

  it('refuses a branch pattern whose line 0.0 fits but a later line would not', () => {
    // Line 9.10 makes a 251-byte last part; the pattern must not be saved.
    const pattern = `r${'é'.repeat(123)}{major}.{minor}`;
    assert.match(branchPatternProblem(pattern) ?? '', /large line numbers/);
    assert.match(branchPatternProblem(pattern) ?? '', /250 bytes/);
  });

  it('refuses a branch pattern whose lines could never be backported to', () => {
    const pattern = `r${'é'.repeat(70)}/${'é'.repeat(70)}/{major}.{minor}`;
    assert.equal(refNameProblem(`r${'é'.repeat(70)}/${'é'.repeat(70)}/0.0`), null);
    assert.match(branchPatternProblem(pattern) ?? '', /backport/);
  });

  it('can name and backport to every line of an accepted pattern, with any request number', () => {
    const pattern = `${'r'.repeat(180)}/{major}.{minor}`;
    assert.equal(branchPatternProblem(pattern), null);
    const branch = lineBranch(pattern, { major: MAX, minor: MAX });
    assert.equal(refNameProblem(branch), null);
    assert.equal(refNameProblem(backportBranch(MAX, branch)), null);
  });

  it('refuses a tag pattern whose sample fits but the longest version it can be given would not', () => {
    const pattern = `r${'é'.repeat(110)}-{version}`;
    assert.match(tagPatternProblem(pattern) ?? '', /250 bytes/);
    // With a prerelease label, the longest proposed version carries it too.
    const fits = `${'t'.repeat(150)}-{version}`;
    assert.equal(tagPatternProblem(fits), null);
    assert.match(tagPatternProblem(fits, 'a'.repeat(40)) ?? '', /250 bytes/);
  });

  it('refuses to name a tag git cannot store, saying why', () => {
    const long = { major: 1, minor: 0, patch: 1, prerelease: [], build: ['a'.repeat(250)] };
    assert.throws(() => tagFor('v{version}', long), /250 bytes/);
  });
});

describe('reading existing refs under a pattern too long to save', () => {
  it('still finds a release branch whose actual name fits, and names and backports to it', () => {
    const pattern = `r${'é'.repeat(110)}/{major}.{minor}`;
    const branch = `r${'é'.repeat(110)}/1.0`;
    assert.match(branchPatternProblem(pattern) ?? '', /backport/);
    assert.deepEqual(matchBranch(pattern, branch), { major: 1, minor: 0 });
    assert.deepEqual(listLines(pattern, [branch, 'main']), [{ branch, major: 1, minor: 0 }]);
    assert.equal(lineBranch(pattern, { major: 1, minor: 0 }), branch);
    assert.equal(refNameProblem(backportBranch(12, branch)), null);
  });

  it('still reads a version tag whose actual name fits, and names it', () => {
    const pattern = `v${'é'.repeat(102)}{version}`;
    const tag = `v${'é'.repeat(102)}1.0.0`;
    assert.match(tagPatternProblem(pattern) ?? '', /longest version/);
    assert.deepEqual(matchTag(pattern, tag), { major: 1, minor: 0, patch: 0, prerelease: [], build: [] });
    assert.deepEqual(newestTagFor(pattern, [tag], { major: 1, minor: 0 }), { tag, version: '1.0.0' });
    assert.equal(tagFor(pattern, { major: 1, minor: 0, patch: 0, prerelease: [], build: [] }), tag);
  });
});
