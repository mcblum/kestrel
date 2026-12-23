// Release lines' wire and sync shapes (docs/designs/release-lines-plan.md, B.2 and B.4): the refusals a backport gets,
// the push guard's rule, the idempotency key and the argument checks of the three Connect operations.
import { describe, expect, it } from 'vitest';
import {
  backportKey,
  backportRefusal,
  backportTitle,
  checkBackportStart,
  checkCutStart,
  checkReleaseLinesRead,
  readReleaseLineViews,
  releaseBranchPushRefusal,
  UNRELEASED_MAX,
  type BackportFacts,
  type ReleaseLineConfig,
} from '@kestrel/agent-contract/projects';

const config: ReleaseLineConfig = {
  enabled: true,
  branchPattern: 'stable/{major}.{minor}',
  developBranch: '',
  version: { from: 'file', path: 'package.json', field: 'version' },
  prerelease: 'beta',
  notes: null,
};

const facts: BackportFacts = { config, developBranch: 'trunk', line: 'stable/1.2', lineExists: true, mergedIntoDevelop: true, alreadyOnLine: false, request: { host: 'gitlab', number: 42 } };

describe('backportRefusal', () => {
  it('lets a merged change go to a configured line', () => {
    expect(backportRefusal(facts)).toBeNull();
  });

  it('refuses each case of the plan with its own reason', () => {
    expect(backportRefusal({ ...facts, config: null })).toMatch(/no release lines/);
    expect(backportRefusal({ ...facts, config: { ...config, enabled: false } })).toMatch(/no release lines/);
    expect(backportRefusal({ ...facts, line: 'trunk' })).toMatch(/develop branch/);
    expect(backportRefusal({ ...facts, line: 'feature/x' })).toMatch(/not a release line/);
    expect(backportRefusal({ ...facts, lineExists: false })).toMatch(/no branch stable\/1\.2/);
    expect(backportRefusal({ ...facts, mergedIntoDevelop: false })).toMatch(/!42 is not merged into trunk/);
    expect(backportRefusal({ ...facts, alreadyOnLine: true })).toMatch(/already on stable\/1\.2/);
  });

  it('names a GitHub request with # and a GitLab one with !', () => {
    expect(backportRefusal({ ...facts, request: { host: 'github', number: 7 }, alreadyOnLine: true })).toMatch(/#7/);
  });

  it('refuses a develop branch that the pattern matches before calling it a line', () => {
    expect(backportRefusal({ ...facts, developBranch: 'stable/1.2' })).toMatch(/develop branch/);
  });
});

describe('releaseBranchPushRefusal', () => {
  it('refuses pushing a line, the develop branch, or any branch the pattern matches', () => {
    expect(releaseBranchPushRefusal(config, 'trunk', 'stable/1.2')).toMatch(/stable\/1\.2/);
    expect(releaseBranchPushRefusal(config, 'trunk', 'stable/9.9')).toMatch(/release line/);
    expect(releaseBranchPushRefusal(config, 'trunk', 'trunk')).toMatch(/develop branch/);
    expect(releaseBranchPushRefusal(config, 'trunk', 'backport/42-to-stable-1.2')).toBeNull();
  });

  it('guards a release branch the project names outright, and only it', () => {
    const fixed = { ...config, branchPattern: 'stable' };
    expect(releaseBranchPushRefusal(fixed, 'trunk', 'stable')).toMatch(/release line/);
    expect(releaseBranchPushRefusal(fixed, 'trunk', 'stable/1.2')).toBeNull();
    expect(backportRefusal({ ...facts, config: fixed, line: 'stable' })).toBeNull();
    expect(backportRefusal({ ...facts, config: fixed, line: 'stable/1.2' })).toMatch(/not a release line/);
  });

  it('guards nothing when release lines are off', () => {
    expect(releaseBranchPushRefusal(null, 'trunk', 'stable/1.2')).toBeNull();
    expect(releaseBranchPushRefusal({ ...config, enabled: false }, 'trunk', 'stable/1.2')).toBeNull();
  });
});

describe('backportKey and backportTitle', () => {
  it('keys a backport by project, request and line', () => {
    expect(backportKey('p1', { host: 'github', number: 123 }, 'stable/0.4')).toBe('backport|p1|github#123|stable/0.4');
  });

  it('titles the backport request after the original', () => {
    expect(backportTitle({ host: 'github', number: 123 }, 'stable/0.4', 'Fix the thing')).toBe('Backport #123 to stable/0.4: Fix the thing');
    expect(backportTitle({ host: 'gitlab', number: 9 }, 'stable/0.4', '  ')).toBe('Backport !9 to stable/0.4');
  });
});

describe('the Connect operations\' argument checks', () => {
  it('reads release.lines.read', () => {
    expect(checkReleaseLinesRead({ projectId: 'p1' })).toEqual({ ok: true, value: { projectId: 'p1' } });
    expect(checkReleaseLinesRead({ projectId: '' })).toEqual({ ok: false, reason: expect.stringMatching(/projectId/) });
    expect(checkReleaseLinesRead({ projectId: 'a\nb' }).ok).toBe(false);
  });

  it('reads release.backport.start, with bump none unless patch is asked for', () => {
    expect(checkBackportStart({ projectId: 'p1', request: { host: 'gitlab', number: 42 }, line: 'stable/1.2' })).toEqual({ ok: true, value: { projectId: 'p1', request: { host: 'gitlab', number: 42 }, line: 'stable/1.2', bump: 'none' } });
    expect(checkBackportStart({ projectId: 'p1', request: { host: 'github', number: 1 }, line: 'stable/1.2', bump: 'patch', extra: true })).toEqual({ ok: true, value: { projectId: 'p1', request: { host: 'github', number: 1 }, line: 'stable/1.2', bump: 'patch' } });
  });

  it('refuses a bad release.backport.start, naming the field', () => {
    const base = { projectId: 'p1', request: { host: 'gitlab', number: 42 }, line: 'stable/1.2' };
    const reason = (args: unknown) => { const r = checkBackportStart(args); return r.ok ? null : r.reason; };
    expect(reason({ ...base, request: { host: 'bitbucket', number: 1 } })).toMatch(/request/);
    expect(reason({ ...base, request: { host: 'gitlab', number: 0 } })).toMatch(/request/);
    expect(reason({ ...base, request: 42 })).toMatch(/request/);
    expect(reason({ ...base, line: '' })).toMatch(/line/);
    expect(reason({ ...base, line: 'bad name' })).toMatch(/git refuses/);
    expect(reason({ ...base, line: 'stable.lock/1.2' })).toMatch(/git refuses/);
    expect(reason({ ...base, bump: 'minor' })).toMatch(/bump/);
    expect(reason(null)).toMatch(/projectId/);
  });

  it('reads release.cut.start with a version of any format, and refuses text that is none', () => {
    for (const version of ['1.2.4', 'v1.2.4', '2026.04.09', 'Spring Boot 3', '$(id)']) expect(checkCutStart({ projectId: 'p1', line: 'stable/1.2', version })).toEqual({ ok: true, value: { projectId: 'p1', line: 'stable/1.2', version } });
    for (const version of ['', ' 1.2.4', '1\n2', 4]) expect(checkCutStart({ projectId: 'p1', line: 'stable/1.2', version }).ok).toBe(false);
  });
});

describe('readReleaseLineViews', () => {
  const view = { branch: 'stable/1.2', major: 1, minor: 2, version: '1.2.3', versionProblem: null, head: 'a'.repeat(40), unreleased: [{ sha: 'b'.repeat(40), subject: 'Fix', request: { host: 'gitlab', number: 4 } }], lacks: 3, develop: false, newest: true };

  it('rebuilds each view field by field, dropping what it does not know', () => {
    const r = readReleaseLineViews([{ ...view, added: 'later' }]);
    expect(r).toEqual({ ok: true, value: [view] });
    expect(JSON.parse(JSON.stringify(r.ok && r.value))).toEqual([view]);
  });

  it('keeps distinct values through a JSON round trip', () => {
    const other = { ...view, branch: 'trunk', major: 9, minor: 8, version: null, versionProblem: 'No version file.', head: 'c'.repeat(40), unreleased: [], lacks: 0, develop: true, newest: false };
    const fixed = { ...view, branch: 'stable', major: 0, minor: 0, version: null, versionProblem: 'Kestrel is reading the version.', fixed: true, reading: true };
    const r = readReleaseLineViews(JSON.parse(JSON.stringify([view, other, fixed])));
    expect(r).toEqual({ ok: true, value: [view, other, fixed] });
  });

  it('refuses a reply that is not views, or carries more unreleased changes than the bound', () => {
    expect(readReleaseLineViews({}).ok).toBe(false);
    expect(readReleaseLineViews([{ ...view, head: 'HEAD' }]).ok).toBe(false);
    expect(readReleaseLineViews([{ ...view, unreleased: Array.from({ length: UNRELEASED_MAX + 1 }, () => view.unreleased[0]) }]).ok).toBe(false);
  });

  it('keeps which lines a develop change is on, through JSON, dropping a bad entry', () => {
    const change = { sha: 'b'.repeat(40), subject: 'Fix', onLines: ['stable/1.2', 'stable/1.1'] };
    const r = readReleaseLineViews(JSON.parse(JSON.stringify([{ ...view, develop: true, unreleased: [change] }])));
    expect(r.ok && r.value[0]!.unreleased[0]).toEqual(change);
    const bad = readReleaseLineViews([{ ...view, unreleased: [{ ...change, onLines: ['bad name'] }] }]);
    expect(bad.ok && bad.value[0]!.unreleased[0]).toEqual({ sha: change.sha, subject: 'Fix' });
  });

  it('drops a malformed request link of an unreleased change, keeping the change', () => {
    const r = readReleaseLineViews([{ ...view, unreleased: [{ sha: 'b'.repeat(40), subject: 'Fix', request: { host: 'svn', number: 4 } }] }]);
    expect(r.ok && r.value[0]!.unreleased[0]).toEqual({ sha: 'b'.repeat(40), subject: 'Fix' });
  });
});
