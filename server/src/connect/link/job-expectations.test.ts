import { Background } from '../../background/registry.ts';
import { JobsBook } from '../../jobs/book.ts';
import { JobsScheduler } from '../../jobs/scheduler.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { bookWithChange, bookWithNew } from '@kestrel/factories';
import { createHash } from 'node:crypto';
import { ServiceBusy, ServiceRefusal, type ServiceMethod } from './service.ts';
import { nextOccurrence } from '@kestrel/agent-contract/workflows';
import { expect, it, vi } from 'vitest';
import { manualTimers } from '../../background/runner.ts';
import type { Job } from '@kestrel/factories';
import { openRecord } from '../account-key.ts';
import { FakeService } from './connect-fakes.ts';
import { claimFollowupRun, expectationId, JobExpectations, JobVerdicts, noticeId } from './job-expectations.ts';

const start = Date.parse('2026-01-01T00:00Z');
const occ = { at: start, id: String(start / 60_000) };
const job: Job = {
  id: 'build', head: { at: start - 1, by: 'one' }, on: ['one', 'two'], runs: [], paused: false,
  def: { name: 'Build', project: 'example.org/team/repo', prompt: 'Summarize the build.', agent: 'codex', model: '', timeoutMinutes: 1, needs: [], check: null },
  schedule: { from: '2026-01-01T00:00', zone: 'UTC', rule: 'FREQ=HOURLY' },
};

it('announces, claims, reports and reads expectations through the shared feed', async () => {
  const clock = manualTimers(start - 1000);
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = clock.now;
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  const device = await service.registerDevice('token', 'Worker');
  const other = await service.registerDevice('token', 'Desktop');
  let sealed: string | undefined;
  const client = (holder: typeof device) => new JobExpectations(() => ({
    key, device: holder.id, name: holder.name,
    call: (method, path, body) => {
      if (method === 'POST') sealed = (body as { notice?: string }).notice;
      return service.call('token', holder.id, method, path, body);
    },
  }), clock.now);
  const first = client(device);
  const second = client(other);
  const feed = new JobVerdicts(first, clock.now);
  expect(await first.announceNext(occ, job)).toBe(true);
  await feed.read();
  expect(feed.get(job.id, occ.id)?.state).toBe('open');
  expect(await first.claim(occ, job)).toBe('held');
  clock.advance(1000);
  expect(await first.claim(occ, job)).toBe('yours');
  expect(await second.claim(occ, job)).toBe('held');
  key.generation = service.held.generation = 2;
  expect(await first.claim(occ, job)).toBe('yours');
  await first.report(occ, 'preflight', 'A command is missing.', job);
  await feed.read();
  expect(feed.get(job.id, occ.id)).toMatchObject({ state: 'failed', holder: device.id, generation: 2 });
  const push = noticeId(expectationId(key.idKey, job.id, occ.id), 'failed', device.id);
  expect(push).toBe(createHash('sha256').update(`job|${expectationId(key.idKey, job.id, occ.id)}|failed|${device.id}`).digest().subarray(0, 16).toString('base64url'));
  expect(openRecord(key.adk, sealed!, 'push', push, 2)).toMatchObject({
    id: push, kind: 'job', desk: device, body: 'Build failed on Worker.\nA command is missing.',
  });
  const firstPush = sealed;
  await first.report(occ, 'preflight', 'A command is missing.', job);
  expect(service.held.expectationPushes).toEqual([firstPush]);
  expect(await first.claim(occ, job)).toBe('done');
  expect(await second.claim(occ, job)).toBe('yours');
  await feed.read();
  expect(feed.get(job.id, occ.id)).toMatchObject({ state: 'held', holder: other.id, previousHolder: device.id, previousState: 'failed' });
  service.held.down = true;
  expect(await first.claim(occ, job)).toBe('unreachable');
});

it.each([
  ['held', 'held'], ['not-open', 'held'], ['expectations-limit', 'held'],
  ['key-changed', 'held'], ['done', 'done'], ['already-held', 'done'],
  ['claim-window-ended', 'done'], ['unknown-conflict', 'held'],
])('treats claim conflict %s as %s', async (code, answer) => {
  const claims = new JobExpectations(() => ({
    device: 'one', name: 'Worker', key: { idKey: Buffer.alloc(32), adk: Buffer.alloc(32), generation: 1 },
    call: async () => { throw new ServiceRefusal(409, code, code); },
  }), () => start);
  expect(await claims.claim(occ, job)).toBe(answer);
});

it('replaces an open occurrence, refiles it after rotation and withdraws it on pause', async () => {
  const clock = manualTimers(start - 1000);
  const service = new FakeService();
  service.held.expectationNow = clock.now;
  const device = await service.registerDevice('token', 'Worker');
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: service.held.generation = 1 };
  const claims = new JobExpectations(() => ({
    key, device: device.id, name: device.name,
    call: (method, path, body) => service.call('token', device.id, method, path, body),
  }), clock.now);
  const feed = new JobVerdicts(claims, clock.now);
  const book = new JobsBook(memoryPersistence(), clock.now);
  const registry = new Background();
  const scheduler = new JobsScheduler({
    book, registry, timers: clock, claims,
    generation: () => key.generation,
    machine: () => ({ id: device.id, account: true }),
    keptOff: async () => [],
    sessions: async () => [],
    onSessionsChange: () => () => {},
    prepare: async () => { throw new Error('No occurrence is due in this test.'); },
    stop: async () => {},
  });
  const revised = { ...job, schedule: { ...job.schedule, from: '2026-01-01T01:00' } };
  const next = nextOccurrence(revised.schedule, clock.now());
  try {
    await book.change((fields, at) => ({
      book: bookWithNew(fields, job.id, { at, by: device.id }, { ...job, on: [device.id] }, at), answer: undefined,
    }));
    await registry.quiesce();
    await feed.read();
    expect(feed.get(job.id, occ.id)?.state).toBe('open');

    await book.change((fields, at) => ({ book: bookWithChange(fields, job.id, { schedule: revised.schedule }, at), answer: undefined }));
    await registry.quiesce();
    await feed.read();
    expect(feed.get(job.id, occ.id)).toBeUndefined();
    expect(feed.get(job.id, next.id)).toMatchObject({ state: 'open', generation: 1 });

    key.generation = service.held.generation = 2;
    scheduler.kick();
    await registry.quiesce();
    await feed.read();
    expect(feed.get(job.id, next.id)).toMatchObject({ state: 'open', generation: 2 });

    await book.change((fields, at) => ({ book: bookWithChange(fields, job.id, { paused: true }, at), answer: undefined }));
    await registry.quiesce();
    await feed.read();
    expect(feed.get(job.id, next.id)).toBeUndefined();
  } finally {
    await scheduler.close();
  }

  clock.advance(1000);
  expect(await claims.claim(occ, job)).toBe('yours');
  await claims.report(occ, 'ok', 'Done.', job);
  await claims.report(occ, 'failed', 'Too late.', job);
  await feed.read();
  expect(feed.get(job.id, occ.id)).toMatchObject({ state: 'ok', holder: device.id });
});

it('announces an arrival once, and the verdict says when nobody claimed it by then', async () => {
  const clock = manualTimers(start);
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = clock.now;
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  const device = await service.registerDevice('token', 'Worker');
  const claims = new JobExpectations(() => ({ key, device: device.id, name: device.name, call: (method, path, body) => service.call('token', device.id, method, path, body) }), clock.now);
  const feed = new JobVerdicts(claims, clock.now);
  expect(await claims.announceArrival('f1', 'APP-12', 'Triage: Ticket APP-12', start + 60_000)).toBe(true);
  await feed.read();
  expect(feed.getArrival('f1', 'APP-12')).toMatchObject({ state: 'open', holder: null });
  clock.advance(61_000);
  await feed.read();
  expect(feed.getArrival('f1', 'APP-12')).toMatchObject({ state: 'expired', holder: null });
  // Another, claimed while open: the claim holds it.
  expect(await claims.announceArrival('f1', 'APP-13', 'Triage: Ticket APP-13', clock.now() + 60_000)).toBe(true);
  expect(await claims.claimArrival('f1', 'APP-13', 'Triage: Ticket APP-13', 600)).toBe('yours');
  await feed.read();
  expect(feed.getArrival('f1', 'APP-13')).toMatchObject({ state: 'held', holder: device.id });
});

it('reports whether a finished run was skipped, and falls back to the plain report for a service from before the field', async () => {
  for (const legacy of [false, true]) {
    const clock = manualTimers(start);
    const service = new FakeService();
    service.held.generation = 1;
    service.held.expectationNow = clock.now;
    service.held.legacyReports = legacy;
    const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
    const device = await service.registerDevice('token', 'Worker');
    const bodies: unknown[] = [];
    const claims = new JobExpectations(() => ({ key, device: device.id, name: device.name, call: (method, path, body) => {
      if (method === 'POST') bodies.push(body);
      return service.call('token', device.id, method, path, body);
    } }), clock.now);
    const feed = new JobVerdicts(claims, clock.now);
    const skippedOcc = occ;
    const ranOcc = { at: start + 3_600_000, id: String(start / 60_000 + 60) };
    expect(await claims.claim(skippedOcc, job)).toBe('yours');
    await claims.report(skippedOcc, 'skipped', 'Nothing due.', job);
    expect(await claims.claim(ranOcc, job)).toBe('yours');
    await claims.report(ranOcc, 'ok', 'Done.', job);
    await feed.read();
    const skipped = feed.get(job.id, skippedOcc.id);
    const ran = feed.get(job.id, ranOcc.id);
    expect(skipped?.state).toBe('ok');
    expect(ran?.state).toBe('ok');
    if (legacy) {
      // Refused once each as a bad request, then settled with the plain report; the verdicts carry no detail.
      expect(bodies).toEqual([{ outcome: 'ok', skipped: true }, { outcome: 'ok' }, { outcome: 'ok', skipped: false }, { outcome: 'ok' }]);
      expect(skipped).not.toHaveProperty('skipped');
      expect(ran).not.toHaveProperty('skipped');
    } else {
      expect(bodies).toEqual([{ outcome: 'ok', skipped: true }, { outcome: 'ok', skipped: false }]);
      expect(skipped?.skipped).toBe(true);
      expect(ran?.skipped).toBe(false);
    }
  }
});

it('reads skipped only as a boolean on a finished ok verdict', async () => {
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  const rows = [
    { id: expectationId(key.idKey, job.id, '1'), state: 'ok', skipped: 'yes' },
    { id: expectationId(key.idKey, job.id, '2'), state: 'failed', skipped: true },
    { id: expectationId(key.idKey, job.id, '3'), state: 'ok', skipped: false },
    { id: expectationId(key.idKey, job.id, '4'), state: 'ok', skipped: null },
  ].map((row) => ({ holder: 'one', previousHolder: null, opens: null, claimBy: null, generation: 1, ...row }));
  const claims = new JobExpectations(() => ({ key, device: 'one', name: 'One', call: async () => ({ expectations: rows, next: 1 }) }), () => start);
  const feed = new JobVerdicts(claims, () => start);
  await feed.read();
  expect(feed.get(job.id, '1')).not.toHaveProperty('skipped');
  expect(feed.get(job.id, '2')).not.toHaveProperty('skipped');
  expect(feed.get(job.id, '3')?.skipped).toBe(false);
  expect(feed.get(job.id, '4')).not.toHaveProperty('skipped');
});

it('a run that failed is settled as failed on the service, and a failure the service refuses is said in the log', async () => {
  const clock = manualTimers(start);
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = clock.now;
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  const device = await service.registerDevice('token', 'Worker');
  const claims = new JobExpectations(() => ({ key, device: device.id, name: device.name, call: (method, path, body) => service.call('token', device.id, method, path, body) }), clock.now);
  const feed = new JobVerdicts(claims, clock.now);
  expect(await claims.claim(occ, job)).toBe('yours');
  await claims.report(occ, 'failed', 'Two suites failed.', job);
  await feed.read();
  expect(feed.get(job.id, occ.id)).toMatchObject({ state: 'failed', holder: device.id });

  const later = { at: start + 3_600_000, id: String(start / 60_000 + 60) };
  expect(await claims.claim(later, job)).toBe('yours');
  service.held.generation = 2;
  const logged: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => { logged.push(line); });
  try {
    await claims.report(later, 'no-report', 'The run ended without reporting.', job);
  } finally {
    spy.mockRestore();
  }
  expect(logged).toEqual([expect.stringContaining('Kestrel Connect did not take the result of "Build"')]);
  await feed.read();
  expect(feed.get(job.id, later.id)).toMatchObject({ state: 'held' });
});

/** One computer's claims on a fake service, what it logs kept. */
async function onService(legacyNotices: boolean) {
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = () => start;
  service.held.legacyNotices = legacyNotices;
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  const device = await service.registerDevice('token', 'Worker');
  const call = (method: ServiceMethod, path: string, body?: unknown) => service.call('token', device.id, method, path, body);
  const claims = new JobExpectations(() => ({ key, device: device.id, name: device.name, call }), () => start);
  return { service, claims, call, device, feed: new JobVerdicts(claims, () => start) };
}

/** What `act` writes to the log. */
async function loggedBy(act: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...line: unknown[]) => { lines.push(line.join(' ')); });
  try {
    await act();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

it('a quiet claim a service from before them refuses is logged and still reads as unreachable; one with notices is taken', async () => {
  const { claims } = await onService(true);
  const lines = await loggedBy(async () => {
    expect(await claims.claimArrival('f1', 'APP-12', 'Triage: APP-12', 600, true)).toBe('unreachable');
    expect(await claims.claimArrival('f1', 'APP-12', 'Triage: APP-12', 600)).toBe('yours');
    expect(await claims.claim(occ, job)).toBe('yours');
  });
  expect(lines).toEqual(['[kestrel] Kestrel Connect refused the claim of an arrival (400 bad-request): notices.expired is required.']);
});

it.each([false, true])('a quiet failed report settles the claim, and is said in the log by a service from before it (%s)', async (legacy) => {
  const { service, claims, feed } = await onService(false);
  expect(await claims.claimArrival('f1', 'APP-12', 'Triage: APP-12', 600, true)).toBe('yours');
  service.held.legacyNotices = legacy;
  const lines = await loggedBy(() => claims.reportArrival('f1', 'APP-12', 'Triage: APP-12', 'failed', 'The disk is full.', true));
  await feed.read();
  expect(feed.getArrival('f1', 'APP-12')?.state).toBe(legacy ? 'held' : 'failed');
  expect(lines).toEqual(legacy ? ['[kestrel] Kestrel Connect did not take the result of "Triage: APP-12": A failure carries its generation and notice.'] : []);
  expect(service.held.expectationPushes).toEqual([]);
});

it('a refused claim logs no sealed text, and an expected refusal or no answer logs nothing', async () => {
  let sealed = '';
  let error: (body: unknown) => Error = () => new Error('fetch failed');
  const claims = new JobExpectations(() => ({
    device: 'one', name: 'Worker', key: { idKey: Buffer.alloc(32), adk: Buffer.alloc(32), generation: 1 },
    call: async (_method, _path, body) => { throw error(body); },
  }), () => start);
  const claim = () => loggedBy(async () => { await claims.claim(occ, job); });
  expect(await claim()).toEqual([]);
  error = () => new ServiceRefusal(409, 'held', 'A computer holds this expectation.');
  expect(await claim()).toEqual([]);
  error = () => new ServiceRefusal(409, 'expectations-limit', 'The account has too many active expectations.');
  expect(await claim()).toEqual([]);
  // No room is still held to a job and an arrival; only a followup is told why.
  expect(await claims.claim(occ, job)).toBe('held');
  expect(await claims.claimArrival('f1', 'APP-12', 'Triage: APP-12', 600)).toBe('held');
  error = (body) => {
    sealed = (body as { notices: { expired: string } }).notices.expired;
    return new ServiceRefusal(400, 'bad-request', `Invalid notice:\n${sealed} ${'long '.repeat(200)}`);
  };
  const [line] = await claim();
  expect(line).toContain('(400 bad-request): Invalid notice: … long');
  expect(sealed.length).toBeGreaterThan(40);
  for (let at = 0; at + 40 <= sealed.length; at += 20) expect(line).not.toContain(sealed.slice(at, at + 40));
  expect(line!.length).toBeLessThan(500);
});

it('a claim refused while the service is busy tells the person to try again', async () => {
  const claims = new JobExpectations(() => ({
    device: 'one', name: 'Worker', key: { idKey: Buffer.alloc(32), adk: Buffer.alloc(32), generation: 1 },
    call: async () => { throw new ServiceBusy(null); },
  }), () => start);
  await loggedBy(async () => {
    expect(await claims.claim(occ, job)).toBe('unreachable');
    expect(await claimFollowupRun(claims, 'followup')).toEqual({ refused: 'It is busy. Try again in a moment.' });
  });
});

it('the fake service refuses what the service\'s strict schemas refuse', async () => {
  const { call } = await onService(false);
  const claim = { limit: 60, retry: true, generation: 1 };
  const announcement = { opens: new Date(start).toISOString(), claimBy: new Date(start + 60_000).toISOString(), generation: 1 };
  const refused = async (method: ServiceMethod, path: string, body: unknown) =>
    expect(call(method, path, body)).rejects.toMatchObject({ status: 400, code: 'bad-request' });
  for (const body of [
    { ...claim, extra: 1 }, { ...claim, limit: 0 }, { ...claim, limit: 86_401 }, { retry: true, generation: 1 }, { ...claim, notices: {} },
    { ...claim, notices: { unclaimed: 'x' } }, { ...claim, notices: { expired: 'x', unclaimed: 'x' } },
    announcement, { ...announcement, notices: { expired: 'x' } }, { ...announcement, limit: 60, notices: { unclaimed: 'x' } },
  ]) await refused('PUT', '/expectations/a', body);
  await call('PUT', '/expectations/a', claim);
  for (const body of [
    { outcome: 'failed', generation: 1 }, { outcome: 'failed', notice: 'x' }, { outcome: 'failed', extra: 1 }, { outcome: 'ok', retry: true }, { outcome: 'late' },
  ]) await refused('POST', '/expectations/a/report', body);
  await call('POST', '/expectations/a/report', { outcome: 'failed', retry: true });
});
