import { describe, expect, it } from 'vitest';
import { isRunMark, runClearedKey, workflowSeenKey, seenOwner, mergeMarks } from '@kestrel/agent-contract/sidebar';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/reviews';
import { failedAt, failureCleared, failureMarks, recentFailures, recentlyCompleted, RECENT_FAILURES_MS, RECENTLY_COMPLETED_MAX, runClearRef, runMarkKeys, runSeenRef, unseenFailures } from './run-failures.ts';
import type { Run, RunStep } from '@kestrel/agent-contract/workflows';

const step = (outcome: RunStep['outcome'], at: number): RunStep => ({ stage: 's', at, outcome, to: null, summary: '' });
type R = Pick<Run, 'id' | 'lead' | 'state' | 'at' | 'history' | 'updatedAt' | 'workflow'> & Partial<Pick<Run, 'endedAs' | 'endedAt'>>;
const run = (over: Partial<R> = {}): R => ({ id: 'r1', lead: 'lead1', state: 'ended', at: null, history: [step('passed', 100)], updatedAt: 500, workflow: { id: 'w1', version: 1, name: 'Checks' }, ...over });

const failedEnd = run({ id: 'a', endedAs: 'failed', history: [step('exited', 100), step('done', 200)] });
const stoppedByFailure = run({ id: 'b', state: 'stopped', at: 's', history: [step('exited', 300)] });
const stoppedByUser = run({ id: 'c', state: 'stopped', at: 's', history: [step('passed', 300)] });
const blocked = run({ id: 'd', state: 'stopped', at: 's', history: [step('blocked', 400)] });
const passed = run({ id: 'e' });

describe('the failed runs not looked at yet', () => {
  it('counts runs that ended failed or stopped on a failure or a block, never a pass or a stop by the user', () => {
    expect(unseenFailures([failedEnd, stoppedByFailure, stoppedByUser, blocked, passed], {}).map((r) => r.id)).toEqual(['a', 'b', 'd']);
  });

  it('goes by how a run recorded it came out: a stop by a person is not a failure whatever its last line said', () => {
    const recordedStop = { ...stoppedByFailure, id: 'f', endedAs: 'stopped' as const };
    const recordedFailure = { ...stoppedByUser, id: 'g', endedAs: 'failed' as const };
    expect(unseenFailures([recordedStop, recordedFailure], {}).map((r) => r.id)).toEqual(['g']);
  });

  it('leaves out the pull request workflow and a run with no lead', () => {
    expect(unseenFailures([{ ...failedEnd, workflow: { id: PR_WORKFLOW_ID, version: 1, name: 'Pull request' } }, { ...failedEnd, lead: null }], {})).toEqual([]);
  });

  it('is cleared by a mark that reaches when it failed, and comes back when it fails again later', () => {
    const key = workflowSeenKey(runSeenRef(failedEnd)!);
    expect(failedAt(failedEnd)).toBe(200);
    expect(unseenFailures([failedEnd], { [key]: 200 })).toEqual([]);
    expect(unseenFailures([failedEnd], { [key]: 150 })).toHaveLength(1);
    const again = { ...failedEnd, state: 'stopped' as const, at: 's', endedAs: undefined, history: [...failedEnd.history, step('failed', 900)] };
    expect(unseenFailures([again], { [key]: 200 })).toHaveLength(1);
  });

  it('marks only the named runs that failed, owned by their lead so the mark lives as long as that session', () => {
    expect(failureMarks([failedEnd, passed, stoppedByFailure], ['a', 'e', 'zzz'])).toEqual([{ ref: runSeenRef(failedEnd), revision: 200 }]);
    expect(seenOwner(workflowSeenKey(runSeenRef(failedEnd)!))).toBe('lead1');
  });

  it('acknowledges only the failures shown at click time even if a retry has already failed again', () => {
    const retry = { ...failedEnd, endedAt: 500 };
    expect(failureMarks([blocked, retry], ['a', 'd'], [200, 400])).toEqual([{ ref: runSeenRef(blocked), revision: 400 }]);
  });

  it('keeps the later acknowledgement when two computers marked the same run', () => {
    const key = workflowSeenKey(runSeenRef(failedEnd)!);
    expect(mergeMarks([{ [key]: [200, 5] }, { [key]: [100, 9] }])[key]).toEqual([200, 5]);
  });

  it('takes when it ended as the failure\'s time, so a second stop with no new line counts again', () => {
    const first = { ...stoppedByFailure, endedAs: 'failed' as const, endedAt: 300 };
    const key = workflowSeenKey(runSeenRef(first)!);
    expect(unseenFailures([first], { [key]: 300 })).toEqual([]);
    const second = { ...first, endedAt: 5_000 };
    expect(failedAt(second)).toBe(5_000);
    expect(unseenFailures([second], { [key]: 300 })).toHaveLength(1);
  });
});

describe('the failed runs Factory overview lists', () => {
  const now = 200 + RECENT_FAILURES_MS;
  it('lists failures within the window, newest first, never a pass, a stop by a person or the pull request workflow', () => {
    const pr = { ...stoppedByFailure, id: 'p', workflow: { id: PR_WORKFLOW_ID, version: 1, name: 'Pull request' } };
    expect(recentFailures([failedEnd, stoppedByFailure, stoppedByUser, blocked, passed, pr], now).map((r) => r.id)).toEqual(['d', 'b', 'a']);
  });

  it('leaves out an older failure unless it still awaits acknowledgement', () => {
    expect(recentFailures([failedEnd], now + 1)).toEqual([]);
    expect(recentFailures([failedEnd], now + 1, new Set(['a'])).map((r) => r.id)).toEqual(['a']);
  });
});

describe('a failure cleared from the overview', () => {
  const now = 200 + RECENT_FAILURES_MS;
  const cleared = runClearedKey(runSeenRef(failedEnd)!);

  it('is neither listed nor counted while the clear reaches when it failed, even awaiting acknowledgement', () => {
    expect(failureCleared(failedEnd, { [cleared]: 200 })).toBe(true);
    expect(recentFailures([failedEnd, blocked], now, new Set(['a']), { [cleared]: 200 }).map((r) => r.id)).toEqual(['d']);
    expect(unseenFailures([failedEnd], { [cleared]: 200 })).toEqual([]);
  });

  it('comes back on Undo (a mark of 0) and when the run fails again later', () => {
    expect(recentFailures([failedEnd], now, new Set(), { [cleared]: 0 })).toHaveLength(1);
    expect(unseenFailures([failedEnd], { [cleared]: 0 })).toHaveLength(1);
    const again = { ...failedEnd, endedAt: 900 };
    expect(failureCleared(again, { [cleared]: 200 })).toBe(false);
    expect(recentFailures([again], now, new Set(), { [cleared]: 200 })).toHaveLength(1);
  });

  it('is a run mark owned by the lead, shared with the run as its acknowledgement is, and the later mark wins', () => {
    expect(isRunMark(cleared)).toBe(true);
    expect(seenOwner(cleared)).toBe('lead1');
    expect(runMarkKeys([failedEnd]).has(cleared)).toBe(true);
    expect(mergeMarks([{ [cleared]: [200, 5] }, { [cleared]: [0, 9] }])[cleared]).toEqual([0, 9]);
  });

  it('clears a failed run with no lead by a mark the run owns, still not counted as unseen', () => {
    const leadless = { ...failedEnd, lead: null };
    const key = runClearedKey(runClearRef(leadless));
    expect(failureMarks([leadless], ['a'])).toEqual([]);
    expect(failureMarks([leadless], ['a'], undefined, runClearRef)).toEqual([{ ref: runClearRef(leadless), revision: failedAt(leadless) }]);
    expect(isRunMark(key)).toBe(true);
    expect(seenOwner(key)).toBe('run:a');
    expect(runMarkKeys([leadless]).has(key)).toBe(true);
    expect(recentFailures([leadless], now, new Set(), {})).toHaveLength(1);
    expect(recentFailures([leadless], now, new Set(), { [key]: failedAt(leadless)! })).toEqual([]);
    expect(unseenFailures([leadless], {})).toEqual([]);
  });
});

describe('the runs Factory overview lists as recently completed', () => {
  it('lists the latest runs that ended done, newest first, never a failure, a stop, one under way or the pull request workflow', () => {
    const done = (id: string, endedAt: number) => run({ id, endedAt });
    const pr = { ...done('p', 9_000), workflow: { id: PR_WORKFLOW_ID, version: 1, name: 'Pull request' } };
    const going = run({ id: 'g', state: 'running', at: 's' });
    const listed = recentlyCompleted([done('x', 100), failedEnd, stoppedByUser, pr, going, done('y', 300), done('z', 200)]);
    expect(listed.map((r) => r.id)).toEqual(['y', 'z', 'x']);
  });

  it(`keeps at most ${RECENTLY_COMPLETED_MAX}`, () => {
    const many = Array.from({ length: 8 }, (_, i) => run({ id: `r${i}`, endedAt: 100 + i }));
    expect(recentlyCompleted(many).map((r) => r.id)).toEqual(['r7', 'r6', 'r5', 'r4', 'r3']);
  });

  it("lists the pull request workflow's own runs only where asked, for The Nest's page", () => {
    const workflow = { id: PR_WORKFLOW_ID, version: 1, name: 'Pull request' };
    const [finished, broken] = [run({ id: 'p', endedAt: 300, workflow }), { ...failedEnd, id: 'q', workflow }];
    expect(recentlyCompleted([finished, broken], undefined, true).map((r) => r.id)).toEqual(['p']);
    expect(recentFailures([finished, broken], 300, new Set(), null, true).map((r) => r.id)).toEqual(['q']);
    expect([...recentlyCompleted([finished]), ...recentFailures([broken], 300)]).toEqual([]);
  });
});
