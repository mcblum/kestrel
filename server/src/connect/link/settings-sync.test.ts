import { afterEach, expect, it } from 'vitest';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

it('carries how Kestrel behaves to every computer of the account, the later change winning', async () => {
  const { laptop, mini } = await account({}, { accountSettings: true });
  await laptop.workspace.limits.set({ ...(await laptop.workspace.limits.current()), maxDepth: 3 });
  await laptop.workspace.setSessionTimeoutMinutes(90);
  await laptop.desk.settingsSync!.run();
  await mini.desk.settingsSync!.run();
  mini.workspace.limits.reread();
  expect((await mini.workspace.limits.current()).maxDepth).toBe(3);
  expect(await mini.workspace.sessionTimeoutMinutes()).toBe(90);

  await mini.workspace.setSessionTimeoutMinutes(15);
  await mini.desk.settingsSync!.run();
  await laptop.desk.settingsSync!.run();
  expect(await laptop.workspace.sessionTimeoutMinutes()).toBe(15);
});
