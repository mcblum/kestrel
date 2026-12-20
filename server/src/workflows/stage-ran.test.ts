// What each try of a session stage ran on and spent (shared/stage-ran.ts), as the runner records it on the run: the
// coding agent, model and effort when the try begins, the spend since then on the line that ends it, a new try's own,
// none for a command or a gate, a stopped try's on its stage's record, and an older run read back without any.
import { beforeEach, describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { asRun } from '@kestrel/agent-contract/shared/workflow-run';
import { spendSince, spendWords, modelWords, stageRunningOf, type SessionSpend, type StageRan } from '@kestrel/agent-contract/shared/stage-ran';
import { WorkflowsBook } from './book.ts';
import { WorkflowRunner } from './runner.ts';
import { FakeHost } from './test-host.ts';
import { WorkflowsService } from './service.ts';
import { Runs } from './runs.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });

/** Build, a command, review (which may send it back to build) and a gate. */
const definition = {
  name: 'Fix it',
  start: 'build',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Fix the bug.', retries: 1, to: [{ stage: 'tests' }] },
    tests: { does: { command: 'pnpm test' }, retries: 0, to: [{ stage: 'review', on: 'pass' }] },
    review: { does: { role: 'review' }, prompt: 'Review it.', retries: 0, to: [{ stage: 'build', when: 'Something to fix.' }, { stage: 'ship', when: 'Good.' }] },
    ship: { does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'end', when: 'Yes' }] },
  },
  limits: { stages: 20, minutes: 120 },
};

/** A host whose sessions run on what a test says and have spent what it says. */
class SpendingHost extends FakeHost {
  ran = new Map<string, StageRan>();
  usage = new Map<string, SessionSpend>();
  stageRan = async (session: string) => {
    const ran = this.ran.get(session) ?? (session === 's2' ? { agent: 'codex' as const, model: 'gpt-6.2-sol' } : { agent: 'claude' as const, model: 'claude-opus-5-5', effort: 'high' });
    return { ran, usage: this.usage.get(session) ?? null };
  };
}

describe('what a stage ran on', () => {
  let host: SpendingHost;
  let background: Background;
  let service: WorkflowsService;
  let runner: WorkflowRunner;

  beforeEach(async () => {
    const db = memoryPersistence();
    host = new SpendingHost();
    background = new Background();
    service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
    let ids = 0;
    runner = new WorkflowRunner(service, host, background, () => `w${++ids}`);
    await service.save(null, definition);
  });

  const settle = () => background.quiesce();
  const current = async () => (await service.runs.get('w1'))!;
  const reportAndEnd = async (session: string, outcome: 'done' | 'failed', to?: string) => {
    await runner.report(session, { outcome, to, headline: 'Reported', summary: `${session} ${outcome}` });
    runner.turnEnded(session, null);
    await settle();
  };

  it('records the agent, model and effort when the stage session starts, and the spend of the try on its line', async () => {
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    expect((await current()).stages.build!.ran).toEqual({ agent: 'claude', model: 'claude-opus-5-5', effort: 'high', from: { input: 0, output: 0 } });
    host.usage.set('s1', { costUsd: 0.42, tokens: { input: 12_000, output: 3_000 } });
    await reportAndEnd('s1', 'done', 'tests');
    const run = await current();
    expect(run.history[0]).toMatchObject({ stage: 'build', outcome: 'done', ran: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' }, usage: { input: 12_000, output: 3_000, costUsd: 0.42 } });
    // The command ran no model: its line has neither.
    const tests = run.history.find((h) => h.stage === 'tests')!;
    expect(tests.ran).toBeUndefined();
    expect(tests.usage).toBeUndefined();
  });

  it('records cost only for an agent that reports it (Codex: tokens alone)', async () => {
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await reportAndEnd('s1', 'done', 'tests');
    host.usage.set('s2', { costUsd: 0, tokens: { input: 900, output: 100 } });
    await reportAndEnd('s2', 'done', 'ship');
    const review = (await current()).history.find((h) => h.stage === 'review')!;
    expect(review.ran).toEqual({ agent: 'codex', model: 'gpt-6.2-sol' });
    expect(review.usage).toEqual({ input: 900, output: 100 });
    // The gate's answer is no try of a session.
    await runner.control('w1', { type: 'answer', stage: 'ship', to: 'end' });
    await settle();
    expect((await current()).history.at(-1)).toMatchObject({ stage: 'ship', outcome: 'answered' });
    expect((await current()).history.at(-1)!.ran).toBeUndefined();
  });

  it('records each visit on its own: a stage come round again runs on what its session runs on then, its spend counted from then', async () => {
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    host.usage.set('s1', { costUsd: 0.5, tokens: { input: 10_000, output: 1_000 } });
    await reportAndEnd('s1', 'done', 'tests');
    // Review sends it back; meanwhile the build session was moved to another model.
    host.ran.set('s1', { agent: 'claude', model: 'claude-sonnet-5-5' });
    await reportAndEnd('s2', 'done', 'build');
    expect((await current()).stages.build!.ran).toEqual({ agent: 'claude', model: 'claude-sonnet-5-5', from: { input: 10_000, output: 1_000, costUsd: 0.5 } });
    host.usage.set('s1', { costUsd: 0.75, tokens: { input: 14_000, output: 1_600 } });
    await reportAndEnd('s1', 'done', 'tests');
    const builds = (await current()).history.filter((h) => h.stage === 'build');
    expect(builds.map((h) => [h.ran?.model, h.ran?.effort, h.usage])).toEqual([
      ['claude-opus-5-5', 'high', { input: 10_000, output: 1_000, costUsd: 0.5 }],
      ['claude-sonnet-5-5', undefined, { input: 4_000, output: 600, costUsd: 0.25 }],
    ]);
  });

  it('records a failed try and its retry separately, and a try that spent nothing has no usage', async () => {
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    host.usage.set('s1', { costUsd: 0.1, tokens: { input: 2_000, output: 200 } });
    await reportAndEnd('s1', 'failed');
    expect((await current()).stages.build!.ran!.from).toEqual({ input: 2_000, output: 200, costUsd: 0.1 });
    await reportAndEnd('s1', 'done', 'tests');
    const builds = (await current()).history.filter((h) => h.stage === 'build');
    expect(builds.map((h) => h.outcome)).toEqual(['failed', 'done']);
    expect(builds[0]!.usage).toEqual({ input: 2_000, output: 200, costUsd: 0.1 });
    expect(builds[1]!.ran).toMatchObject({ agent: 'claude' });
    expect(builds[1]!.usage).toBeUndefined();
  });

  it('keeps a stopped try\'s spend on its stage\'s record, and a retry begins it again', async () => {
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    host.usage.set('s1', { costUsd: 0.2, tokens: { input: 3_000, output: 300 } });
    await runner.control('w1', { type: 'stop', reason: 'Not now.' });
    await settle();
    expect((await current()).stages.build!.ran!.spent).toEqual({ input: 3_000, output: 300, costUsd: 0.2 });
    await runner.control('w1', { type: 'retry' });
    await settle();
    const ran = (await current()).stages.build!.ran!;
    expect(ran.spent).toBeUndefined();
    expect(ran.from).toEqual({ input: 3_000, output: 300, costUsd: 0.2 });
  });

  it('records nothing where the host cannot say what a session runs on', async () => {
    host.stageRan = async () => null as never;
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await reportAndEnd('s1', 'done', 'tests');
    const run = await current();
    expect(run.stages.build!.ran).toBeUndefined();
    expect(run.history[0]!.ran).toBeUndefined();
  });

  it('reads back a stored run with what it ran on, and an older run without it', async () => {
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    host.usage.set('s1', { costUsd: 0.42, tokens: { input: 12_000, output: 3_000 } });
    await reportAndEnd('s1', 'done', 'tests');
    const stored = JSON.parse(JSON.stringify(await current()));
    const read = asRun(stored)!;
    expect(read.history[0]).toMatchObject({ ran: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' }, usage: { input: 12_000, output: 3_000, costUsd: 0.42 } });
    expect(read.stages.build!.ran).toMatchObject({ agent: 'claude', from: { input: 0, output: 0 } });
    // A run from before this records none: nothing is guessed.
    for (const h of stored.history) { delete h.ran; delete h.usage; }
    for (const s of Object.values(stored.stages) as Record<string, unknown>[]) delete s.ran;
    const older = asRun(stored)!;
    expect(older.history.every((h) => h.ran === undefined && h.usage === undefined)).toBe(true);
    expect(Object.values(older.stages).every((s) => s.ran === undefined)).toBe(true);
    // Another shape is dropped, not shown.
    stored.history[0].ran = { agent: 'someone', model: 'x' };
    stored.history[0].usage = { input: 1, output: 1 };
    expect(asRun(stored)!.history[0]!.usage).toBeUndefined();
    expect(stageRunningOf({ agent: 'opencode', model: 7 })).toEqual({ agent: 'opencode', model: '', from: { input: 0, output: 0 } });
  });
});

describe('a try\'s spend in words', () => {
  it('counts only what was spent since the try began, cost only where the agent reports it', () => {
    expect(spendSince('opencode', { input: 10, output: 5, costUsd: 0.01 }, { input: 1_510, output: 205, costUsd: 0.05 })).toEqual({ input: 1_500, output: 200, costUsd: 0.04 });
    expect(spendSince('codex', { input: 0, output: 0 }, { input: 10, output: 5, costUsd: 3 })).toEqual({ input: 10, output: 5 });
    expect(spendSince('claude', { input: 10, output: 5, costUsd: 1 }, { input: 10, output: 5, costUsd: 1 })).toBeNull();
    expect(spendWords({ input: 48_200, output: 6_150, costUsd: 0.37 })).toMatch(/in · .+ out · \$0\.37$/);
    expect(spendWords({ input: 900, output: 100 })).not.toContain('$');
    expect(modelWords({ effort: 'high' }, 'Opus 5.5')).toBe('Opus 5.5 · High effort');
    expect(modelWords({}, 'Default')).toBe('Default');
  });
});
