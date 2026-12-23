import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutVersionProblem, cutVersionTextProblem, nextVersions, type Proposal } from './next.ts';

const settings = { branchPattern: 'stable/{major}.{minor}', prerelease: 'beta' };

const proposals = (...args: Parameters<typeof nextVersions>): readonly Proposal[] => {
  const r = nextVersions(...args);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  return r.value;
};

describe('nextVersions on a release line', () => {
  it('proposes the next patch', () => {
    assert.deepEqual(proposals('0.4.9', { kind: 'release', major: 0, minor: 4 }, settings), [{ kind: 'patch', version: '0.4.10' }]);
  });

  it('proposes the release of a prerelease the line carries', () => {
    assert.deepEqual(proposals('0.4.0-rc.2', { kind: 'release', major: 0, minor: 4 }, settings), [{ kind: 'patch', version: '0.4.0' }]);
  });

  it('refuses when the line says a version of another line', () => {
    const r = nextVersions('0.5.1', { kind: 'release', major: 0, minor: 4 }, settings);
    assert.ok(!r.ok);
    assert.match(r.reason, /stable\/0\.4/);
    assert.match(r.reason, /0\.5\.1/);
  });

  it('refuses a version that is not semver, naming it', () => {
    const r = nextVersions('four', { kind: 'release', major: 0, minor: 4 }, settings);
    assert.ok(!r.ok);
    assert.match(r.reason, /"four"/);
  });
});

describe('nextVersions on the develop line', () => {
  it('proposes the next prerelease and starting its line', () => {
    assert.deepEqual(proposals('0.5.0-beta.4', { kind: 'develop' }, settings), [
      { kind: 'prerelease', version: '0.5.0-beta.5' },
      { kind: 'start-line', version: '0.5.0', line: { major: 0, minor: 5, branch: 'stable/0.5' } },
    ]);
  });

  it('numbers a bare prerelease label from 1', () => {
    assert.deepEqual(proposals('0.5.0-beta', { kind: 'develop' }, settings)[0], { kind: 'prerelease', version: '0.5.0-beta.1' });
  });

  it('proposes the first beta of the next minor after a release', () => {
    assert.deepEqual(proposals('0.5.0', { kind: 'develop' }, settings), [
      { kind: 'first-prerelease', version: '0.6.0-beta.1' },
      { kind: 'start-line', version: '0.6.0', line: { major: 0, minor: 6, branch: 'stable/0.6' } },
    ]);
  });

  it('switches to the configured label when it sorts after the current one', () => {
    assert.deepEqual(proposals('1.0.0-alpha.3', { kind: 'develop' }, settings)[0], { kind: 'first-prerelease', version: '1.0.0-beta.1' });
  });

  it('proposes no prerelease that would not be newer than the current version', () => {
    const r = proposals('1.0.0-rc.1', { kind: 'develop' }, settings);
    assert.deepEqual(r.map(p => p.kind), ['start-line']);
  });

  it('proposes no prerelease when no label is configured', () => {
    assert.deepEqual(proposals('0.5.0', { kind: 'develop' }, { ...settings, prerelease: '' }).map(p => p.kind), ['start-line']);
  });

  it('leaves out starting a line that already exists', () => {
    assert.deepEqual(proposals('0.5.0-beta.4', { kind: 'develop' }, settings, [{ major: 0, minor: 5 }]).map(p => p.kind), ['prerelease']);
  });

  it('returns proposals each newer than the current version', () => {
    for (const current of ['0.5.0-beta.4', '0.5.0', '2.3.4', '1.0.0-alpha']) {
      for (const p of proposals(current, { kind: 'develop' }, settings)) {
        assert.equal(cutVersionProblem(p.version, current, p.kind === 'start-line' ? { kind: 'release', major: p.line.major, minor: p.line.minor } : { kind: 'develop' }), null, `${current} -> ${p.version}`);
      }
    }
  });
});

describe('nextVersions at the largest exact numbers', () => {
  const max = Number.MAX_SAFE_INTEGER;
  it('refuses a next patch it cannot count to, saying what to do', () => {
    const r = nextVersions(`1.0.${max}`, { kind: 'release', major: 1, minor: 0 }, settings);
    assert.ok(!r.ok);
    assert.match(r.reason, /choose/i);
  });

  it('leaves out develop proposals it cannot count to, and every one it makes can be cut', () => {
    for (const current of [`0.${max}.0`, `0.${max}.0-beta.${max}`, `0.1.0-beta.${max}`]) {
      for (const p of proposals(current, { kind: 'develop' }, settings)) {
        assert.equal(cutVersionProblem(p.version, current, p.kind === 'start-line' ? { kind: 'release', major: p.line.major, minor: p.line.minor } : { kind: 'develop' }), null, `${current} -> ${p.version}`);
      }
    }
    assert.deepEqual(proposals(`0.${max}.0`, { kind: 'develop' }, settings), []);
    assert.deepEqual(proposals(`0.1.0-beta.${max}`, { kind: 'develop' }, settings).map(p => p.kind), ['start-line']);
  });
});

describe('cutVersionProblem', () => {
  it('takes a newer version of the line', () => {
    assert.equal(cutVersionProblem('0.4.10', '0.4.9', { kind: 'release', major: 0, minor: 4 }), null);
    assert.equal(cutVersionProblem('0.6.0-beta.1', '0.5.0', { kind: 'develop' }), null);
  });

  it('refuses one that is not newer, not of the line, or not semver', () => {
    assert.match(cutVersionProblem('0.4.9', '0.4.9', { kind: 'release', major: 0, minor: 4 }) ?? '', /newer than 0\.4\.9/);
    assert.match(cutVersionProblem('0.4.8', '0.4.9', { kind: 'release', major: 0, minor: 4 }) ?? '', /newer/);
    assert.match(cutVersionProblem('0.5.0', '0.4.9', { kind: 'release', major: 0, minor: 4 }) ?? '', /0\.4\.x/);
    assert.match(cutVersionProblem('v0.4.10', '0.4.9', { kind: 'release', major: 0, minor: 4 }) ?? '', /"v0\.4\.10"/);
    assert.match(cutVersionProblem('0.4.10+build.lock', '0.4.9', { kind: 'release', major: 0, minor: 4 }) ?? '', /\.lock/);
    assert.match(cutVersionTextProblem('1.0.0-rc.lock') ?? '', /\.lock/);
    assert.equal(cutVersionTextProblem('1.0.0-rc.1'), null);
  });

  it('takes any version when the line has none yet', () => {
    assert.equal(cutVersionProblem('0.4.0', null, { kind: 'release', major: 0, minor: 4 }), null);
  });
});

describe('cutVersionProblem with the tag the version would get', () => {
  it('refuses a chosen version whose tag git cannot store, and takes it without a tag pattern', () => {
    const chosen = `1.0.1+${'a'.repeat(240)}`;
    assert.equal(cutVersionProblem(chosen, '1.0.0', { kind: 'develop' }), null);
    assert.match(cutVersionProblem(chosen, '1.0.0', { kind: 'develop' }, 'release-v{version}') ?? '', /tag.*250 bytes/s);
    assert.equal(cutVersionProblem('1.0.1', '1.0.0', { kind: 'develop' }, 'release-v{version}'), null);
  });
});
