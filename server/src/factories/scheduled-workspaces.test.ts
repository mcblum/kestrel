// The workspace of a scheduled run: deleted once the run is over, archived when its workflow asks for that, and kept for
// Retry stage when the run failed.
import { execFileSync } from 'node:child_process';
import type { Run as WorkflowRun } from '@kestrel/agent-contract/workflows';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RETRY_WORKSPACE_GONE } from '../workflows/runner.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { foremanTests, RETRY_WORKSPACE_KEEP_MS, quiet, DESKTOP, oneStage, world } from './foreman-test-support.ts';

foremanTests();

describe("a factory's foreman", () => {
  it.each([false, true])('deletes a scheduled workspace and keeps the run, with findings only for explicit failure (%s)', async failed => {
    const w = await world(failed ? sqlitePersistence(':memory:') : memoryPersistence());
    const saved = await w.runtime.workflows.save(null, {
      ...oneStage('Scheduled probe'), quiet: true,
      stages: { build: { does: { command: failed ? 'echo Finding > "$KESTREL_REPORT_FILE"; echo private-output; exit 1' : 'exit 1' },
        to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'end', when: 'Handled', on: 'fail', ...(failed ? { as: 'failed' } : {}) }] } },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: saved.id, project: DESKTOP }, null);
    const lead = (await w.workspace.state()).sessions.find(s => s.id === run.lead)!;
    const prepared = w.runtime.recordOf(lead.id)!;
    expect(lead.filing.status).toBe('hidden');
    expect(lead.worktreePath).toBeTruthy();
    if (failed) {
      // Ended as failed at its stage: kept for Retry stage until its time is up, then released by the next sweep.
      await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
      await w.runtime.workflowRunner.boot();
      expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
      // Its findings are published when it fails, not held back with the workspace.
      expect((await w.runtime.workflowArtifacts.ofRun((await w.runs())[0]!)).made).toHaveLength(1);
      const [kept] = await w.runs();
      await w.workspace.runs.put({ ...kept!, endedAt: kept!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
      await w.runtime.workflowRunner.boot();
    }
    await quiet(async () => !(await w.workspace.storedDetail(lead.id)), 'scheduled workspace deleted');
    expect(prepared.persistTimer).toBeNull();
    expect(existsSync(lead.worktreePath!)).toBe(false);
    const state = await w.workspace.state();
    expect([...state.sessions, ...state.archived.sessions].some(s => s.id === lead.id)).toBe(false);
    const [ended] = await w.runs();
    expect(ended!.state).toBe('ended');
    expect((await w.runtime.workflowArtifacts.ofRun(ended!)).made).toHaveLength(failed ? 1 : 0);
    if (failed) {
      const [record] = await w.runtime.artifacts.list();
      const text = (await w.runtime.artifacts.read(record!, record!.versions[0]!)).toString();
      expect(text).toContain('Finding');
      expect(text).not.toContain('private-output');
    }
  });

  it('reclaims a legacy scheduled checkout on boot only after all runs finish and the checkout is clean', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), stages: { build: { does: { command: 'echo ok' }, to: [{ stage: 'end' }] } },
    }, w.factory);
    // Older versions used the same prepareOnly lead as a hand-started command. No new purpose marker.
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Probe', key: 'probe', from: 'you', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended');
    const lead = (await w.workspace.state()).sessions.find(s => s.id === run.lead)!;
    const [ended] = await w.runs();
    await w.runtime.workflowRunner.boot();
    expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
    const scheduled = { ...ended!, input: { ...ended!.input, kind: 'schedule' as const } };
    await w.workspace.runs.put(scheduled);
    const child = { ...scheduled, id: 'child' };
    await w.workspace.runs.put({ ...child, state: 'paused' });
    await w.runtime.workflowRunner.boot();
    expect(existsSync(lead.worktreePath!)).toBe(true);
    await w.workspace.runs.put(child);
    const file = join(lead.worktreePath!, 'keep.txt');
    writeFileSync(file, 'local work');
    await w.runtime.workflowRunner.boot();
    expect(existsSync(file)).toBe(true);
    expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
    unlinkSync(file);
    await w.runtime.workflowRunner.boot();
    expect(existsSync(lead.worktreePath!)).toBe(false);
    expect(await w.workspace.storedDetail(lead.id)).toBeNull();
    expect(await w.runs()).toHaveLength(2);
  });

  it('urgent clean-up between preparing a run\'s own lead and storing it leaves the new checkout alone', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Check the workspace'),
      stages: { build: { does: { command: 'test -d src || git rev-parse --show-toplevel' }, to: [{ stage: 'end', when: 'There', on: 'pass' }, { stage: 'end', when: 'Gone', on: 'fail', as: 'failed' }] } },
    }, w.factory);
    // Everything the new branch starts from is on origin: nothing but this protection keeps its checkout.
    execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.desktop.folders[0]!.path, stdio: 'pipe' });
    const host = (w.runtime.workflowRunner as unknown as { host: { prepareLead: (run: WorkflowRun) => Promise<{ lead: string; release?: () => void }> } }).host;
    const prepare = host.prepareLead;
    const between: { lead: string; worktree: string | null; removed: string[] }[] = [];
    host.prepareLead = async (run) => {
      const prepared = await prepare(run);
      const worktree = (await w.workspace.state()).sessions.find((s) => s.id === prepared.lead)?.worktreePath ?? null;
      // Published and idle, not yet the run's lead: what the disk-low pass looks at.
      const outcome = await w.runtime.autoCleanup.now({ ignoreIdle: true, force: true, untilFree: false });
      between.push({ lead: prepared.lead, worktree, removed: outcome.removed });
      return prepared;
    };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Probe', key: 'probe', from: 'you', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs()).find((r) => r.id === run.id)?.state === 'ended', 'the command ran');
    expect(between).toEqual([{ lead: run.lead, worktree: expect.any(String), removed: [] }]);
    expect(existsSync(between[0]!.worktree!)).toBe(true);
    expect((await w.runs()).find((r) => r.id === run.id)?.history.at(-1)).toMatchObject({ stage: 'build', outcome: 'passed', to: 'end' });
  });

  it('archives a successful command-only workflow’s own prepared session when requested', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('File the workspace'), archiveOnSuccess: true,
      stages: { build: { does: { command: 'echo ready' }, to: [{ stage: 'end', on: 'pass' }] } },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Probe', key: 'probe', from: 'you', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.workspace.state()).archived.sessions.some(s => s.id === run.lead), 'prepared session archived');
    expect((await w.workspace.storedDetail(run.lead!))?.workflowLead).toBe(true);
  });

  it.each([true, false])('archives only an opted-in workflow’s own successful stage, including an input lead (%s)', async fromSession => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('File checks'), archiveOnSuccess: true, quiet: fromSession,
    }, w.factory);
    const caller = fromSession ? await w.runtime.start({ agent: 'claude', projectId: w.desktop.id, prompt: 'Order checks' }) : null;
    if (caller) await w.runtime.idle(caller.id);
    const run = caller
      ? await w.runtime.workflowRunner.start(id, caller.id, 'Check')
      : await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Check', key: 'check', from: 'schedule', data: {}, id: 'check' },
          { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.workspace.state()).archived.sessions.length === 1, 'stage archived without approval');
    const ended = await w.workspace.runs.get(run.id);
    expect(ended?.state).toBe('ended');
    const stage = ended!.stages.build!.session!;
    const state = await w.workspace.state();
    expect(state.archived.sessions.map(s => s.id)).toEqual([stage]);
    if (caller) expect(state.sessions.some(s => s.id === caller.id)).toBe(true);
    else expect(ended?.lead).toBe(stage);
    await w.workspace.setArchived('session', stage, false);
    await w.runtime.workflowRunner.boot();
    expect((await w.workspace.state()).sessions.some(s => s.id === stage)).toBe(true);
  });

  it('keeps the workspace of a scheduled run that ended as failed and can retry, and Retry stage runs again in it, on its branch', async () => {
    const w = await world();
    const saved = await w.runtime.workflows.save(null, {
      ...oneStage('Scheduled probe'), quiet: true,
      stages: { build: { does: { command: 'git rev-parse --abbrev-ref HEAD; exit 1' },
        to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'end', when: 'Handled', on: 'fail', as: 'failed' }] } },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: saved.id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    await w.runtime.workflowRunner.boot();
    const lead = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!;
    // Kept, as a stopped run's is: its branch and anything on it are there for the retry.
    expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
    expect(existsSync(lead.worktreePath!)).toBe(true);
    expect(await w.runtime.workflowRunner.control(run.id, { type: 'retry' })).toMatchObject({ state: 'running', at: 'build', lead: lead.id });
    await quiet(async () => (await w.runs())[0]!.state === 'ended', 'the retry ended');
    const [after] = await w.runs();
    expect(after!.history.filter((h) => h.stage === 'build').map((h) => h.summary)).toEqual([expect.stringContaining(lead.branch!), expect.stringContaining(lead.branch!)]);
  });

  it('keeps a scheduled run\'s workspace and its investigating session for Retry stage, which takes that session up again', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    let reports = 0;
    w.codex.script = async (turn) => {
      reports += 1;
      await turn.options.tools.stageReport(reports === 1 ? { outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' } : { outcome: 'done', to: 'end', headline: 'Found', summary: 'Found it.' });
    };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    await w.runtime.workflowRunner.boot();
    const [ended] = await w.runs();
    expect(ended).toMatchObject({ endedAs: 'failed' });
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    const investigator = ended!.stages.investigate!.session!;
    await w.runtime.workflowRunner.control(run.id, { type: 'retry' });
    await quiet(async () => (await w.runs())[0]!.state === 'ended', 'the retry ended');
    const [after] = await w.runs();
    expect(after).toMatchObject({ endedAs: 'done', lead: run.lead });
    expect(after!.stages.investigate!.session).toBe(investigator);
    // Done now: the workspace is released as any finished scheduled run's is.
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released after success');
  });

  it('refuses Retry stage on a failed scheduled run once its keep time is up, changing nothing, and releases its workspace with no other run ending', async () => {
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
    const turns = w.codex.turns.length;
    // Its week is up while this server kept running: no boot, and no other scheduled run ends.
    const aged = { ...ended!, endedAt: ended!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 };
    await w.workspace.runs.put(aged);
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
    expect((await w.runs())[0]).toEqual(aged);
    expect(w.codex.turns.length).toBe(turns);
    void (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released when its time was up');
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
  });

  it('keeps the agent investigation and saves its findings before deleting the scheduled lead', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, archiveOnSuccess: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', as: 'failed' }] },
      },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    // Ended as failed at its stage, so kept for Retry stage until its time is up.
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [kept] = await w.runs();
    await w.workspace.runs.put({ ...kept!, endedAt: kept!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
    await w.runtime.workflowRunner.boot();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'investigation workspace released');
    const [ended] = await w.runs();
    const [record] = await w.runtime.artifacts.list();
    expect((await w.runtime.artifacts.read(record!, record!.versions[0]!)).toString()).toContain('Built.');
    expect((await w.workspace.state()).sessions.some(s => s.id === ended!.stages.investigate!.session)).toBe(true);
  });
});
