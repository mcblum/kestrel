import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readReleaseLineConfig, releaseLineConfigProblem, type ReleaseLineConfig } from './config.ts';

const fileConfig: ReleaseLineConfig = {
  enabled: true,
  branchPattern: 'stable/{major}.{minor}',
  developBranch: '',
  version: { from: 'file', path: 'tools/app/package.json', field: 'version' },
  prerelease: 'beta',
  notes: { path: 'notes/{major}.{minor}.0.md', newFileFor: 'minor' },
};

const tagConfig: ReleaseLineConfig = {
  enabled: true,
  branchPattern: 'maint-{major}-{minor}',
  developBranch: 'develop',
  version: { from: 'tag', pattern: 'v{version}' },
  prerelease: '',
  notes: null,
};

const without = (key: string, over: Record<string, unknown> = {}) => {
  const { [key]: _gone, ...rest } = { ...fileConfig, ...over } as Record<string, unknown>;
  return rest;
};

describe('releaseLineConfigProblem', () => {
  it('takes a file-based and a tag-based configuration', () => {
    assert.equal(releaseLineConfigProblem(fileConfig), null);
    assert.equal(releaseLineConfigProblem(tagConfig), null);
    assert.equal(releaseLineConfigProblem({ ...fileConfig, version: { from: 'file', path: 'Cargo.json', field: 'package.meta.version' } }), null);
  });

  it('refuses a value that is not the shape, saying what to send', () => {
    assert.match(releaseLineConfigProblem(null) ?? '', /object/);
    assert.match(releaseLineConfigProblem([]) ?? '', /object/);
    assert.match(releaseLineConfigProblem(without('enabled')) ?? '', /enabled/);
    assert.match(releaseLineConfigProblem(without('branchPattern')) ?? '', /branchPattern/);
    assert.match(releaseLineConfigProblem(without('developBranch')) ?? '', /developBranch/);
    assert.match(releaseLineConfigProblem(without('version')) ?? '', /version/);
    assert.match(releaseLineConfigProblem(without('prerelease')) ?? '', /prerelease/);
    assert.match(releaseLineConfigProblem(without('notes')) ?? '', /notes/);
    assert.match(releaseLineConfigProblem({ ...fileConfig, version: { from: 'svn' } }) ?? '', /"file", "commands" or "tag"/);
    assert.match(releaseLineConfigProblem({ ...fileConfig, notes: { path: 'x.md', newFileFor: 'sometimes' } }) ?? '', /every.*minor.*none/);
  });

  it('refuses a bad branch pattern or develop branch with the pattern rule', () => {
    assert.match(releaseLineConfigProblem({ ...fileConfig, branchPattern: 'release/{major}' }) ?? '', /\{minor\}/);
    assert.match(releaseLineConfigProblem({ ...fileConfig, developBranch: 'my branch' }) ?? '', /git refuses/);
    assert.ok(releaseLineConfigProblem({ ...fileConfig, developBranch: 'dev.lock/x' }));
  });

  it('refuses a develop branch that is itself a release line', () => {
    assert.match(releaseLineConfigProblem({ ...fileConfig, developBranch: 'stable/1.2' }) ?? '', /release line/);
  });

  it('refuses a version file outside the repository or a field that is not a dotted key', () => {
    for (const path of ['/etc/package.json', '../package.json', 'a/../../b.json', 'a//b.json', 'a\\b.json', 'C:/x.json', './package.json', 'dir/', '']) {
      assert.ok(releaseLineConfigProblem({ ...fileConfig, version: { from: 'file', path, field: 'version' } }), path);
    }
    for (const field of ['', '.version', 'version.', 'a..b', 'a\nb']) {
      assert.ok(releaseLineConfigProblem({ ...fileConfig, version: { from: 'file', path: 'package.json', field } }), JSON.stringify(field));
    }
  });

  it('refuses a tag pattern too long for the longest version a cut can propose with the label', () => {
    const pattern = `${'t'.repeat(150)}-{version}`;
    assert.equal(releaseLineConfigProblem({ ...tagConfig, version: { from: 'tag', pattern } }), null);
    assert.match(releaseLineConfigProblem({ ...tagConfig, prerelease: 'a'.repeat(40), version: { from: 'tag', pattern } }) ?? '', /250 bytes/);
  });

  it('refuses a bad tag pattern', () => {
    assert.match(releaseLineConfigProblem({ ...tagConfig, version: { from: 'tag', pattern: 'release' } }) ?? '', /\{version\}/);
  });

  it('takes a prerelease label semver allows and refuses others', () => {
    assert.equal(releaseLineConfigProblem({ ...fileConfig, prerelease: 'rc-x' }), null);
    for (const bad of ['4', 'beta.1', 'be ta', 'b_eta', 'a'.repeat(41)]) assert.match(releaseLineConfigProblem({ ...fileConfig, prerelease: bad }) ?? '', /label/, bad);
  });

  it('allows only {version} {major} {minor} in the notes path', () => {
    assert.equal(releaseLineConfigProblem({ ...fileConfig, notes: { path: 'docs/{version}.md', newFileFor: 'every' } }), null);
    assert.match(releaseLineConfigProblem({ ...fileConfig, notes: { path: 'docs/{patch}.md', newFileFor: 'every' } }) ?? '', /\{patch\}/);
    assert.ok(releaseLineConfigProblem({ ...fileConfig, notes: { path: '../{version}.md', newFileFor: 'every' } }));
  });
});

describe('readReleaseLineConfig', () => {
  it('trims text, drops fields it does not know, and returns a new object', () => {
    const sent = { ...fileConfig, branchPattern: ' stable/{major}.{minor} ', developBranch: ' main ', prerelease: ' beta ', added: 'by a newer Kestrel', version: { ...fileConfig.version, extra: 1 } };
    const r = readReleaseLineConfig(sent);
    assert.ok(r.ok);
    assert.deepEqual(r.value, { ...fileConfig, developBranch: 'main' });
    assert.notEqual(r.value.version, sent.version);
  });

  it('reads stored settings whose patterns are too long to save now, so their existing refs can still be found', () => {
    const branchPattern = `r${'é'.repeat(110)}/{major}.{minor}`;
    const stored = { ...tagConfig, branchPattern, version: { from: 'tag', pattern: `v${'é'.repeat(102)}{version}` } };
    const r = readReleaseLineConfig(stored);
    assert.ok(r.ok, r.ok ? '' : r.reason);
    assert.deepEqual(r.value, stored);
    assert.match(releaseLineConfigProblem(stored) ?? '', /backport/);
    assert.match(releaseLineConfigProblem({ ...stored, branchPattern: tagConfig.branchPattern }) ?? '', /longest version/);
    // The tag pattern fits without a label, and only the label's longest prerelease is too long to save.
    const labelled = { ...tagConfig, prerelease: 'a'.repeat(40), version: { from: 'tag', pattern: `${'t'.repeat(150)}-{version}` } };
    assert.ok(readReleaseLineConfig(labelled).ok);
    assert.match(releaseLineConfigProblem(labelled) ?? '', /250 bytes/);
  });

  it('refuses with the same reason as releaseLineConfigProblem', () => {
    const bad = { ...fileConfig, prerelease: '4' };
    const r = readReleaseLineConfig(bad);
    assert.ok(!r.ok);
    assert.equal(r.reason, releaseLineConfigProblem(bad));
  });
});
