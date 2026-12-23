import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isFirstFormatConfig, readReleaseLineConfig, releaseLineConfigProblem, type ReleaseLineConfig, type VersionSource } from './config.ts';
import { formatOfSource, presetOf, sourceFieldProblem, VERSION_PRESETS } from './sources.ts';

const config = (version: unknown, over: Record<string, unknown> = {}) => ({ enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version, prerelease: '', notes: null, ...over });
const commands = { from: 'commands', read: './v get', set: './v set', files: ['Cargo.toml', 'Cargo.lock'] };

describe('version sources', () => {
  it('reads every preset back as itself, through JSON', () => {
    for (const p of VERSION_PRESETS) {
      const source = { from: 'file' as const, path: p.path || 'conf/app.txt', field: p.field, ...(p.format === 'json' ? {} : { format: p.format }) };
      const read = readReleaseLineConfig(JSON.parse(JSON.stringify(config(source))));
      assert.ok(read.ok, `${p.id}: ${read.ok ? '' : read.reason}`);
      assert.deepEqual(read.value.version, source, p.id);
      assert.equal(presetOf(source).id, p.id);
    }
  });

  it('keeps a JSON file in the shape first stored, whichever way it is sent', () => {
    const read = readReleaseLineConfig(config({ from: 'file', path: 'package.json', field: 'version', format: 'json' }));
    assert.ok(read.ok);
    assert.deepEqual(read.value.version, { from: 'file', path: 'package.json', field: 'version' });
    assert.equal(formatOfSource(read.value.version as { from: 'file'; path: string; field: string }), 'json');
  });

  it('reads commands with their files, trimmed and each once', () => {
    const read = readReleaseLineConfig(config({ ...commands, files: [' Cargo.toml', 'Cargo.lock', 'Cargo.toml', ''] }));
    assert.ok(read.ok);
    assert.deepEqual(read.value.version, commands);
  });

  it('refuses commands it could not run or check', () => {
    const problem = (over: Record<string, unknown>) => releaseLineConfigProblem(config({ ...commands, ...over })) ?? '';
    assert.match(problem({ read: '' }), /Enter the read command/);
    assert.match(problem({ set: undefined }), /Enter the set command/);
    assert.match(problem({ set: 'a\nb' }), /one line/);
    assert.match(problem({ files: [] }), /List the files/);
    assert.match(problem({ files: ['../x'] }), /inside the repository/);
    assert.match(problem({ files: 'Cargo.toml' }), /list of files/);
    assert.match(releaseLineConfigProblem(config({ from: 'file', path: 'x', field: 'y', format: 'ini' })) ?? '', /one of/);
  });

  it('holds the place in the file to the format', () => {
    assert.equal(sourceFieldProblem('text', ''), null);
    assert.ok(sourceFieldProblem('text', 'version'));
    assert.ok(sourceFieldProblem('pattern', 'version'));
    assert.ok(sourceFieldProblem('pattern', '{version}'));
    assert.ok(sourceFieldProblem('pattern', '{version} {version}'));
    assert.equal(sourceFieldProblem('properties', 'app.version'), null);
    assert.ok(sourceFieldProblem('properties', 'a=b'));
    assert.ok(sourceFieldProblem('xcode', 'A B'));
    assert.ok(sourceFieldProblem('toml', 'a..b'));
    assert.ok(sourceFieldProblem('yaml', ''));
  });
});

describe('what an older Kestrel can read', () => {
  it('is a JSON file or tags on numbered lines, and nothing added since', () => {
    const of = (version: VersionSource, over: Partial<ReleaseLineConfig> = {}) => isFirstFormatConfig(config(version, over) as ReleaseLineConfig);
    assert.equal(of({ from: 'file', path: 'package.json', field: 'version' }), true);
    assert.equal(of({ from: 'tag', pattern: 'v{version}' }), true);
    assert.equal(of({ from: 'tag', pattern: 'v{version}' }, { branchPattern: 'stable' }), false);
    assert.equal(of({ from: 'file', path: 'VERSION', field: '', format: 'text' }), false);
    assert.equal(of(commands as VersionSource), false);
  });

  it('refuses one branch as both the release and the develop branch', () => {
    assert.match(releaseLineConfigProblem(config({ from: 'tag', pattern: 'v{version}' }, { branchPattern: 'stable', developBranch: 'stable' })) ?? '', /both the release branch and the develop branch/);
  });
});
