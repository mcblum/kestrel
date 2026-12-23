import { afterEach, expect, it } from 'vitest';
import { account, closeDesks, laptopWindow } from './two-desks.ts';

afterEach(closeDesks);

it('a laptop can continue a guide on its holder only after confirming provider usage', async () => {
  const { laptop, mini, quiesce } = await account({}, { withGuide: true });
  await mini.workspace.onboarding.read();
  await mini.workspace.onboarding.save('complete');
  const { id } = (await mini.workspace.state()).sessions[0]!;
  const publish = async () => {
    await quiesce();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    return (await laptop.workspace.view()).sessions.find(s => s.id === id);
  };
  expect(await publish()).toMatchObject({ runsOn: mini.id(), purpose: 'onboarding' });
  const window = await laptopWindow(laptop, true);
  const path = `/api/sessions/${id}/reply`;
  const reply = { text: 'How do I start?', agent: 'codex' };
  expect((await window.post(path, reply)).body?.error).toMatch(/Confirm provider usage/);
  expect((await window.post(path, { ...reply, confirmUsage: 'yes' })).status).toBe(400);
  expect(mini.fake.starts).toHaveLength(0);
  expect(await window.post(path, { ...reply, confirmUsage: true })).toMatchObject({ status: 200, body: { outcome: 'sent' } });
  await mini.settle();
  expect(mini.fake.starts).toHaveLength(1);
  expect(mini.fake.starts[0]!.prompt).toContain('Example assistant');
  expect(laptop.fake.starts).toHaveLength(0);
  expect(await publish()).toMatchObject({ runsOn: mini.id(), purpose: 'onboarding-live', agent: 'codex' });
});

async function syncGuides({ laptop, mini, quiesce }: Awaited<ReturnType<typeof account>>) {
  // A losing desk publishes the removals in its next pass.
  for (let pass = 0; pass < 2; pass++) {
    await quiesce();
    for (const d of [laptop, mini]) await d.desk.held!.run();
    for (const d of [mini, laptop]) {
      await d.desk.projects!.run();
      await d.desk.replica!.run();
    }
  }
  await quiesce();
}

it('skips first-run seeding when the account already has a guide, even after a rename', async () => {
  const a = await account({}, { withGuide: true, projects: true });
  await a.mini.workspace.onboarding.read();
  const { newGuideId } = await a.mini.workspace.onboarding.save('complete');
  await a.mini.workspace.renameProject(newGuideId!, 'Getting started');
  await syncGuides(a);
  await a.laptop.workspace.onboarding.read();
  expect(await a.laptop.workspace.onboarding.save('complete')).toEqual({ step: 'complete' });
  expect(await a.laptop.persistence.isEmpty()).toBe(true);
  expect((await a.laptop.workspace.view()).sessions).toHaveLength(7);
});

it('keeps the earlier set on both desktops after independent first runs before linking', async () => {
  const started: string[] = [];
  const a = await account({}, { withGuide: true, projects: true, beforeConnect: async (_, ws) => {
    await ws.onboarding.read();
    const { newGuideId } = await ws.onboarding.save('complete');
    started.push(newGuideId!);
  } });
  expect(new Set(started).size).toBe(2);
  await syncGuides(a);
  for (const desk of [a.laptop, a.mini]) {
    const view = await desk.workspace.view();
    expect(view.projects.map(p => p.name)).toEqual(['Kestrel Onboarding']);
    expect(view.sessions).toHaveLength(7);
    expect(view.sessions.every(s => s.purpose === 'onboarding' && s.startedIn === view.projects[0]!.id)).toBe(true);
  }
  expect((await a.laptop.workspace.state()).projects.map(p => p.id)).toEqual([started[0]]);
  expect(await a.mini.persistence.isEmpty()).toBe(true);
});

it('keeps a live conversation on the losing desktop and removes only its scripted examples', async () => {
  let live = '';
  const a = await account({}, { withGuide: true, projects: true, beforeConnect: async (name, ws, runtime) => {
    await ws.onboarding.read();
    await ws.onboarding.save('complete');
    if (name === 'Mac mini') {
      live = (await ws.state()).sessions[0]!.id;
      await runtime.reply(live, 'Keep this conversation', {}, { agent: 'codex', confirmUsage: true });
      await runtime.idle(live);
    }
  } });
  await syncGuides(a);
  for (const desk of [a.laptop, a.mini]) {
    const { sessions } = await desk.workspace.view();
    expect(sessions.filter(s => s.purpose === 'onboarding')).toHaveLength(7);
    expect(sessions.find(s => s.id === live)?.purpose).toBe('onboarding-live');
  }
  expect((await a.mini.workspace.state()).sessions.map(s => s.id)).toEqual([live]);
  expect((await a.mini.workspace.storedDetail(live))?.messages.some(m => m.text === 'Keep this conversation')).toBe(true);
});
