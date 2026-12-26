import { manualTimers } from '../background/runner.ts';
import { expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { jobStays } from '@kestrel/factories';
import { JOB_CARD, type Suggestion } from '@kestrel/agent-contract/core';
import type { KindContext } from '../suggestions/registry.ts';
import { JobsBook } from './book.ts';
import { nodeJobs } from './node-command.ts';
import { JobsService } from './service.ts';
import { jobCard } from './tool-cards.ts';

// Text with a key's shape, put together here so the source itself holds none (scripts/public/sync-github.sh --check).
const KEY_SHAPED = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

const now = () => Date.parse('2026-01-01T00:00Z');
const args = {
  action: 'propose', name: 'Check build', project: 'Project', prompt: 'Report the build result.\nKeep both lines.',
  schedule: { from: '2026-01-01T01:00', zone: 'UTC', rule: 'FREQ=DAILY' },
  on: ['Worker B', 'Worker A'], timeoutMinutes: 15, preset: 'preset', needs: ['make'], check: 'make check',
};
const ctx = { sessionId: 'session' } as KindContext;

function setup() {
  const clock = manualTimers(now());
  const service = new JobsService(new JobsBook(memoryPersistence(), clock.now), () => 'one', clock.now);
  service.computers = () => [{ id: 'one', name: 'Worker A' }, { id: 'two', name: 'Worker B' }];
  service.resolveProject = async (project) => {
    if (project !== 'Project') throw new Error('Choose a registered project.');
    return 'example.org/team/repo';
  };
  service.privateJob = async (job) => jobStays(job, { me: 'one', keptOff: [] });
  const tell = vi.fn();
  const kind = jobCard(() => service, tell, (_agent, model) => model || 'Default');
  const propose = async (values: Record<string, unknown>) => {
    const card = await kind.propose(ctx, values);
    if (card.type !== 'show') throw new Error('Expected a job approval card.');
    return card.draft;
  };
  const press = (payload: Record<string, unknown>, button: string) => kind.press(ctx, { kind: JOB_CARD, payload } as Suggestion, button);
  return { service, tell, propose, press, clock };
}

it('shows the exact definition, saves only on approval, and pauses or resumes with the named node command', async () => {
  const { service, propose, press } = setup();
  const proposal = await propose(args);
  expect(proposal.detail).toContain(args.prompt);
  expect(proposal.detail).toContain('Computers: Worker B, Worker A');
  expect(proposal.detail).toContain('Next runs: Jan 1, 2026, 1:00 AM · Jan 2, 2026, 1:00 AM · Jan 3, 2026, 1:00 AM');
  expect(proposal.buttons.map(({ label }) => label)).toEqual(['Create job', 'Not now']);
  expect(await service.view()).toEqual([]);
  await press(proposal.payload, 'deny');
  expect(await service.view()).toEqual([]);
  await press(proposal.payload, 'yes');
  expect(await nodeJobs(service, { action: 'list' })).toContain('Worker B, Worker A');
  const [job] = await service.view();
  await nodeJobs(service, { action: 'pause', name: args.name });
  expect((await service.read(job!.id)).paused).toBe(true);
  await nodeJobs(service, { action: 'resume', name: args.name });
  expect((await service.read(job!.id)).paused).toBe(false);
  service.preflightHere = async () => [{ check: 'Disk', ok: true, detail: 'Ready' }];
  expect(await nodeJobs(service, { action: 'preflight', name: args.name })).toBe('Pass · Disk · Ready');
});

it('refuses invalid fields before showing a card and shows which computer keeps private text', async () => {
  const { propose } = setup();
  await expect(propose({ ...args, project: 'Missing' })).rejects.toThrow('Choose a registered project.');
  await expect(propose({ ...args, on: ['Missing'] })).rejects.toThrow('There is no computer "Missing" in your account.');
  await expect(propose({ ...args, schedule: { ...args.schedule, from: '2026-02-30T01:00' } })).rejects.toThrow('Enter a valid start date and time');
  const card = await propose({ ...args, prompt: KEY_SHAPED });
  expect(card.detail).toContain('This job will stay on this computer.');
  expect(card.detail).toContain('Computers: Worker A');
  expect(card.payload.privateJob).toBe(true);
});

it('only starts the named test on approval and tells the session what the user chose', async () => {
  const { service, tell, propose, press } = setup();
  await press((await propose(args)).payload, 'yes');
  const [job] = await service.view();
  const remote = vi.fn(async () => ({ sessionId: 'run' }));
  service.perform = remote;
  const run = await propose({ action: 'run', id: job!.id });
  expect(run.title).toContain('Worker B');
  await press(run.payload, 'deny');
  expect(remote).not.toHaveBeenCalled();
  expect(tell).toHaveBeenCalledWith(ctx.sessionId, expect.stringContaining('Not now'));
  expect(await press(run.payload, 'yes')).toMatchObject({ state: 'answered', opens: 'run' });
  expect(remote).toHaveBeenCalledOnce();
  expect(tell).toHaveBeenCalledWith(ctx.sessionId, expect.stringContaining('It started as session run'));
});

it('withdraws a shared job when its definition becomes private on another computer', async () => {
  const { service, propose } = setup();
  const [shared] = await service.create({
    def: { name: 'Build', project: 'example.org/team/repo', prompt: 'Build.', preset: 'preset', timeoutMinutes: 15, needs: [], check: null },
    on: ['one', 'two'], schedule: args.schedule,
  });
  const remote = new JobsService(service.book, () => 'two', now);
  remote.computers = service.computers;
  remote.resolveProject = service.resolveProject;
  remote.privateJob = service.privateJob;
  const kind = jobCard(() => remote, vi.fn(), (_agent, model) => model || 'Default');
  const card = await kind.propose(ctx, { ...args, id: shared!.id, prompt: KEY_SHAPED });
  if (card.type !== 'show') throw new Error('Expected a job approval card.');
  await kind.press(ctx, { kind: JOB_CARD, payload: card.draft.payload } as Suggestion, 'yes');
  expect((await service.book.book())[`jw|${shared!.id}`]?.[1]).toBe('two');
  expect(await remote.accountView()).toEqual([]);
  expect(await service.read(shared!.id)).toMatchObject({ on: ['two'] });
  await expect(propose({ ...args, id: 'missing' })).rejects.toThrow('This job no longer exists.');
});

it('lists the service’s missed verdict even when no computer wrote run history', async () => {
  const { service, propose, press, clock } = setup();
  await press((await propose(args)).payload, 'yes');
  const missed = (await service.view())[0]!.nextRun!;
  clock.advance(2 * 3_600_000);
  service.verdict = (_job, id) => id === missed.id ? {
    id, state: 'expired', holder: null, previousHolder: null, opens: null, claimBy: null, generation: 1,
  } : undefined;
  const [job] = await service.view();
  expect(service.describe(job!, true).runs).toEqual([expect.objectContaining({ outcome: 'missed', summary: expect.stringContaining('did not run') })]);
  expect(await nodeJobs(service, { action: 'list' })).toContain('· missed');
});
