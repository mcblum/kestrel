// Release lines' four Connect operations (docs/designs/release-lines-plan.md, B.2; decision B-3 for the fourth): their
// argument checks, the confirmation a new line needs, the replies rebuilt field by field from another computer, and the
// pipeline watch a request against a release line starts without (decision A-6).
import { describe, expect, it } from 'vitest';
import { CONNECT_OPS, checkRequestFrom } from '@kestrel/agent-contract/connect';
import { DEFAULT_PR_WORKFLOW } from '@kestrel/agent-contract/reviews';
import {
  checkBackportStart,
  checkLineStart,
  lineStartUnconfirmed,
  readBackportStarted,
  readCutStarted,
  readLineStarted,
  readReleaseActivity,
  RELEASE_OPS,
  withReleaseLineWatch,
} from '@kestrel/agent-contract/projects';

const SHA = 'a'.repeat(40);
const reason = (r: { ok: true } | { ok: false; reason: string }): string | null => (r.ok ? null : r.reason);

describe('the release operations in the Connect list', () => {
  it('are each held by the project they name, and asked only by a desktop', () => {
    for (const op of RELEASE_OPS) {
      expect(CONNECT_OPS[op].held, op).toEqual({ kind: 'project', by: 'projectId' });
      expect(CONNECT_OPS[op].who, op).toBe('desk');
    }
    expect(reason(checkRequestFrom({ op: 'release.lines.read', args: { projectId: 'p1' } }, false))).toMatch(/desktop/);
    expect(checkRequestFrom({ op: 'release.lines.read', args: { projectId: 'p1' } }, true).ok).toBe(true);
  });

  it('refuse an argument they do not take', () => {
    expect(reason(checkRequestFrom({ op: 'release.cut.start', args: { projectId: 'p1', line: 'stable/1.2', version: '1.2.4', force: true } }, true))).toMatch(/takes no force/);
  });
});

describe('release.backport.start', () => {
  it('carries the session the change was made in, when there is one', () => {
    const base = { projectId: 'p1', request: { host: 'github', number: 7 }, line: 'stable/1.2' };
    expect(checkBackportStart({ ...base, fromSession: 's-1' })).toEqual({ ok: true, value: { ...base, bump: 'none', fromSession: 's-1' } });
    expect(reason(checkBackportStart({ ...base, fromSession: 'has space' }))).toMatch(/fromSession/);
  });
});

describe('release.line.start (decision B-3)', () => {
  const ok = { projectId: 'p1', line: 'stable/1.3', sha: SHA, confirmed: { line: 'stable/1.3', sha: SHA } };

  it('takes a new line at a commit only with the confirmation that names the same branch and commit', () => {
    expect(checkLineStart(ok)).toEqual({ ok: true, value: ok });
  });

  it('refuses without a confirmation, or with one naming another branch or commit', () => {
    expect(reason(checkLineStart({ ...ok, confirmed: undefined }))).toBe(lineStartUnconfirmed);
    expect(reason(checkLineStart({ ...ok, confirmed: { line: 'stable/1.4', sha: SHA } }))).toBe(lineStartUnconfirmed);
    expect(reason(checkLineStart({ ...ok, confirmed: { line: 'stable/1.3', sha: 'b'.repeat(40) } }))).toBe(lineStartUnconfirmed);
  });

  it('wants the full commit id, never a short or symbolic one', () => {
    expect(reason(checkLineStart({ ...ok, sha: 'abc1234', confirmed: { line: ok.line, sha: 'abc1234' } }))).toMatch(/full commit id/);
    expect(reason(checkLineStart({ ...ok, sha: 'HEAD', confirmed: { line: ok.line, sha: 'HEAD' } }))).toMatch(/full commit id/);
  });
});

describe('replies from the computer that holds the project, rebuilt field by field', () => {
  it('reads a backport\'s reply, keeping distinct values through JSON and dropping unknown fields', () => {
    const started = { key: 'backport|p1|github#7|stable/1.2', sessionId: 's-9', branch: 'kestrel/backport/7-to-stable-1.2', state: 'open', request: { url: 'https://example.com/pull/12', number: 12 }, existing: true };
    expect(readBackportStarted(JSON.parse(JSON.stringify({ ...started, later: 1 })))).toEqual({ ok: true, value: started });
    const resolving = { ...started, state: 'resolving', request: null, existing: false };
    expect(readBackportStarted(resolving)).toEqual({ ok: true, value: resolving });
    expect(readBackportStarted({ ...started, state: 'odd' }).ok).toBe(false);
    expect(readBackportStarted({ ...started, request: { url: 'javascript:x', number: 12 } }).ok).toBe(false);
  });

  it('reads a cut\'s and a new line\'s reply', () => {
    const cut = { sessionId: 's-2', branch: 'release-cut/1.2.4', version: '1.2.4', files: ['package.json', 'notes/1.2.md'] };
    expect(readCutStarted(JSON.parse(JSON.stringify(cut)))).toEqual({ ok: true, value: cut });
    expect(readCutStarted({ ...cut, files: 'package.json' }).ok).toBe(false);
    const line = { line: 'stable/1.3', sha: SHA, existed: false };
    expect(readLineStarted(line)).toEqual({ ok: true, value: line });
    expect(readLineStarted({ ...line, sha: 'HEAD' }).ok).toBe(false);
  });
});

describe('withReleaseLineWatch (decision A-6)', () => {
  const watching = { ...DEFAULT_PR_WORKFLOW, pipeline: true };

  it('turns the target branch\'s pipeline watch off for a request whose base is a release line', () => {
    expect(withReleaseLineWatch(watching, true)).toEqual({ ...watching, pipeline: false });
  });

  it('leaves every other request\'s choices as they were', () => {
    expect(withReleaseLineWatch(watching, false)).toBe(watching);
  });
});

describe('readReleaseActivity', () => {
  it('rebuilds each record field by field through JSON, dropping one it cannot read', () => {
    const backport = { source: { host: 'gitlab', number: 4 }, line: 'stable/1.2', state: 'failed', sessionId: 's-1', request: null, reason: 'Its workflow was cancelled.', at: 1_700_000 };
    const cut = { line: 'stable/1.2', version: '1.2.4', state: 'open', sessionId: 's-2', request: { url: 'https://gitlab.example.com/x/-/merge_requests/9', number: 9 } };
    const read = readReleaseActivity(JSON.parse(JSON.stringify({ backports: [backport, { ...backport, line: 'bad name' }], cuts: [cut, { ...cut, state: 'resolving' }], later: 1 })));
    expect(read).toEqual({ ok: true, value: { backports: [backport], cuts: [cut] } });
    expect(readReleaseActivity({ backports: 'x', cuts: [] }).ok).toBe(false);
  });
});
