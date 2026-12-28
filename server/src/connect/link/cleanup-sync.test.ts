import { afterEach, expect, it } from 'vitest';
import { GLOBAL_POLICY, type CleanupPolicy } from '@kestrel/settings';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

const ALL: CleanupPolicy = { archive: true, removeWorktree: true, deleteBranch: true };

it('carries the clean-up policy and the automatic removal’s settings to every computer of the account', async () => {
  const { laptop, mini, quiesce } = await account({}, { cleanup: true });
  // A pass kicked by the join may be under way: each side's own pass is run once that one is done.
  await quiesce();
  await laptop.runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
  await laptop.runtime.cleanupPrefs.setAuto({ kind: 'node', on: false, idleDays: 21, failedRuns: false });
  await quiesce();
  await laptop.desk.cleanup!.run();
  await mini.desk.cleanup!.run();
  await quiesce();
  expect(await mini.runtime.cleanupPrefs.all()).toEqual({ [GLOBAL_POLICY]: ALL });
  expect(await mini.runtime.cleanupPrefs.auto()).toEqual({ node: false, desktop: false, idle: true, idleDays: 21, failedRuns: false, failedRunDays: 7 });

  // The later change wins, wherever it was made.
  await mini.runtime.cleanupPrefs.setAuto({ kind: 'app', on: true });
  await quiesce();
  await mini.desk.cleanup!.run();
  await laptop.desk.cleanup!.run();
  await quiesce();
  expect(await laptop.runtime.cleanupPrefs.auto()).toEqual({ node: false, desktop: true, idle: true, idleDays: 21, failedRuns: false, failedRunDays: 7 });
});
