// A computer of the account restarts (a worker node updates itself several times a week). Its link comes up before the
// account's device list is read, and that read can fail: what the other computers hold stays as it was meanwhile.
import { afterEach, expect, it, vi } from 'vitest';
import { createProject } from '../../project-store.ts';
import { until } from '../../test-agent.ts';
import { JoinApi } from './join-api.ts';
import { account, closeDesks, remoteSession } from './two-desks.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeDesks();
});

it('keeps the other computers’ projects and sessions after a restart whose device list cannot be read', async () => {
  const a = await account({}, { projects: true });
  const { laptop, mini, relay } = a;
  const session = await remoteSession(a, 'claude', 1);
  await createProject(mini.workspace, { name: 'Docs' });
  await mini.desk.held!.run();
  await laptop.desk.projects!.run();
  const held = async () => (await laptop.workspace.accountProjects.list()).map((h) => h.project.name).sort();
  expect(await held()).toEqual(['Docs', 'Shop']);

  const devices = vi.spyOn(JoinApi.prototype, 'devices').mockRejectedValue(new Error('the service is busy'));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const again = await laptop.restartOffline();
  relay.wire();
  await until(() => again.keys.ready() !== null && devices.mock.calls.length > 0, 'the link is up and the device list was asked for');
  await again.projects!.run();
  await again.replica!.run();

  expect(await held()).toEqual(['Docs', 'Shop']);
  expect((await laptop.workspace.accountProjects.feedMark())?.members).toEqual([mini.id()]);
  expect((await laptop.workspace.view()).sessions.some((s) => s.id === session.id)).toBe(true);
});
