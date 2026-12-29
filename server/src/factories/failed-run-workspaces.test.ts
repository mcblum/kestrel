// How long the worktree of a failed or stopped run is kept: the workflow's own time and the account's, runs that share
// one, a person or a guest at work in it, and the release tried again later.
import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EXPIRED_RELEASE_RETRY_MS, RETRY_WORKSPACE_GONE } from '../workflows/runner.ts';
import { KEPT_FOR_RETRY } from '@kestrel/agent-contract/delegation';
import { foremanTests, RETRY_WORKSPACE_KEEP_MS, quiet, DESKTOP, oneStage, world } from './foreman-test-support.ts';

foremanTests();

describe("a factory's foreman", () => {
  const failing = (more: Record<string, unknown> = {}) => ({
    ...oneStage('Probe'), quiet: true, ...more,
    stages: { build: { does: { command: 'echo Finding > "$KESTREL_REPORT_FILE"; exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'end', on: 'fail', when: 'Failed', as: 'failed' }] } },
  });
  const probe = (w: Awaited<ReturnType<typeof world>>, workflow: string) => w.runtime.workflowRunner.startArrival(
    { factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' }, { workflow, project: DESKTOP }, null);

  it('keeps no worktree of a failed scheduled run whose workflow keeps none, once its report is saved, and refuses Retry stage', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing({ keepFailedRunDays: 0 }), w.factory);
    const run = await probe(w, id);
    const lead = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!;
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'the worktree went with the run');
    expect(existsSync(lead.worktreePath!)).toBe(false);
    const [ended] = await w.runs();
    expect(ended).toMatchObject({ state: 'ended', endedAs: 'failed' });
    const [record] = await w.runtime.artifacts.list();
    expect((await w.runtime.artifacts.read(record!, record!.versions[0]!)).toString()).toContain('Finding');
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
    expect((await w.runs())[0]).toEqual(ended);
  });

  it('keeps the worktree when the report of a workflow that keeps none could not be saved', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing({ keepFailedRunDays: 0 }), w.factory);
    const save = vi.spyOn(w.runtime.artifacts, 'save').mockRejectedValue(new Error('disk full'));
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended' && save.mock.calls.length > 1, 'both saves failed');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    save.mockRestore();
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + EXPIRED_RELEASE_RETRY_MS + 1000);
    try {
      w.runtime.workflowRunner.keepTimeChanged();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'released once the report was saved');
    } finally {
      spy.mockRestore();
    }
    expect(await w.runtime.artifacts.list()).toHaveLength(1);
  });

  it('follows the account’s time where the workflow does not say, as soon as it changes, and the workflow’s own before it', async () => {
    const w = await world();
    const follows = await w.runtime.workflows.save(null, failing(), w.factory);
    const run = await probe(w, follows.id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    const own = await w.runtime.workflows.save(null, { ...failing({ keepFailedRunDays: 3 }), name: 'Kept' }, w.factory);
    const kept = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'kept', from: 'schedule', data: {}, id: 'kept' }, { workflow: own.id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs()).every((r) => r.state === 'ended'), 'both ended');
    // Switched off, it is kept however old it is; switched on again, the days count.
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: false });
    const first = (await w.runs()).find((r) => r.id === run.id)!;
    await w.workspace.runs.put({ ...first, endedAt: first.endedAt! - 400 * 24 * 60 * 60 * 1000 });
    await (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: true, failedRunDays: 0 });
    w.runtime.workflowRunner.keepTimeChanged();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'the account keeps none');
    expect(await w.workspace.storedDetail(kept.lead!)).toBeTruthy();
  });

  /** A run whose only stage is a session, which so leads it. */
  const agentFirst = (more: Record<string, unknown> = {}) => ({
    ...oneStage('Agent probe'), quiet: true, ...more,
    stages: { build: { does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'end', when: 'Failed', on: 'fail', as: 'failed' }] } },
  });
  type Pass = { runner: { run(): Promise<void> }; expiredRetryAt: Map<string, number> };
  const inside = (w: Awaited<ReturnType<typeof world>>) => w.runtime.workflowRunner as unknown as Pass;
  const later = async (ms: number, work: () => Promise<void>) => {
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + ms);
    try { await work(); } finally { spy.mockRestore(); }
  };
  /** Origin has what the repository's branches are cut from, so a checkout with nothing new in it is safe to remove. */
  const pushed = (w: Awaited<ReturnType<typeof world>>) => execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.desktop.folders[0]!.path });
  /** The clean-up reads the runtime's own clock. */
  const idleFor = (w: Awaited<ReturnType<typeof world>>, ms: number) => { (w.runtime as unknown as { now: () => number }).now = () => Date.now() + ms; };

  it('removes only the clean worktree of a session that led a failed scheduled run keeping none, with idle removal off', async () => {
    const w = await world();
    pushed(w);
    await w.runtime.cleanupPrefs.setAuto({ idle: false });
    const { id } = await w.runtime.workflows.save(null, agentFirst({ keepFailedRunDays: 0 }), w.factory);
    // Held back at first: the agent left a file that is not committed.
    let path = '';
    w.codex.script = async (turn) => {
      path = turn.options.directory;
      writeFileSync(join(path, 'left.txt'), 'x');
      await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Broken', summary: 'It is broken.' });
    };
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const sent = ended!.lead;
    expect(ended).toMatchObject({ endedAs: 'failed', stages: { build: { session: sent } } });
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect(existsSync(path)).toBe(true);
    // Once that is gone, the next look removes the folder and nothing else.
    unlinkSync(join(path, 'left.txt'));
    await later(2 * EXPIRED_RELEASE_RETRY_MS + 5000, () => inside(w).runner.run());
    expect(existsSync(path)).toBe(false);
    const after = (await w.workspace.state()).sessions.find((s) => s.id === sent)!;
    expect(after.worktreeRemoved).toBe(path);
    expect((await w.workspace.storedDetail(sent!))?.messages.length).toBeGreaterThan(0);
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
  });

  it('releases the worktree of a failed agent-led run that called a workflow which succeeded', async () => {
    const w = await world();
    pushed(w);
    await w.runtime.cleanupPrefs.setAuto({ idle: false });
    const child = await w.runtime.workflows.save(null, { ...oneStage('Child'), quiet: true, stages: { build: { does: { command: 'true' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const parent = await w.runtime.workflows.save(null, {
      ...agentFirst({ keepFailedRunDays: 0 }), stages: {
        build: { does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'call', when: 'Next' }] },
        call: { does: { workflow: child.id }, to: [{ stage: 'last', on: 'pass', when: 'OK' }] },
        last: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'end', on: 'fail', when: 'Failed', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'done', to: 'call', headline: 'Built', summary: 'Built.' }); };
    await probe(w, parent.id);
    await quiet(async () => (await w.runs()).length === 2 && (await w.runs()).every((r) => r.state === 'ended'), 'both runs ended');
    const [a, b] = await w.runs();
    expect(a!.lead).toBe(b!.lead);
    expect([a!.endedAs, b!.endedAs].sort()).toEqual(['done', 'failed']);
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect((await w.workspace.state()).sessions.find((s) => s.id === a!.lead)?.worktreeRemoved).toBeTruthy();
  });

  it('arms a retry when a successful child finishes after the failed agent-led run it shares a worktree with', async () => {
    const w = await world();
    pushed(w);
    await w.runtime.cleanupPrefs.setAuto({ idle: false });
    const go = join(w.dataDir, 'go');
    const child = await w.runtime.workflows.save(null, { ...oneStage('Child'), quiet: true, stages: { build: { does: { command: `while [ ! -f '${go}' ]; do sleep 0.05; done` }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const parent = await w.runtime.workflows.save(null, {
      ...agentFirst({ keepFailedRunDays: 0 }), stages: {
        build: { does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'call', when: 'Next' }] },
        call: { does: { workflow: child.id, waits: false }, to: [{ stage: 'last', on: 'pass', when: 'OK' }] },
        last: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'end', on: 'fail', when: 'Failed', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'done', to: 'call', headline: 'Built', summary: 'Built.' }); };
    const run = await probe(w, parent.id);
    const stateOf = async (own: boolean) => (await w.runs()).find((r) => (r.id === run.id) === own)?.state;
    await vi.waitFor(async () => expect([await stateOf(true), await stateOf(false)]).toEqual(['ended', 'running']), 10_000);
    const lead = (await w.runs())[0]!.lead!;
    const armed = vi.spyOn(inside(w).runner as unknown as { later(ms: number, ...rest: unknown[]): void }, 'later');
    writeFileSync(go, '');
    await quiet(async () => (await stateOf(false)) === 'ended', 'the child ended last');
    // Nothing else starts a pass: the runner's own timer comes back for it.
    expect(inside(w).expiredRetryAt.has(lead)).toBe(true);
    const wait = armed.mock.calls.at(-1)![0];
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(EXPIRED_RELEASE_RETRY_MS);
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect((await w.workspace.state()).sessions.find((s) => s.id === lead)?.worktreeRemoved).toBeTruthy();
  });

  it('releases a workspace two failed runs share when the later one’s time is up, with no other run ending', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing({ keepFailedRunDays: 1 }), w.factory);
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [first] = await w.runs();
    await w.workspace.runs.put({ ...first!, id: 'shares-the-lead', def: { ...first!.def, keepFailedRunDays: 7 } });
    const day = 24 * 60 * 60 * 1000;
    await later(2 * day, () => inside(w).runner.run());
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    await later(8 * day, async () => {
      await inside(w).runner.run();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'released when the last one was over');
    });
  });

  it('leaves the worktree of a session that led a failed scheduled run once a person has taken it up', async () => {
    const w = await world();
    pushed(w);
    const { id } = await w.runtime.workflows.save(null, agentFirst(), w.factory);
    w.codex.script = async (turn) => { if (!turn.text.includes('Thanks')) await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Broken', summary: 'It is broken.' }); };
    await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const lead = (await w.runs())[0]!.lead!;
    await w.runtime.reply(lead, 'Thanks, I will look.');
    await quiet(async () => (await w.workspace.state()).sessions.find((s) => s.id === lead)?.state === 'done', 'the reply ended');
    await w.runtime.cleanupPrefs.setAuto({ failedRunDays: 0 });
    await inside(w).runner.run();
    expect(existsSync((await w.workspace.state()).sessions.find((s) => s.id === lead)!.worktreePath!)).toBe(true);
  });

  it('keeps the worktree of a stopped scheduled run past the idle days and on a low disk, and retries in it', async () => {
    const w = await world();
    pushed(w);
    const { id } = await w.runtime.workflows.save(null, { ...oneStage('Stops'), quiet: true, stages: { build: { does: { command: 'test -f go' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'stopped', 'the run stopped');
    const path = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!.worktreePath!;
    idleFor(w, 8 * 24 * 60 * 60 * 1000);
    for (const ignoreIdle of [false, true]) {
      const outcome = await w.runtime.autoCleanup.now({ ignoreIdle, force: ignoreIdle, untilFree: false });
      expect(outcome.removed).not.toContain(run.lead);
      expect(outcome.kept.find((k) => k.sessionId === run.lead)?.why).toBe(KEPT_FOR_RETRY);
    }
    expect(existsSync(path)).toBe(true);
    writeFileSync(join(path, 'go'), '');
    await w.runtime.workflowRunner.control(run.id, { type: 'retry' });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the retry finished it');
    expect((await w.runs())[0]).toMatchObject({ endedAs: 'done' });
  });

  it('checks a removed worktree out again when a stopped run started by hand is retried', async () => {
    const w = await world();
    pushed(w);
    const { id } = await w.runtime.workflows.save(null, { ...oneStage('Stops'), stages: { build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Go', key: 'go', from: 'you', data: {}, id: 'go' }, { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'stopped', 'the run stopped');
    const path = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!.worktreePath!;
    idleFor(w, 8 * 24 * 60 * 60 * 1000);
    await w.runtime.autoCleanup.now({ ignoreIdle: false, force: false, untilFree: false });
    expect(existsSync(path)).toBe(false);
    await w.runtime.workflowRunner.control(run.id, { type: 'retry' });
    await quiet(async () => (await w.runs())[0]?.state === 'stopped' && (await w.runs())[0]!.history.length > 1, 'the stage ran again');
    expect(existsSync(path)).toBe(true);
    expect((await w.runs())[0]!.reason).not.toMatch(/no working folder/);
  });

  it('forgets a pending release once the worktree is kept again, so the runner does not wake for it', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing(), w.factory);
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const save = vi.spyOn(w.runtime.artifacts, 'named').mockRejectedValue(new Error('disk full'));
    await w.runtime.cleanupPrefs.setAuto({ failedRunDays: 0 });
    await inside(w).runner.run();
    expect([...inside(w).expiredRetryAt.keys()]).toEqual([run.lead]);
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: false });
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect(inside(w).expiredRetryAt.size).toBe(0);
    save.mockRestore();
    // Expired again later, it is released.
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: true });
    await inside(w).runner.run();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'released once its time counts again');
  });

  it('tries again to release an expired workspace a working guest held, once the guest is idle, with no other run ending', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' }); };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const guest = ended!.stages.investigate!.session!;
    expect((await w.workspace.state()).sessions.find((s) => s.id === guest)?.hostId).toBe(run.lead);
    // At expiry the investigating guest is working again: the workspace stays.
    await w.workspace.setState(guest, 'running');
    await w.workspace.runs.put({ ...ended!, endedAt: ended!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
    const kick = () => void (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    kick();
    await quiet(async () => true, 'the expiry pass');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    // The guest goes idle; the next pass after the retry delay releases it, though no scheduled run ends.
    await w.workspace.setState(guest, 'done');
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + EXPIRED_RELEASE_RETRY_MS + 1000);
    try {
      kick();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released once the guest was idle');
    } finally {
      spy.mockRestore();
    }
  });

  it('tries again to release an expired workspace whose guest had a reply being admitted at expiry, before it looked busy', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' }); };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const guest = ended!.stages.investigate!.session!;
    // The guest is idle ("done"), but a reply to it is being admitted, through the real admission boundary.
    let admitted!: () => void;
    const admission = w.runtime.asides.admit(guest, () => new Promise<void>((resolve) => { admitted = resolve; }));
    expect((await w.workspace.state()).sessions.find((s) => s.id === guest)?.state).toBe('done');
    await w.workspace.runs.put({ ...ended!, endedAt: ended!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
    const kick = () => void (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    kick();
    await quiet(async () => true, 'the expiry pass');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    // The reply was only admitted and left nothing: the next pass after the retry delay releases the workspace.
    admitted();
    await admission;
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + EXPIRED_RELEASE_RETRY_MS + 1000);
    try {
      kick();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released after the admission');
    } finally {
      spy.mockRestore();
    }
  });
});
