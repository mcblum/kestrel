import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, quiesce, until } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { FollowupsService } from './service.ts';
import { changeChecklist } from './edit.ts';
import { COMPLETE_ITEM, FollowupRuns } from './runs.ts';

it('reopens a standalone run, gates its child on approval, and explicitly completes and undoes the assigned item', async () => {
  const settings = memoryPersistence();
  const workspace = new Workspace(settings);
  const fake = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: fake.adapter() }, mkdtempSync(join(tmpdir(), 'kestrel-followup-')));
  const service = new FollowupsService({ book: workspace.followups, workspace, runtime });
  const runs = runtime.followupRuns = new FollowupRuns(settings, workspace, runtime, service);
  const saved = await service.saveManual(null, { title: 'Release', items: [
    { text: 'Prepare', checked: false }, { text: 'Verify', depth: 1, checked: false }, { text: 'Publish', depth: 1, checked: false },
  ] });
  const id = saved.rows[0]!.id;
  await expect(runs.start(id, undefined, async () => [])).rejects.toThrow('No connected computer');
  const discover = async () => [{ id: null, name: 'This computer' }];
  const starts = await Promise.all([runs.start(id, undefined, discover), runs.start(id, undefined, discover)]);
  expect(starts[0]).toEqual(starts[1]);
  const { sessionId } = starts[0] as { sessionId: string };
  expect(fake.starts).toHaveLength(1);
  expect(await runs.start(id, undefined, discover)).toEqual({ sessionId });
  const read = async () => (await service.view()).rows[0]!;
  const [parent, child] = (await read()).items;
  const tools = runtime.delegation.hostFor(sessionId);
  const blocked = await tools.delegate({ tasks: [{ brief: parent!.launchKey, title: 'Heading' }] });
  expect(blocked.text).toMatch(/substeps/);
  const assigned = tools.delegate({ tasks: [{ brief: child!.launchKey, title: 'Verify' }] });
  const card = () => runtime.overlay(sessionId)?.messages.find(message => message.input?.tool === 'delegate')?.input;
  await until(() => !!card(), 'the orchestrator asks to delegate');
  await service.saveManual(id, { item: 2, checked: true });
  expect(fake.starts).toHaveLength(1);
  await runtime.answer(sessionId, card()!.id, { optionId: 'allow' });
  expect((await assigned).text).toMatch(/Started/);
  await quiesce(workspace, fake);
  const worker = (await read()).items[1]!.launchedSessionId!;
  expect(worker).toBeTruthy();
  expect((await read()).items[0]!.checked).toBe(false);
  expect((await tools.delegate({ tasks: [{ brief: child!.launchKey, title: 'Verify' }] })).text).toContain(worker);

  const reloaded = runtime.followupRuns = new FollowupRuns(settings, workspace, runtime, service);
  expect(await reloaded.start(id, undefined, discover)).toEqual({ sessionId });
  expect((await runtime.delegation.hostFor(worker).sendNote({ session: sessionId, note: COMPLETE_ITEM })).isError).not.toBe(true);
  expect((await read()).items[0]!.checked).toBe(true);
  const completed = (await read()).items[1]!;
  expect(completed).toMatchObject({ checked: true, agentCompletion: { title: 'Verify' } });
  const before = await read();
  await service.saveManual(id, {
    original: { title: before.title, items: before.items },
    edit: { title: before.title, items: [{ text: 'Check documentation', checked: false }, ...before.items] },
    itemOrigins: [null, 0, 1, 2],
  });
  await reloaded.undo(id, completed.agentCompletion!.token);
  expect((await read()).items[1]!.checked).toBe(false);
  expect((await read()).items[2]).toMatchObject({ checked: false, launchedSessionId: worker });
  await runtime.delegation.hostFor(worker).sendNote({ session: sessionId, note: COMPLETE_ITEM });
  expect((await read()).items[1]!.checked).toBe(true);
  expect((await read()).items[2]!.agentCompletion!.token).not.toBe(completed.agentCompletion!.token);
  service.close();
});

it('rolls nested completion up through each ancestor without checking siblings', () => {
  const run = { title: 'Release', runSessionId: 'run', items: [
    { text: 'Release', checked: false },
    { text: 'Build', depth: 1, checked: false },
    { text: 'Compile', depth: 2, checked: false },
    { text: 'Publish', depth: 1, checked: false },
  ] };
  const compile = changeChecklist(run, { item: 2, checked: true });
  expect(compile.items.map(item => item.checked)).toEqual([false, true, true, false]);
  const publish = changeChecklist(compile, { item: 3, checked: true });
  expect(publish.items.every(item => item.checked)).toBe(true);
  expect(changeChecklist(publish, { item: 2, checked: false }).items.map(item => item.checked))
    .toEqual([false, false, false, true]);
});
