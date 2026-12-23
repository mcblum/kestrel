import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutVersionProblem, cutVersionTextProblem, nextVersions, patchBumpVersion, startLineBranch, startVersionProblem, type Proposal } from './next.ts';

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

  it('proposes the first release of a line that still says the older version it was started from', () => {
    const first = (current: string, major: number, minor: number) => proposals(current, { kind: 'release', major, minor }, settings);
    assert.deepEqual(first('0.5.0-beta.5', 1, 0), [{ kind: 'first-release', version: '1.0.0' }]);
    assert.deepEqual(first('0.0.0', 0, 1), [{ kind: 'first-release', version: '0.1.0' }]);
    assert.deepEqual(first('0.0.0', 1, 0), [{ kind: 'first-release', version: '1.0.0' }]);
    // The same line's prerelease keeps its ordinary proposal.
    assert.deepEqual(first('0.5.0-beta.5', 0, 5), [{ kind: 'patch', version: '0.5.0' }]);
  });

  it('refuses when the line says a newer version of another line', () => {
    const r = nextVersions('0.5.1', { kind: 'release', major: 0, minor: 4 }, settings);
    assert.ok(!r.ok);
    assert.match(r.reason, /stable\/0\.4/);
    assert.match(r.reason, /0\.5\.1/);
  });

  it('proposes nothing after a version it cannot order', () => {
    assert.deepEqual(proposals('four', { kind: 'release', major: 0, minor: 4 }, settings), []);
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

  it('proposes the next stable release when no label is configured, past the lines that exist', () => {
    const next = (current: string, existing: { major: number; minor: number }[] = []) => proposals(current, { kind: 'develop' }, { ...settings, prerelease: '' }, existing)[0];
    assert.deepEqual(next('0.5.3'), { kind: 'next-release', version: '0.6.0' });
    assert.deepEqual(next('0.6.0-beta.3'), { kind: 'next-release', version: '0.6.0' });
    assert.deepEqual(next('1.0.1-rc.1'), { kind: 'next-release', version: '1.0.1' });
    assert.deepEqual(next('0.5.3', [{ major: 0, minor: 6 }, { major: 0, minor: 7 }, { major: 1, minor: 8 }]), { kind: 'next-release', version: '0.8.0' });
  });

  it('starts the first free line after ones that already exist', () => {
    assert.deepEqual(proposals('0.5.0-beta.4', { kind: 'develop' }, settings, [{ major: 0, minor: 5 }]), [
      { kind: 'prerelease', version: '0.5.0-beta.5' },
      { kind: 'start-line', version: '0.6.0', line: { major: 0, minor: 6, branch: 'stable/0.6' } },
    ]);
  });

  it('starts a line at a stable x.y.0 even from a patch prerelease', () => {
    assert.equal(proposals('1.0.1-beta.1', { kind: 'develop' }, settings)[1]!.version, '1.1.0');
  });

  it('returns proposals each newer than the current version', () => {
    for (const current of ['0.5.0-beta.4', '0.5.0', '2.3.4', '1.0.0-alpha']) {
      for (const p of proposals(current, { kind: 'develop' }, settings)) {
        assert.equal(cutVersionProblem(p.version, current, p.kind === 'start-line' ? { kind: 'release', major: p.line.major, minor: p.line.minor } : { kind: 'develop' }, settings), null, `${current} -> ${p.version}`);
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
        assert.equal(cutVersionProblem(p.version, current, p.kind === 'start-line' ? { kind: 'release', major: p.line.major, minor: p.line.minor } : { kind: 'develop' }, settings), null, `${current} -> ${p.version}`);
      }
    }
    assert.deepEqual(proposals(`0.${max}.0`, { kind: 'develop' }, settings), []);
    assert.deepEqual(proposals(`0.1.0-beta.${max}`, { kind: 'develop' }, settings).map(p => p.kind), ['start-line']);
  });
});

const stable = { ...settings, prerelease: '' };

describe('cutVersionProblem', () => {
  it('takes a newer version of the line', () => {
    assert.equal(cutVersionProblem('0.4.10', '0.4.9', { kind: 'release', major: 0, minor: 4 }, settings), null);
    assert.equal(cutVersionProblem('0.6.0-beta.1', '0.5.0', { kind: 'develop' }, settings), null);
  });

  it('refuses one that is not newer, not of the line, or not semver', () => {
    assert.match(cutVersionProblem('0.4.9', '0.4.9', { kind: 'release', major: 0, minor: 4 }, settings) ?? '', /newer than 0\.4\.9/);
    assert.match(cutVersionProblem('0.4.8', '0.4.9', { kind: 'release', major: 0, minor: 4 }, settings) ?? '', /newer/);
    assert.match(cutVersionProblem('0.5.0', '0.4.9', { kind: 'release', major: 0, minor: 4 }, settings) ?? '', /0\.4\.x/);
    assert.match(cutVersionProblem('v0.4.10', '0.4.9', { kind: 'release', major: 0, minor: 4 }, settings) ?? '', /"v0\.4\.10"/);
    assert.equal(cutVersionTextProblem('1.0.0-rc.1'), null);
  });

  it('takes any version when the line has none yet', () => {
    assert.equal(cutVersionProblem('0.4.0', null, { kind: 'release', major: 0, minor: 4 }, settings), null);
  });
});

describe('cutVersionProblem with the tag the version would get', () => {
  it('refuses a chosen version whose tag git cannot store, and takes it without a tag pattern', () => {
    const chosen = `1.0.1+${'a'.repeat(240)}`;
    assert.equal(cutVersionProblem(chosen, '1.0.0', { kind: 'develop' }, stable), null);
    assert.match(cutVersionProblem(chosen, '1.0.0', { kind: 'develop' }, { ...stable, tagPattern: 'release-v{version}' }) ?? '', /tag.*250 bytes/s);
    assert.equal(cutVersionProblem('1.0.1', '1.0.0', { kind: 'develop' }, { ...stable, tagPattern: 'release-v{version}' }), null);
  });
});

describe('cutVersionProblem by branch', () => {
  const onLine = (chosen: string, current: string) => cutVersionProblem(chosen, current, { kind: 'release', major: 1, minor: 0 }, settings);

  it('takes any version of a new line that still says an older version of another', () => {
    for (const chosen of ['1.0.0', '1.0.1', '1.0.0-rc.1']) assert.equal(onLine(chosen, '0.5.0-beta.5'), null, chosen);
    assert.match(onLine('0.5.0', '0.5.0-beta.5') ?? '', /1\.0\.x/);
  });

  it('refuses a line that says a newer version of another, as a mistake on the branch', () => {
    assert.match(onLine('1.0.1', '1.1.0') ?? '', /stable\/1\.0 says 1\.1\.0.*Fix its version/);
  });

  it('takes only prereleases on develop when the project has a label, and any newer version when it has none', () => {
    const develop = (chosen: string, rules: typeof settings) => cutVersionProblem(chosen, '0.5.0-beta.5', { kind: 'develop' }, rules);
    assert.equal(develop('0.5.0-beta.7', settings), null);
    assert.equal(develop('0.6.0-rc.1', settings), null);
    assert.match(develop('0.5.0', settings) ?? '', /Only prereleases.*0\.5\.0-beta\.6.*start a release line for 0\.5\.0/);
    assert.equal(develop('0.5.0', stable), null);
    assert.equal(develop('2.0.0', stable), null);
    assert.match(develop('0.4.0', stable) ?? '', /newer/);
  });

  it('says what to enter when the field is empty', () => {
    assert.equal(cutVersionTextProblem(''), 'Enter a version, such as 1.4.0.');
  });
});

describe('patchBumpVersion', () => {
  it('is the next patch, and refused while the branch still says another line\'s version', () => {
    const line = { kind: 'release', major: 1, minor: 0 } as const;
    assert.deepEqual(patchBumpVersion('1.0.3', line, settings), { ok: true, value: '1.0.4' });
    const first = patchBumpVersion('0.5.0-beta.5', line, settings);
    assert.ok(!first.ok);
    assert.match(first.reason, /stable\/1\.0 still says 0\.5\.0-beta\.5.*cut 1\.0\.0/);
    assert.ok(!patchBumpVersion('1.1.0', line, settings).ok);
  });

  it('never turns the line\'s own prerelease into a stable release: that is a cut', () => {
    for (const [current, stable] of [['0.5.0-beta.5', '0.5.0'], ['0.5.3-rc.1', '0.5.3']] as const) {
      const bump = patchBumpVersion(current, { kind: 'release', major: 0, minor: 5 }, settings);
      assert.ok(!bump.ok, current);
      assert.ok(bump.reason.includes(`cut ${stable} on it first`), bump.reason);
    }
  });
});

describe('startVersionProblem', () => {
  const problem = (chosen: string, current: string | null = '0.5.0-beta.5', existing = [{ major: 0, minor: 4 }]) => startVersionProblem(chosen, current, 'stable-{major}-{minor}', existing);

  it('takes a stable x.y.0 newer than develop', () => {
    for (const chosen of ['0.5.0', '0.9.0', '1.0.0']) assert.equal(problem(chosen), null, chosen);
    assert.equal(problem('0.1.0', '0.0.0'), null);
    assert.equal(problem('1.0.0', '0.0.0'), null);
    assert.equal(problem('0.1.0', null), null);
  });

  it('refuses other patches, prereleases and build metadata, naming the x.y.0', () => {
    for (const chosen of ['1.0.1', '1.0.0-rc.1', '1.0.0+7']) assert.match(problem(chosen) ?? '', /ending in \.0, such as 1\.0\.0/, chosen);
  });

  it('refuses a line that exists, a version not newer than develop, and text that is no version', () => {
    assert.match(problem('0.4.0') ?? '', /stable-0-4 already exists/);
    assert.match(problem('0.3.0') ?? '', /newer than 0\.5\.0-beta\.5/);
    assert.match(problem('0.5.0', '0.5.0') ?? '', /newer than 0\.5\.0/);
    assert.match(problem('1.0') ?? '', /"1\.0" is not a version/);
    assert.match(problem('') ?? '', /Enter a version/);
    // Nothing orders "four", so nothing is claimed about it.
    assert.equal(problem('1.0.0', 'four'), null);
  });

  it('names the branch by the project\'s own pattern, and refuses one git cannot store', () => {
    assert.deepEqual(startLineBranch('1.0.0', 'stable-{major}-{minor}'), { ok: true, value: 'stable-1-0' });
    const long = `a${'é'.repeat(120)}{major}.{minor}`;
    const largest = Number.MAX_SAFE_INTEGER;
    assert.equal(startVersionProblem('1.0.0', '0.1.0', long), null);
    assert.ok(!startLineBranch(`${largest}.${largest}.0`, long).ok);
    assert.match(startVersionProblem(`${largest}.${largest}.0`, '0.1.0', long) ?? '', /250 bytes/);
  });
});

describe('cutVersionProblem for tags of mixed formats', () => {
  const develop = { kind: 'develop' } as const;
  const rules = { branchPattern: 'release/{major}.{minor}', prerelease: '', tagPattern: 'v{version}' };
  const problem = (chosen: string, current: string) => cutVersionProblem(chosen, current, develop, rules);

  it('refuses a version whose tag would be passed over for the current one', () => {
    for (const [chosen, current] of [['Juniper', '57'], ['Juniper', '2026.04.09'], ['1.4', '57']] as const) {
      assert.match(problem(chosen, current) ?? '', /would still say/, `${chosen} after ${current}`);
    }
  });

  it('takes one the line is then read by, and any name after a name', () => {
    for (const [chosen, current] of [['58', '57'], ['57', 'Juniper'], ['Kestrel', 'Juniper'], ['1.0.0', '57'], ['2026.04.09', '57'], ['26.12', '26.11']] as const) {
      assert.equal(problem(chosen, current), null, `${chosen} after ${current}`);
    }
  });

  it('leaves a file or command project free to change kinds: its version is what the project says', () => {
    assert.equal(cutVersionProblem('Juniper', '57', develop, { ...rules, tagPattern: undefined }), null);
  });
});
