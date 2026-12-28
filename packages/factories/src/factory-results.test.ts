import { describe, expect, it } from 'vitest';
import type { AgentPart } from './agent-parts.ts';
import type { Run, RunEnding, StageTally } from '@kestrel/agent-contract/workflows';
import { agentHeadlineText, agentResults, DAY_MS, durationText, endingOf, failedStages, failurePoint, FEW_RUNS, headlineText, peerShareText, PEER_SHARE_MIN, periodLabel, periodRow, periodWindows, RESULTS_RUNS_MAX, runsEndedIn, stagesTable, untilOf, verificationOf, workflowResults } from './factory-results.ts';

const MIN = 60_000;
const UNTIL = Date.UTC(2026, 11, 17);
const STAGES = [{ id: 'design', name: 'Design' }, { id: 'build', name: 'Build' }, { id: 'publish', name: 'Publish' }];
const tally = (t: Partial<StageTally> = {}): StageTally => ({ workMs: 0, waitMs: 0, retries: 0, asked: 0, sentBack: 0, claimsTried: 0, claimsFailed: 0, ...t });

let n = 0;
function run(o: { ended?: number; as?: RunEnding; at?: string | null; total?: number; working?: number; stages?: Record<string, Partial<StageTally> | null>; workflow?: string; tallied?: boolean; state?: Run['state'] } = {}): Run {
  const ended = o.ended ?? UNTIL - DAY_MS;
  const total = o.total ?? 10 * MIN;
  const as = o.as ?? 'done';
  const stages = Object.fromEntries(Object.entries(o.stages ?? { design: {} }).map(([id, t]) => [id, { session: null, runs: 1, tries: 1, report: null, ...(t ? { tally: tally(t) } : {}) }]));
  return {
    id: `r${++n}`,
    workflow: { id: o.workflow ?? 'w1', version: 1, name: 'Ship' },
    def: { stages: { design: { name: 'Design' }, build: { name: 'Build' }, publish: { name: 'Publish' }, old: { name: 'Old stage' } } },
    state: o.state ?? (as === 'done' ? 'ended' : 'stopped'),
    at: o.at ?? (as === 'done' ? null : 'design'),
    history: [],
    stages,
    startedAt: ended - total,
    updatedAt: ended,
    endedAt: ended,
    endedAs: as,
    activeMs: o.working ?? total,
    ...(o.tallied === false ? {} : { tallied: true }),
  } as unknown as Run;
}

describe('the period', () => {
  it('splits at the boundary: a run ending at the start counts, one ending at the end does not', () => {
    const w = periodWindows(UNTIL, 7);
    expect(w.now.start).toBe(UNTIL - 7 * DAY_MS);
    expect(w.before.end).toBe(w.now.start);
    const runs = [run({ ended: w.now.start }), run({ ended: UNTIL }), run({ ended: w.now.start - 1 })];
    expect(runsEndedIn(runs, 'w1', w.now).runs.map((r) => r.id)).toEqual([runs[0]!.id]);
    expect(runsEndedIn(runs, 'w1', w.before).runs.map((r) => r.id)).toEqual([runs[2]!.id]);
  });

  it('counts only ended or stopped runs of the workflow, and caps what it reads', () => {
    const w = periodWindows(UNTIL, 28).now;
    expect(runsEndedIn([run({ state: 'running' }), run({ workflow: 'w2' })], 'w1', w).runs).toEqual([]);
    const many = Array.from({ length: RESULTS_RUNS_MAX + 1 }, () => run());
    const read = runsEndedIn(many, 'w1', w);
    expect(read.runs).toHaveLength(RESULTS_RUNS_MAX);
    expect(read.capped).toBe(true);
  });

  it('is labelled in dates, one month written once', () => {
    expect(periodLabel({ start: new Date(2026, 10, 19).getTime(), end: new Date(2026, 11, 17).getTime() })).toBe('Nov 19 – Dec 16');
    expect(periodLabel({ start: new Date(2026, 11, 10).getTime(), end: new Date(2026, 11, 17).getTime() })).toBe('Dec 10 – 16');
  });

  it('takes a period end only near now', () => {
    expect(untilOf(String(UNTIL), UNTIL - DAY_MS)).toBe(UNTIL);
    expect(untilOf(String(UNTIL + 5 * DAY_MS), UNTIL)).toBe(UNTIL);
    expect(untilOf('nonsense', UNTIL)).toBe(UNTIL);
  });
});

describe('the period row and the headline', () => {
  it('counts done, failed and stopped and gives median times per run', () => {
    const row = periodRow([run({ total: 10 * MIN, working: 8 * MIN }), run({ as: 'failed', total: 20 * MIN, working: 10 * MIN }), run({ as: 'stopped', total: 60 * MIN, working: 30 * MIN })], periodWindows(UNTIL, 7).now);
    expect(row).toMatchObject({ runs: 3, done: 1, failed: 1, stopped: 1, totalMs: 20 * MIN, workingMs: 10 * MIN, waitingMs: 10 * MIN });
    expect(periodRow([run({ total: 10 * MIN }), run({ total: 20 * MIN })], periodWindows(UNTIL, 7).now).totalMs).toBe(15 * MIN);
  });

  it('reads an older stopped run as failed only when its last line failed there', () => {
    const base = { state: 'stopped' as const, at: 'build', endedAs: undefined };
    expect(endingOf({ ...base, history: [{ stage: 'build', at: 0, outcome: 'timed out', to: null, summary: '' }] })).toBe('failed');
    expect(endingOf({ ...base, history: [{ stage: 'design', at: 0, outcome: 'done', to: 'build', summary: '' }] })).toBe('stopped');
    expect(endingOf({ state: 'running', at: 'build', history: [] })).toBeNull();
  });

  it('reads a run that reached the end past a stage whose last visit failed as failed, and one tried again until it passed as done', () => {
    const step = (stage: string, outcome: 'exited' | 'passed' | 'done' | 'failed', to: string | null) => ({ stage, at: 0, outcome, to, summary: '' });
    const ended = { state: 'ended' as const, at: null };
    expect(endingOf({ ...ended, history: [step('check', 'exited', 'investigate'), step('investigate', 'done', 'end')] })).toBe('failed');
    expect(endingOf({ ...ended, history: [step('check', 'exited', 'check'), step('check', 'passed', 'end')] })).toBe('done');
    expect(endingOf({ ...ended, history: [step('check', 'passed', 'end')] })).toBe('done');
    expect(endingOf({ ...ended, endedAs: 'failed', history: [step('check', 'passed', 'end')] })).toBe('failed');
  });

  it('takes a way marked done at its word, and names the stages that failed on the way', () => {
    const step = (stage: string, outcome: 'passed' | 'done' | 'failed', to: string | null) => ({ stage, at: 0, outcome, to, summary: '' });
    const history = [step('fix', 'done', 'review'), step('review', 'failed', 'revise'), step('revise', 'done', 'recheck'), step('recheck', 'done', 'deploy'), step('deploy', 'passed', 'end')];
    const ended = { state: 'ended' as const, at: null, endedAs: 'done' as const, history };
    expect(endingOf(ended)).toBe('failed');
    expect(endingOf({ ...ended, endedWell: true })).toBe('done');
    expect(failurePoint(ended)).toBe('review');
    expect(failedStages(ended)).toEqual(['review']);
    const again = [step('check', 'failed', 'check'), step('check', 'passed', 'end')];
    expect(failurePoint({ history: again })).toBeNull();
    expect(failedStages({ history: again })).toEqual(['check']);
  });

  it('gives a rate and its change from FEW_RUNS runs, the counts below', () => {
    const at = (days: number) => UNTIL - days * DAY_MS;
    const now = [...Array.from({ length: 9 }, () => run({ ended: at(1) })), run({ ended: at(1), as: 'failed' })];
    const before = [...Array.from({ length: 8 }, () => run({ ended: at(10) })), run({ ended: at(10), as: 'failed' }), run({ ended: at(10), as: 'stopped' })];
    const r = workflowResults({ workflowId: 'w1', stages: STAGES, runs: [...now, ...before], days: 7, until: UNTIL });
    expect(r.few).toBe(false);
    expect(headlineText(r.headline)).toBe('90% done · up 10 percentage points');
    const few = workflowResults({ workflowId: 'w1', stages: STAGES, runs: now.slice(0, FEW_RUNS - 2).concat(now.slice(-1)), days: 7, until: UNTIL });
    expect(few.few).toBe(true);
    expect(headlineText(few.headline)).toBe('8 done · 1 failed');
    expect(few.runs).toHaveLength(FEW_RUNS - 1);
    expect(few.verification).toBeNull();
    expect(headlineText(workflowResults({ workflowId: 'w1', stages: STAGES, runs: now, days: 7, until: UNTIL }).headline)).toBe('90% done');
    expect(headlineText(workflowResults({ workflowId: 'w1', stages: STAGES, runs: [], days: 7, until: UNTIL }).headline)).toBe('No runs');
  });

  it('says a fall, a point and no change', () => {
    expect(headlineText({ kind: 'rate', percent: 80, change: -4 })).toBe('80% done · down 4 percentage points');
    expect(headlineText({ kind: 'rate', percent: 81, change: 1 })).toBe('81% done · up 1 percentage point');
    expect(headlineText({ kind: 'rate', percent: 80, change: 0 })).toBe('80% done · same as the period before');
  });
});

describe('the Stages table', () => {
  it('counts each run once per stage reached, sums retries, asks and send-backs, and takes median times', () => {
    const runs = [
      run({ stages: { design: { workMs: 4 * MIN, waitMs: 2 * MIN, asked: 2, sentBack: 1 }, build: { workMs: 20 * MIN, retries: 2 } } }),
      run({ stages: { design: { workMs: 6 * MIN, asked: 1 }, build: { workMs: 22 * MIN, retries: 1 } }, as: 'failed', at: 'build' }),
      run({ stages: { design: { workMs: 10 * MIN, waitMs: 6 * MIN } } }),
    ];
    const rows = stagesTable(STAGES, runs, true);
    expect(rows.map((r) => [r.id, r.runs])).toEqual([['design', 3], ['build', 2], ['publish', 0]]);
    expect(rows[0]).toMatchObject({ retries: 0, asked: 3, sentBack: 1, workingMs: 6 * MIN, waitingMs: 2 * MIN, failures: 0 });
    expect(rows[1]).toMatchObject({ retries: 3, failures: 1, workingMs: 21 * MIN });
    expect(rows[2]).toMatchObject({ retries: null, workingMs: null, top: [] });
  });

  it('marks the highest value of each column, every row of a tie, never a zero, and nothing with few runs', () => {
    const runs = [run({ stages: { design: { retries: 2, workMs: 5 * MIN + 10_000 } } }), run({ stages: { build: { retries: 2, workMs: 5 * MIN } } })];
    const rows = stagesTable(STAGES, runs, true);
    expect(rows[0]!.top).toEqual(['retries', 'workingMs']);
    expect(rows[1]!.top).toEqual(['retries', 'workingMs']);
    expect(rows[2]!.top).toEqual([]);
    expect(stagesTable(STAGES, runs, false).every((r) => r.top.length === 0)).toBe(true);
  });

  it('lists a stage only an older version had, and leaves runs from before tallies out of the stage columns', () => {
    const rows = stagesTable(STAGES, [run({ stages: { old: { asked: 1 } } }), run({ tallied: false, stages: { design: null } })], true);
    expect(rows.map((r) => r.name)).toEqual(['Design', 'Build', 'Publish', 'Old stage']);
    expect(rows[0]).toMatchObject({ runs: 1, asked: null, workingMs: null });
    const r = workflowResults({ workflowId: 'w1', stages: STAGES, runs: [run({ tallied: false, stages: { design: null } })], days: 7, until: UNTIL });
    expect(r.untallied).toBe(1);
    expect(r.runs[0]).toMatchObject({ retries: null, asked: null });
  });
});

describe('the Verification line', () => {
  it('sums claims tried and failed', () => {
    expect(verificationOf([run({ stages: { design: { claimsTried: 5, claimsFailed: 1 } } }), run({ stages: { build: { claimsTried: 3 } } })])).toEqual({ tried: 8, failed: 1, worked: 7 });
    expect(verificationOf([run()])).toBeNull();
  });
});

describe('durations', () => {
  it('says minutes, then hours and minutes', () => {
    expect(durationText(0)).toBe('0m');
    expect(durationText(51 * MIN)).toBe('51m');
    expect(durationText(62 * MIN)).toBe('1h 02m');
    expect(durationText(null)).toBe('—');
  });
});

describe("an agent's Results", () => {
  const part = (agent: string, o: Partial<AgentPart> = {}): AgentPart => ({ session: `s${++n}`, machine: 'm', agent, version: 1, project: null, at: UNTIL - DAY_MS, doneAt: UNTIL - DAY_MS, done: true, sentBack: 0, findings: 0, rounds: 0, fallback: 0, tokens: 0, claimsTried: 0, claimsFailed: 0, ...o });
  const agents = [
    { id: 'a', def: { name: 'Kestrel Design', role: 'design', factory: 'f1', scope: 'all' } },
    { id: 'b', def: { name: 'Product Design', role: 'design', factory: null, scope: 'repo-1' } },
    { id: 'c', def: { name: 'Mobile Design', role: 'design', factory: 'f1', scope: 'all' } },
    { id: 'd', def: { name: 'Builder', role: 'build', factory: 'f1', scope: 'all' } },
    { id: 'e', def: { name: 'Elsewhere', role: 'design', factory: 'f2', scope: 'all' } },
  ];
  const factories = [{ id: 'f1', projects: ['repo-1'] }, { id: 'f2', projects: [] }];

  it('counts a part sent back twice once, and the period before', () => {
    const parts = [part('a', { sentBack: 2 }), part('a', { findings: 3 }), part('a', { claimsTried: 4, claimsFailed: 1 }), part('a', { done: false }), part('a', { doneAt: UNTIL - 10 * DAY_MS })];
    const r = agentResults({ agent: agents[0]!, agents, factories, parts, roleName: 'Design', days: 7, until: UNTIL });
    expect(r.now).toMatchObject({ completed: 3, sentBack: 2, claimsTried: 4, claimsFailed: 1 });
    expect(r.before.completed).toBe(1);
    expect(agentHeadlineText(r.now)).toBe('2 of 3 parts sent back');
  });

  it('compares the agents of its role in its factory, the share only from PEER_SHARE_MIN parts', () => {
    const parts = [
      ...Array.from({ length: PEER_SHARE_MIN }, (_, i) => part('a', { sentBack: i < 2 ? 1 : 0 })),
      ...Array.from({ length: PEER_SHARE_MIN - 1 }, () => part('c', { sentBack: 1 })),
      ...Array.from({ length: 20 }, (_, i) => part('b', { sentBack: i < 4 ? 1 : 0 })),
    ];
    const r = agentResults({ agent: agents[0]!, agents, factories, parts, roleName: 'Design', days: 28, until: UNTIL });
    expect(r.peers.map((p) => [p.name, peerShareText(p)])).toEqual([['Product Design', '20%'], ['Kestrel Design', '20%'], ['Mobile Design', 'Too few parts']]);
  });
});
