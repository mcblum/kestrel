import { afterEach, expect, it } from 'vitest';
import { GLOBAL_POLICY, type CleanupPolicy } from '../../shared/cleanup-policy.ts';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

const ALL: CleanupPolicy = { archive: true, removeWorktree: true, deleteBranch: true };

it('carries the clean-up policy and the automatic removal’s settings to every computer of the account', async () => {
  const { laptop, mini } = await account({}, { cleanup: true });
  await laptop.runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
  await laptop.runtime.cleanupPrefs.setAuto({ kind: 'node', on: false, idleDays: 21 });
  await laptop.desk.cleanup!.run();
  await mini.desk.cleanup!.run();
  expect(await mini.runtime.cleanupPrefs.all()).toEqual({ [GLOBAL_POLICY]: ALL });
  expect(await mini.runtime.cleanupPrefs.auto()).toEqual({ node: false, desktop: false, idleDays: 21 });

  // The later change wins, wherever it was made.
  await mini.runtime.cleanupPrefs.setAuto({ kind: 'app', on: true });
  await mini.desk.cleanup!.run();
  await laptop.desk.cleanup!.run();
  expect(await laptop.runtime.cleanupPrefs.auto()).toEqual({ node: false, desktop: true, idleDays: 21 });
});
