// What a phone reads of the workflows: names, stages and what starts each; runs with their stage; bounded; never a
// prompt, a hook's id, what came in, or a reason holding a key; nothing of a project kept off Kestrel Connect.
import { describe, expect, it } from 'vitest';
import { WORKFLOW_ACTIONS, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { runMarkKeys } from './run-failures.ts';
import { PHONE_RUNS_MAX, phoneWorkflowsOf } from './phone-workflows.ts';

const def = (project: string): Workflow => ({
  name: 'Triage', project, on: [], start: 'look', limits: { stages: 10, minutes: 60 },
  stages: { look: { name: 'Look', does: { role: 'build' }, prompt: 'Read the secret runbook.', same: null, retries: 0, timeoutMinutes: 30, to: [] } } as unknown as Workflow['stages'],
});
const run = (n: number, project: string | null, reason: string | null = null): Run => ({
  id: `w${n}`, workflow: { id: 'f1', version: 1, name: 'Triage' }, def: def('example.com/app'), machine: 'dev-a', lead: 's1', project,
  input: { text: 'what came in', key: `k${n}` } as unknown as Run['input'], state: 'waiting', at: 'look', stages: {}, deadline: null, visits: 1, activeMs: 0, since: 0,
  startedAt: n, updatedAt: n, paused: null, held: null, reason, history: [], data: {}, route: null, wait: null, ask: null, quiet: false, inFactory: { id: 'fa', name: 'Shop' }, options: {}, answers: {}, startWait: null,
});

describe('a phone reads the workflows', () => {
  it('as names, stages and words, never what was written for the agents or what came in', () => {
    const key = ['sk-', 'ant-', 'a'.repeat(40)].join('');
    const factories = [{ id: 'fa', name: 'Shop', projects: ['example.com/app'], inputs: [
      { on: true, pin: { workflow: 'f1' }, words: 'An incoming address; always goes to Triage' },
      { on: false, pin: { workflow: 'f1' }, words: 'A ticket; always goes to Triage' },
      { on: true, pin: null, words: 'A schedule; goes to the foreman' },
    ] }];
    const out = phoneWorkflowsOf({ factories, workflows: [{ id: 'f1', def: def('example.com/app'), version: 3, factory: 'fa' }], runs: [run(1, 'p1', `Stopped: ${key}`)], missed: [{ factory: 'fa' }] });
    expect(out.factories).toEqual([{ id: 'fa', name: 'Shop', missed: 1 }]);
    expect(out.workflows).toEqual([{ id: 'f1', name: 'Triage', factory: 'fa', version: 3, project: 'example.com/app', start: 'look', stages: [{ id: 'look', name: 'Look', kind: 'role' }], starts: ['An incoming address; always goes to Triage'], missed: 0 }]);
    expect(out.runs[0]).toMatchObject({ id: 'w1', state: 'waiting', at: { id: 'look', name: 'Look' }, lead: 's1', reason: null });
    const text = JSON.stringify(out);
    for (const never of ['secret runbook', 'what came in', 'h_0123456789abcdef', 'X-Signature', key]) expect(text).not.toContain(never);
  });

  it('is bounded, and leaves out a project kept off Kestrel Connect', () => {
    const many = Array.from({ length: PHONE_RUNS_MAX + 5 }, (_, n) => run(n, n === 0 ? 'off' : 'p1'));
    const out = phoneWorkflowsOf({ workflows: [{ id: 'f1', def: def('example.com/off'), version: 1 }], runs: many }, (p) => p === 'off' || p === 'example.com/off');
    expect(out.workflows).toEqual([]);
    expect(out.runs).toHaveLength(PHONE_RUNS_MAX);
    expect(out.runs.some((w) => w.id === 'w0')).toBe(false);
    const keys = runMarkKeys(out.runs);
    expect(keys.has('pr-workflow:["s1","run:w0"]')).toBe(false);
    expect(keys.has('pr-workflow:["s1","run:w1"]')).toBe(true);
  });

  it('names the factories and which one each workflow and run is in, never one whose every project is kept off', () => {
    const factories = [
      { id: 'fa', name: 'Shop', projects: ['example.com/app'] },
      { id: 'fb', name: 'Hidden', projects: ['example.com/off'] },
      { id: 'fk', name: ['sk-', 'ant-', 'b'.repeat(40)].join(''), projects: ['example.com/app'] },
      { id: 'nest', name: 'The Nest', projects: [], builtIn: true as const },
    ];
    const out = phoneWorkflowsOf({ factories, workflows: [{ id: 'f1', def: def('example.com/app'), version: 1, factory: 'fa' }, { id: 'f2', def: def('all'), version: 1, factory: 'fb' }], runs: [run(1, 'p1')] }, (p) => p === 'example.com/off');
    expect(out.factories).toEqual([{ id: 'fa', name: 'Shop', missed: 0 }, { id: 'nest', name: 'The Nest', missed: 0 }]);
    expect(out.workflows.map((w) => [w.id, w.factory])).toEqual([['f1', 'fa'], ['f2', null]]);
    expect(out.runs[0]!.factory).toBe('fa');
  });

  it('carries what came in lately as first lines and decisions, never the rest, a key, or a kept-off project\'s', () => {
    const key = ['glpat-', 'a'.repeat(24)].join('');
    const arrival = (id: string, firstLine: string, project: string | null, at: number) => ({
      id, factory: 'fa', source: { kind: 'hook' as const, name: 'Errors', label: 'the address Errors' }, firstLine, at, updatedAt: at,
      decision: 'pinned' as const, by: 'input' as const, reason: null, routes: project ? [{ workflow: 'f1', workflowName: 'Triage', project }] : [], runs: [], machine: 'dev-a',
    });
    const out = phoneWorkflowsOf({
      factories: [{ id: 'fa', name: 'Shop', projects: ['example.com/app'] }], workflows: [], runs: [],
      arrivals: [arrival('a1', 'TypeError in checkout', 'example.com/app', 1), arrival('a2', `token ${key}`, null, 2), arrival('a3', 'Private', 'off', 3), { ...arrival('a4', 'Elsewhere', null, 4), factory: 'gone' }],
    }, (p) => p === 'off');
    expect(out.arrivals).toEqual([{ id: 'a1', factory: 'fa', from: 'Errors: the address Errors', firstLine: 'TypeError in checkout', decision: 'pinned', at: 1 }]);
  });

  it("carries the foremen's open questions as cards a phone answers, oldest first, never a key or a kept-off project's", () => {
    const key = ['glpat-', 'a'.repeat(24)].join('');
    const asked = (id: string, firstLine: string, reason: string, at: number) => ({
      id, factory: 'fa', source: { kind: 'hook' as const, name: 'Inbox', label: 'the address Inbox' }, firstLine, at, updatedAt: at,
      decision: 'asked' as const, by: 'foreman' as const, reason, routes: [], runs: [], machine: 'dev-a',
    });
    const out = phoneWorkflowsOf({
      factories: [{ id: 'fa', name: 'Shop', projects: ['example.com/app'] }], workflows: [], runs: [],
      arrivals: [asked('a2', 'Second', 'Which app?', 2), asked('a1', 'First', 'Ours?', 1), asked('a3', 'Third', `token ${key}`, 3), { ...asked('a4', 'Pinned', 'x', 4), decision: 'pinned' as const }],
      foremanCards: [{ arrival: 'a1', sessionId: 's-foreman', card: 'c1' }],
    });
    expect(out.questions).toEqual([
      { arrival: 'a1', factory: 'fa', from: 'Inbox: the address Inbox', firstLine: 'First', question: 'Ours?', sessionId: 's-foreman', card: 'c1' },
      { arrival: 'a2', factory: 'fa', from: 'Inbox: the address Inbox', firstLine: 'Second', question: 'Which app?', sessionId: null, card: null },
    ]);
  });
});

describe('a phone reads what a waiting run waits for, and which action a stage is (2026-12-17)', () => {
  const key = ['sk-', 'ant-', 'c'.repeat(40)].join('');
  const stage = (name: string, does: Record<string, unknown>) => ({ name, does, prompt: `Prompt ${key} secret`, same: null, retries: 0, timeoutMinutes: 30, to: [] });
  const actionsDef = (): Workflow => ({
    ...def('example.com/app'),
    stages: Object.fromEntries([
      ['look', stage('Look', { role: 'build' })],
      ['gate', stage('Approve', { gate: true })],
      ...WORKFLOW_ACTIONS.map((a) => [a, stage(`Do ${a}`, { action: a, channel: 'https://hooks.example.com/abc', body: `ticket body ${key}` })]),
    ]) as unknown as Workflow['stages'],
  });
  const waitingAt = (at: string, fields: Partial<Run>): Run => ({ ...run(1, 'p1'), def: actionsDef(), at, data: { value: `store value ${key}` }, ...fields });

  it('names every action stage by its action, and no other stage', () => {
    const out = phoneWorkflowsOf({ workflows: [{ id: 'f1', def: actionsDef(), version: 1 }], runs: [] });
    const stages = out.workflows[0]!.stages;
    for (const a of WORKFLOW_ACTIONS) expect(stages.find((s) => s.id === a)).toEqual({ id: a, name: `Do ${a}`, kind: 'action', action: a });
    expect(stages.find((s) => s.id === 'look')).toEqual({ id: 'look', name: 'Look', kind: 'role' });
    expect(stages.find((s) => s.id === 'gate')).toEqual({ id: 'gate', name: 'Approve', kind: 'gate' });
    for (const a of ['notify', 'wait', 'create-ticket', 'ticket-comment', 'propose-ticket-move', 'request-comment', 'request-label', 'store', 'open-request', 'merge-when-green']) expect(stages.some((s) => s.action === a)).toBe(true);
  });

  it('says a timer with when it resumes, a ticket card, a gate, a stage that asked, a request and the outside world, never the wait line', () => {
    const line = `Waiting: ${key} at https://hooks.example.com/abc`;
    const runs: Run[] = [
      waitingAt('wait', { id: 'timer', wait: { line, tone: 'working', until: 1_800_000_000_000 } }),
      waitingAt('create-ticket', { id: 'ticket', wait: { line, tone: 'needs-you' } }),
      waitingAt('gate', { id: 'gate' }),
      waitingAt('look', { id: 'asked', ask: { stage: 'look', session: 's2', line } as unknown as Run['ask'] }),
      waitingAt('look', { id: 'request', wait: { line, tone: 'working', session: 's2', left: null } }),
      waitingAt('watch-ci', { id: 'checks', wait: { line, tone: 'working' } }),
      waitingAt('look', { id: 'chain', wait: { line, tone: 'working', on: { run: 'w9' } } }),
      waitingAt('gate', { id: 'options', startWait: { answers: {}, at: 'look' } as unknown as Run['startWait'] }),
      { ...waitingAt('look', { id: 'running' }), state: 'running' },
    ];
    const out = phoneWorkflowsOf({ workflows: [], runs });
    const of = (id: string) => out.runs.find((r) => r.id === id)!;
    expect(of('timer').waiting).toEqual({ kind: 'timer', needsYou: false, until: 1_800_000_000_000 });
    expect(of('timer').at).toEqual({ id: 'wait', name: 'Do wait', action: 'wait' });
    expect(of('ticket').waiting).toEqual({ kind: 'ticket-card', needsYou: true });
    expect(of('ticket').at?.action).toBe('create-ticket');
    expect(of('gate').waiting).toEqual({ kind: 'gate', needsYou: true });
    expect(of('asked').waiting).toEqual({ kind: 'asked', needsYou: true });
    expect(of('request').waiting).toEqual({ kind: 'request', needsYou: false });
    expect(of('checks').waiting).toEqual({ kind: 'outside', needsYou: false });
    expect(of('chain').waiting).toEqual({ kind: 'workflow', needsYou: false });
    expect(of('options').waiting).toEqual({ kind: 'options', needsYou: true });
    expect(of('running').waiting).toBeUndefined();
    const text = JSON.stringify(out);
    for (const never of [key, 'hooks.example.com', 'ticket body', 'store value', 'Prompt', 'what came in', 'Waiting:']) expect(text).not.toContain(never);
  });
});
