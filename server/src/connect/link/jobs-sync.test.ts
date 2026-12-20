import { afterEach, expect, it } from 'vitest';
import { JobsService } from '../../jobs/service.ts';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

it('syncs a job’s repository key, merges edits, and propagates deletion', async () => {
  const { laptop, mini, quiesce } = await account({}, { jobs: true });
  const here = new JobsService(laptop.workspace.jobs, laptop.id);
  const there = new JobsService(mini.workspace.jobs, mini.id);
  const project = 'example.org/team/project';
  const made = await here.create({
    def: { name: 'Check the build', project, prompt: 'Summarize the build.', agent: 'codex', model: '', timeoutMinutes: 30, needs: [], check: null },
    schedule: { rule: 'FREQ=DAILY', zone: 'UTC', from: '2026-01-01T03:00' },
    on: [laptop.id()],
  });
  const job = made[0]!;
  await laptop.desk.jobs!.run();
  // The other desk reads the write when its notice arrives (a reader already up to date answers from the notices).
  await quiesce();
  await mini.desk.jobs!.run();
  expect(await there.view()).toMatchObject([{ id: job.id, def: { project } }]);

  await Promise.all([here.pause(job.id), there.edit(job.id, { on: [mini.id()] })]);
  await laptop.desk.jobs!.run();
  await quiesce();
  await mini.desk.jobs!.run();
  await quiesce();
  await laptop.desk.jobs!.run();
  expect(await here.view()).toMatchObject([{ paused: true, on: [mini.id()] }]);
  expect(await there.view()).toMatchObject([{ paused: true, on: [mini.id()] }]);

  await there.delete(job.id);
  await mini.desk.jobs!.run();
  await quiesce();
  await laptop.desk.jobs!.run();
  expect(await here.view()).toEqual([]);
});
