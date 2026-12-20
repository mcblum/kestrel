import { JobsService } from '../jobs/service.ts';
// Who may ask a `who: 'desk'` operation (worker-nodes.md, W2): a computer of this computer's keyring, a desktop or a
// worker node, and never a phone or a device the keyring does not list (one removed from the account).
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { SELECTABLE_AGENTS, type Agent } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { CONNECT_PROTOCOL_VERSION, NEVER_REMOTE, type ConnectResponse } from '@kestrel/agent-contract/shared/connect-ops';
import { isComputerKind, type DeviceKind } from '@kestrel/agent-contract/shared/connect';
import { FakeAgents } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { ConnectDispatcher } from './dispatcher.ts';

const HERE = 'here-1';
const KEYRING: Record<string, DeviceKind> = { 'desk-1': 'desktop', 'node-1': 'node', 'phone-1': 'phone' };

let open: ConnectDispatcher[] = [];
afterEach(() => {
  for (const d of open) d.close();
  open = [];
});

/** A computer whose keyring lists a desktop, a node and a phone; `withdrawn` records each desk-only call carried out. */
function computer(removed: ReadonlySet<string> = new Set(), opts: { keyring?: Record<string, DeviceKind>; confirmKind?: (id: string) => Promise<{ kind: DeviceKind | null; unconfirmed?: string }> } = {}) {
  const keyring = opts.keyring ?? KEYRING;
  const workspace = new Workspace(memoryPersistence());
  const fake = new FakeAgents();
  const adapters = Object.fromEntries(SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => [a, { ...fake.adapter(), agent: a }])) as Record<Agent, AgentAdapter>;
  const runtime = new SessionRuntime(workspace, adapters, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-kinds-'))));
  const withdrawn: string[] = [];
  const values = { ask: async () => ({ values: {} }), withdraw: (device: string) => void withdrawn.push(device), dropDevice: () => undefined, close: () => undefined };
  const kindOf = (id: string): DeviceKind | null => (removed.has(id) ? null : (keyring[id] ?? null));
  const confirmed: string[] = [];
  const confirmKind = opts.confirmKind && ((id: string) => (confirmed.push(id), opts.confirmKind!(id)));
  const dispatcher = new ConnectDispatcher({ workspace, runtime, deviceId: HERE, here: 'this computer', send: () => undefined, keptOff: () => [], desk: { kindOf, values: values as never, ...(confirmKind ? { confirmKind } : {}) } });
  open.push(dispatcher);
  let n = 0;
  const ask = async (from: string, op: string, args: Record<string, unknown>): Promise<ConnectResponse> => (await dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from, to: HERE, kind: 'request', id: `q${++n}`, body: { op, args } }))!.body;
  return { ask, withdrawn, runtime, workspace, confirmed };
}

describe('desk-only operations by device kind', () => {
  test('a worker node may ask one, as a desktop may', async () => {
    // Arrange
    const here = computer();
    // Act
    const fromNode = await here.ask('node-1', 'setup.values.withdraw', { requestId: 'r1' });
    const fromDesk = await here.ask('desk-1', 'setup.values.withdraw', { requestId: 'r2' });
    // Assert
    expect(fromNode).toEqual({ ok: true, result: {} });
    expect(fromDesk).toEqual({ ok: true, result: {} });
    expect(here.withdrawn).toEqual(['node-1', 'desk-1']);
  });

  test('a phone still may not, with the reason', async () => {
    const here = computer();
    expect(await here.ask('phone-1', 'setup.values.withdraw', { requestId: 'r1' })).toEqual({ ok: false, reason: NEVER_REMOTE.setup });
    expect(here.withdrawn).toEqual([]);
  });

  test('a node removed from the account (no longer in the keyring here) is refused', async () => {
    const here = computer(new Set(['node-1']));
    expect(await here.ask('node-1', 'setup.values.withdraw', { requestId: 'r1' })).toEqual({ ok: false, reason: NEVER_REMOTE.setup });
    expect(here.withdrawn).toEqual([]);
  });

  test('a computer is a desktop or a node, never a phone or nothing', () => {
    expect(['desktop', 'node', 'phone', null, undefined].map((k) => isComputerKind(k as DeviceKind | null))).toEqual([true, true, false, false, false]);
  });
});

test('dispatches job pre-flight for computers and refuses both operations for phones', async () => {
  const { ask, runtime, workspace } = computer();
  const actions = new JobsService(workspace.jobs, () => HERE);
  actions.preflightHere = async (id) => [{ check: id, ok: true, detail: 'Ready' }];
  runtime.jobActions = actions;
  expect(await ask('node-1', 'job.preflight', { jobId: 'build' })).toEqual({
    ok: true, result: [{ check: 'build', ok: true, detail: 'Ready' }],
  });
  expect(await ask('phone-1', 'job.preflight', { jobId: 'build' })).toEqual({ ok: false, reason: NEVER_REMOTE['job.preflight'] });
  expect(await ask('phone-1', 'job.run', { jobId: 'build', runId: 'test-1' })).toEqual({ ok: false, reason: NEVER_REMOTE['job.run'] });
});

test('includes account jobs in phone state and allows the phone to pause and resume them', async () => {
  const { ask, runtime, workspace } = computer();
  const actions = new JobsService(workspace.jobs, () => HERE, () => Date.parse('2026-01-01T00:00Z'));
  runtime.jobActions = actions;
  const [job] = await actions.create({
    def: { name: 'Build', project: 'example.org/team/repo', prompt: 'Build.', agent: 'codex', model: '', timeoutMinutes: 10, needs: [], check: null },
    on: [HERE], schedule: { from: '2026-01-01T01:00', zone: 'UTC', rule: 'FREQ=DAILY' },
  });
  expect(await ask('phone-1', 'state.read', {})).toMatchObject({ ok: true, result: { jobs: [{ id: job!.id, paused: false }] } });
  expect(await ask('phone-1', 'job.pause', { jobId: job!.id, paused: true })).toMatchObject({ ok: true });
  expect(await ask('phone-1', 'state.read', {})).toMatchObject({ ok: true, result: { jobs: [{ id: job!.id, paused: true, nextRun: null }] } });
  expect(await ask('phone-1', 'job.pause', { jobId: job!.id, paused: false })).toMatchObject({ ok: true });
  expect((await actions.read(job!.id)).paused).toBe(false);
});

// A desktop's Try job on a worker node was refused with a phone's words ("Ask for a job test run from a computer.")
// while the node had not opened the account key: its channel let the desktop in by the keyring it last accepted, but
// the kind was read only from an open key.
describe('a desktop asking a job of a node whose account key is not open', () => {
  const NOT_OPEN: Record<string, DeviceKind> = { 'phone-1': 'phone' };

  function withJobs(confirmKind?: (id: string) => Promise<{ kind: DeviceKind | null; unconfirmed?: string }>) {
    const here = computer(new Set(), { keyring: NOT_OPEN, ...(confirmKind ? { confirmKind } : {}) });
    const actions = new JobsService(here.workspace.jobs, () => HERE);
    const ran: string[] = [];
    actions.preflightHere = async (id) => [{ check: id, ok: true, detail: 'Ready' }];
    actions.runHere = async (id, runId) => (ran.push(`${id}:${runId}`), { sessionId: 's-1' });
    here.runtime.jobActions = actions;
    return { ...here, ran };
  }

  test('Try job and pre-flight are carried out once the keyring confirms it is a desktop', async () => {
    // Arrange
    const here = withJobs(async (id) => ({ kind: id === 'desk-1' ? 'desktop' : null }));
    // Act
    const run = await here.ask('desk-1', 'job.run', { jobId: 'build', runId: 'test-1' });
    const preflight = await here.ask('desk-1', 'job.preflight', { jobId: 'build' });
    // Assert
    expect(run).toEqual({ ok: true, result: { sessionId: 's-1' } });
    expect(preflight).toEqual({ ok: true, result: [{ check: 'build', ok: true, detail: 'Ready' }] });
    expect(here.ran).toEqual(['build:test-1']);
    expect(here.confirmed).toEqual(['desk-1', 'desk-1']);
  });

  test('a member whose kind still cannot be read is told why, never a phone\'s words', async () => {
    const here = withJobs(async () => ({ kind: null, unconfirmed: 'this computer has not opened your account key, so it cannot confirm the asking device is one of your computers.' }));
    const answer = await here.ask('desk-1', 'job.run', { jobId: 'build', runId: 'test-1' });
    expect(answer).toEqual({ ok: false, reason: expect.stringContaining('has not opened your account key') });
    expect(here.ran).toEqual([]);
  });

  test('a phone is refused as before, without opening the key for it', async () => {
    const here = withJobs(async () => ({ kind: 'desktop' }));
    expect(await here.ask('phone-1', 'job.run', { jobId: 'build', runId: 'test-1' })).toEqual({ ok: false, reason: NEVER_REMOTE['job.run'] });
    expect(here.confirmed).toEqual([]);
    expect(here.ran).toEqual([]);
  });

  test('a device in no keyring is refused with the same words as before', async () => {
    const here = withJobs(async () => ({ kind: null }));
    expect(await here.ask('stranger-1', 'job.run', { jobId: 'build', runId: 'test-1' })).toEqual({ ok: false, reason: NEVER_REMOTE['job.run'] });
    expect(await here.ask('stranger-1', 'job.preflight', { jobId: 'build' })).toEqual({ ok: false, reason: NEVER_REMOTE['job.preflight'] });
    expect(here.ran).toEqual([]);
  });

  test('a request any device may make never asks for the kind', async () => {
    const here = withJobs(async () => ({ kind: 'desktop' }));
    await here.ask('desk-1', 'state.read', {});
    expect(here.confirmed).toEqual([]);
  });
});

// A card's decision made on a phone carries `phone: true` to the run, so a card answered at the desk refuses it. The
// mark comes only from the device kind the transport authenticated (the card press, suggestion.answer); a phone cannot
// send run.control itself, so it can never arrive with `phone: false` and skip the at-desk check.
test('a phone cannot send run.control, with or without the phone mark', async () => {
  const { ask, runtime } = computer();
  const controls: unknown[] = [];
  runtime.workflowRunner.control = (async (...args: unknown[]) => { controls.push(args); return null; }) as never;
  const decision = { run: 'run-1', control: 'answer', stage: 'approve', to: 'execute', revision: 'rev-1' };
  for (const args of [{ ...decision, phone: false }, decision, { ...decision, phone: true }]) {
    expect(await ask('phone-1', 'run.control', args)).toEqual({ ok: false, reason: NEVER_REMOTE['between-sessions'] });
  }
  expect(controls).toEqual([]);
});
