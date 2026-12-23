import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareVersions, formatVersion, parseVersion, prereleaseOf, sameLine } from './semver.ts';

const parsed = (text: string) => {
  const r = parseVersion(text);
  assert.ok(r.ok, `expected ${text} to parse`);
  return r.value;
};

describe('parseVersion', () => {
  it('reads a release and a prerelease', () => {
    assert.deepEqual(parsed('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [], build: [] });
    assert.deepEqual(parsed('0.5.0-beta.4'), { major: 0, minor: 5, patch: 0, prerelease: ['beta', 4], build: [] });
    assert.deepEqual(parsed('2.0.0-rc.1+abc.7'), { major: 2, minor: 0, patch: 0, prerelease: ['rc', 1], build: ['abc', '7'] });
    assert.deepEqual(parsed('1.0.0-x-y.0a'), { major: 1, minor: 0, patch: 0, prerelease: ['x-y', '0a'], build: [] });
  });

  it('refuses what is not semver, with a reason that names the text', () => {
    for (const bad of ['', '1.2', '1.2.3.4', 'v1.2.3', '01.2.3', '1.02.3', '1.2.03', '1.2.3-', '1.2.3-beta..1', '1.2.3-01', '1.2.3+', ' 1.2.3', '1.2.3-be ta', '-1.2.3']) {
      const r = parseVersion(bad);
      assert.equal(r.ok, false, bad);
      if (!r.ok) assert.match(r.reason, /version/i, bad);
    }
    const r = parseVersion('v1.2.3');
    assert.ok(!r.ok);
    assert.match(r.reason, /"v1\.2\.3"/);
    assert.match(r.reason, /major\.minor\.patch/);
  });

  it('refuses numbers too large to compare exactly', () => {
    assert.equal(parseVersion('9007199254740993.0.0').ok, false);
    assert.equal(parseVersion('1.0.0-beta.9007199254740993').ok, false);
  });

  it('refuses text too long to be a version', () => {
    assert.equal(parseVersion(`1.0.0-${'a'.repeat(300)}`).ok, false);
  });

  it('accepts a non-string as a refusal, never a throw', () => {
    assert.equal(parseVersion(undefined as unknown as string).ok, false);
  });
});

describe('formatVersion', () => {
  it('writes back what it read', () => {
    for (const text of ['1.2.3', '0.5.0-beta.4', '2.0.0-rc.1+abc.7', '1.0.0-0.3.7']) assert.equal(formatVersion(parsed(text)), text);
  });
});

describe('compareVersions', () => {
  it('orders by semver precedence', () => {
    // The ordering example of semver.org, section 11.
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0'];
    for (let i = 0; i + 1 < ordered.length; i += 1) {
      assert.equal(compareVersions(parsed(ordered[i]!), parsed(ordered[i + 1]!)), -1, `${ordered[i]} < ${ordered[i + 1]}`);
      assert.equal(compareVersions(parsed(ordered[i + 1]!), parsed(ordered[i]!)), 1);
    }
  });

  it('ignores build metadata', () => {
    assert.equal(compareVersions(parsed('1.0.0+a'), parsed('1.0.0+b')), 0);
  });

  it('compares numbers as numbers', () => {
    assert.equal(compareVersions(parsed('0.10.0'), parsed('0.9.0')), 1);
  });
});

describe('helpers', () => {
  it('reads the label and number of a prerelease', () => {
    assert.deepEqual(prereleaseOf(parsed('0.5.0-beta.4')), { label: 'beta', number: 4 });
    assert.deepEqual(prereleaseOf(parsed('0.5.0-beta')), { label: 'beta', number: null });
    assert.equal(prereleaseOf(parsed('0.5.0')), null);
    assert.equal(prereleaseOf(parsed('0.5.0-4')), null);
    assert.equal(prereleaseOf(parsed('0.5.0-beta.x')), null);
  });

  it('says whether a version belongs to a line', () => {
    assert.equal(sameLine(parsed('0.4.9'), { major: 0, minor: 4 }), true);
    assert.equal(sameLine(parsed('0.5.0'), { major: 0, minor: 4 }), false);
  });
});
