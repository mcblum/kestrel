// Cuts, starts and bumps of versions in each format, and of projects with one fixed release branch.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutVersionProblem, nextVersions, patchBumpVersion, releaseLineOf, startVersionProblem, type CutLine } from './next.ts';
import { branchPatternProblem, isLineBranch, listLines, tagForText, versionTextOfTag } from './pattern.ts';

const settings = { branchPattern: 'release/{major}.{minor}', prerelease: '' };
const stable = { branchPattern: 'stable', prerelease: '' };
const today = { year: 2027, month: 3, day: 5 };
const line = (major: number, minor: number): CutLine => ({ kind: 'release', major, minor });
const next = (current: string, on: CutLine, rules = settings, existing: { major: number; minor: number }[] = []) => {
  const r = nextVersions(current, on, rules, existing, today);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  return r.value.map(p => (p.kind === 'start-line' ? `${p.kind} ${p.version} ${p.line.branch}` : `${p.kind} ${p.version}`));
};

describe('a fixed release branch', () => {
  it('is a branch name of its own, held to git and backport names', () => {
    assert.equal(branchPatternProblem('stable'), null);
    assert.match(branchPatternProblem('my branch') ?? '', /git refuses/);
    assert.match(branchPatternProblem('a'.repeat(201)) ?? '', /at most 200/);
    assert.equal(isLineBranch('stable', 'stable'), true);
    assert.equal(isLineBranch('stable', 'stable/1.0'), false);
    assert.deepEqual(releaseLineOf('stable', 'stable'), { kind: 'fixed' });
    assert.equal(releaseLineOf('stable', 'main'), null);
    assert.deepEqual(listLines('stable', ['main', 'stable']), [{ branch: 'stable', major: 0, minor: 0, fixed: true }]);
    assert.deepEqual(listLines('stable', ['main']), []);
  });

  it('counts semver on, of any major and minor, and starts no other line', () => {
    assert.deepEqual(next('1.4.0', { kind: 'fixed' }, stable), ['patch 1.4.1']);
    assert.deepEqual(next('1.5.0-rc.1', { kind: 'fixed' }, stable), ['patch 1.5.0']);
    assert.deepEqual(next('1.4.0', { kind: 'develop' }, stable), ['next-release 1.5.0']);
    assert.equal(cutVersionProblem('2.0.0', '1.4.0', { kind: 'fixed' }, stable), null);
    assert.match(cutVersionProblem('1.3.0', '1.4.0', { kind: 'fixed' }, stable) ?? '', /newer than 1\.4\.0/);
    assert.match(startVersionProblem('2.0.0', '1.4.0', 'stable') ?? '', /releases from stable alone/);
    assert.deepEqual(patchBumpVersion('1.4.0', { kind: 'fixed' }, stable), { ok: true, value: '1.4.1' });
    const pre = patchBumpVersion('1.5.0-rc.1', { kind: 'fixed' }, stable);
    assert.ok(!pre.ok && /stable still says 1\.5\.0-rc\.1/.test(pre.reason));
  });
});

describe('versions made of numbers', () => {
  it('count on a numbered line, within it', () => {
    assert.deepEqual(next('1.4.2.7', line(1, 4)), ['next 1.4.2.8']);
    assert.deepEqual(next('1.4', line(1, 4)), ['next 1.4.1']);
    assert.deepEqual(next('57', line(1, 4)), ['next 58']);
    assert.deepEqual(next('1.3.9.1', line(1, 4)), ['first-release 1.4.0.0']);
    assert.deepEqual(next('1.3', line(1, 4)), ['first-release 1.4']);
    const ahead = nextVersions('1.5', line(1, 4), settings);
    assert.ok(!ahead.ok && /release\/1\.4 says 1\.5/.test(ahead.reason));
  });

  it('count on develop, and start the next free line', () => {
    assert.deepEqual(next('1.4', { kind: 'develop' }), ['next 1.5', 'start-line 1.5 release/1.5']);
    assert.deepEqual(next('1.4', { kind: 'develop' }, settings, [{ major: 1, minor: 5 }]), ['next 1.5', 'start-line 1.6 release/1.6']);
    assert.deepEqual(next('57', { kind: 'develop' }), ['next 58']);
    assert.deepEqual(next('2026.04.09', { kind: 'develop' }), ['next 2027.03.05', 'start-line 2027.3.0 release/2027.3']);
    assert.deepEqual(next('2027.3.9', { kind: 'develop' }), []);
  });

  it('keep semver\'s own rules wherever the project uses semver', () => {
    assert.match(cutVersionProblem('1.5', '1.4.0', line(1, 4), settings) ?? '', /not a version/);
    assert.match(startVersionProblem('1.5', '1.4.0', settings.branchPattern) ?? '', /not a version/);
    assert.deepEqual(next('2026.12.9', line(2026, 12)), ['patch 2026.12.10']);
  });

  it('are held to being newer, and to the line', () => {
    assert.equal(cutVersionProblem('1.4.2.8', '1.4.2.7', line(1, 4), settings), null);
    assert.match(cutVersionProblem('1.4.2.6', '1.4.2.7', line(1, 4), settings) ?? '', /newer than 1\.4\.2\.7/);
    assert.match(cutVersionProblem('1.5.0.0', '1.4.2.7', line(1, 4), settings) ?? '', /1\.4\.x/);
    assert.equal(cutVersionProblem('2027.01.05', '2026.12.23', { kind: 'fixed' }, stable), null);
    assert.match(cutVersionProblem('2026.12.05', '2026.12.23', { kind: 'fixed' }, stable) ?? '', /newer/);
    assert.equal(startVersionProblem('1.5', '1.4', settings.branchPattern), null);
    assert.match(startVersionProblem('1.3', '1.4', settings.branchPattern) ?? '', /newer than 1\.4/);
    assert.match(startVersionProblem('2027.03', '2026.04', settings.branchPattern) ?? '', /leading zero/);
  });
});

describe('versions nothing orders', () => {
  it('get no proposal and no claim, only a refusal of the same text', () => {
    for (const on of [line(1, 4), { kind: 'develop' }, { kind: 'fixed' }] as const) assert.deepEqual(next('aurora', on), []);
    assert.equal(cutVersionProblem('borealis', 'aurora', { kind: 'fixed' }, stable), null);
    assert.equal(cutVersionProblem('aardvark', 'aurora', line(1, 4), settings), null);
    assert.match(cutVersionProblem('aurora', 'aurora', { kind: 'fixed' }, stable) ?? '', /already the current version/);
    assert.equal(cutVersionProblem('aurora', null, { kind: 'fixed' }, stable), null);
  });

  it('are never bumped by themselves', () => {
    const r = patchBumpVersion('aurora', { kind: 'fixed' }, stable);
    assert.ok(!r.ok && /cannot tell which version comes after "aurora"/.test(r.reason));
  });

  it('are tagged as typed, or refused where git refuses the tag', () => {
    assert.deepEqual(tagForText('rel-{version}', 'aurora'), { ok: true, value: 'rel-aurora' });
    assert.ok(!tagForText('rel-{version}', 'Spring Boot').ok);
    assert.match(cutVersionProblem('a b', 'aurora', { kind: 'fixed' }, { ...stable, tagPattern: 'v{version}' }) ?? '', /cannot be tagged/);
    assert.equal(versionTextOfTag('rel-{version}', 'rel-aurora'), 'aurora');
    assert.equal(versionTextOfTag('rel-{version}', 'aurora'), null);
  });
});
