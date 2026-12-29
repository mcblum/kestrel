import { expect, it } from 'vitest';
import { PLAN_NOT_ASKED, PLAN_STARTS_ITS_OWN, REVIEW_NO_PLAN } from './plans.ts';
import { ask, keyOf, planDesk, repo, reviewed, rowOf, saved, settle } from './plan-test-support.ts';

const run = async (d: ReturnType<typeof planDesk>, id: string) => (await d.runtime.held.perform('followups.run', { id })) as { sessionId: string };
const oneTrack = { tracks: [{ steps: [{ name: 'Fix the schema', by: 'session', items: ['Schema'] }, { name: 'Publish the notes', by: 'you', items: ['Notes'] }] }], waits: [{ item: 'Notes', after: 'Schema', why: 'They describe it.' }] };

it('has an agent review the list and keeps its plan with the followup, starting nothing', async () => {
  const d = planDesk();
  const shop = await repo(d, 'Shop');
  const id = await saved(d, ['Schema', 'Notes'], shop.id);
  const session = await reviewed(d, id, oneTrack);
  const row = await rowOf(d, id);
  expect(row.plan).toMatchObject({ state: 'ready', needs: { [keyOf(row, 'Notes')]: [{ key: keyOf(row, 'Schema'), why: 'They describe it.' }] } });
  expect(Object.values(row.plan!.boxes)).toMatchObject([{ name: 'Fix the schema', by: 'session', project: shop.id }, { name: 'Publish the notes', by: 'you', project: null }]);
  expect(Object.values(row.plan!.picks)).toEqual(['on', 'on']);
  expect(d.fake.starts).toHaveLength(1);
  expect(d.fake.starts[0]!.options.permission).toBe('auto');
  // Asked again, it is the same run; and its session cannot start the work itself.
  expect(await run(d, id)).toEqual({ sessionId: session });
  expect((await d.runtime.delegation.hostFor(session).delegate({ tasks: [{ project: 'Shop', brief: keyOf(row, 'Schema'), title: 'Schema' }] })).text).toBe(PLAN_STARTS_ITS_OWN);
  expect((await d.fake.starts[0]!.options.tools.followupPlan(oneTrack)).text).toMatch(/The user has the plan now/);
  d.service.close();
});

it('reviews on the Orchestrate choice of Who does what, and on the agent’s own default with none that can run here', async () => {
  const d = planDesk();
  const preset = (id: string, agent: 'claude' | 'codex') => ({ id, name: id, agent, model: `${id}-model`, effort: 'high', fast: true });
  const who = { ...await d.runtime.whoDoesWhat.current(), presets: [preset('away', 'codex'), preset('lead', 'claude')] };
  // The first choice's agent is not connected here: the next one plans.
  await d.runtime.whoDoesWhat.set({ ...who, orchestrators: ['away', 'lead'] });
  await run(d, await saved(d, ['Schema']));
  await settle(d);
  expect(d.fake.starts[0]!.options).toMatchObject({ model: 'lead-model', effort: 'high', fast: true });
  await d.runtime.whoDoesWhat.set({ ...who, orchestrators: ['away'] });
  await run(d, await saved(d, ['Notes']));
  await settle(d);
  expect(d.fake.starts).toHaveLength(2);
  expect(d.fake.starts[1]!.options.model).toBeUndefined();
  d.service.close();
});

it('refuses a plan that leaves an item out or makes one up, saves nothing, and takes the mended one', async () => {
  const d = planDesk();
  const id = await saved(d, ['Schema', 'Notes']);
  const answers: string[] = [];
  d.fake.script = async (turn) => {
    const [a, b] = (await rowOf(d, id)).items.map((i) => i.key!);
    const step = (items: string[]) => ({ tracks: [{ steps: [{ name: 'Fix the schema', by: 'session', items }] }] });
    answers.push((await turn.options.tools.followupPlan(step([a!, 'made-up']))).text);
    answers.push((await rowOf(d, id)).plan!.state);
    answers.push((await turn.options.tools.followupPlan(step([a!, b!]))).text);
  };
  await run(d, id);
  await settle(d);
  expect(answers[0]).toMatch(/“made-up” is not the key.*\n.*“Notes”.*missing/);
  expect(answers.slice(1)).toEqual(['reviewing', expect.stringContaining('The plan is saved: 1 step in 1 track')]);
  d.service.close();
});

it('is no tool for a session that reviews no list', async () => {
  const d = planDesk();
  await d.runtime.start({ agent: 'claude', projectId: null, prompt: 'Hello' });
  expect(await d.fake.starts[0]!.options.tools.followupPlan(oneTrack)).toEqual({ isError: true, text: PLAN_NOT_ASKED });
  d.service.close();
});

it('says that a review that ended with no plan failed, and reviews again in the same session', async () => {
  const d = planDesk();
  const id = await saved(d, ['Schema', 'Notes']);
  const { sessionId } = await run(d, id);
  await settle(d);
  expect((await rowOf(d, id)).plan).toMatchObject({ state: 'failed', why: REVIEW_NO_PLAN });
  const list = await rowOf(d, id);
  d.fake.script = async (turn) => { await turn.options.tools.followupPlan({ tracks: [{ steps: [{ name: 'All of it', by: 'session', items: list.items.map((i) => i.key!) }] }] }); };
  await ask(d, id, { do: 'review' });
  await settle(d);
  const after = await rowOf(d, id);
  expect(after).toMatchObject({ runSessionId: sessionId, plan: { state: 'ready' } });
  expect(after.plan).not.toHaveProperty('why');
  expect(d.fake.starts).toHaveLength(1);
  d.service.close();
});

it('cancels a review: its turn stops, a late plan is refused, and it can be reviewed again', async () => {
  const d = planDesk();
  const id = await saved(d, ['Schema']);
  d.fake.hold = true;
  const { sessionId } = await run(d, id);
  await ask(d, id, { do: 'cancel' });
  expect(d.runtime.isRunning(sessionId)).toBe(false);
  expect((await d.fake.starts[0]!.options.tools.followupPlan({ tracks: [] })).text).toMatch(/cancelled this review/);
  await settle(d);
  expect((await rowOf(d, id)).plan!.state).toBe('cancelled');
  await expect(ask(d, id, { do: 'cancel' })).rejects.toThrow('over already');
  await ask(d, id, { do: 'review' });
  expect((await rowOf(d, id)).plan!.state).toBe('reviewing');
  await ask(d, id, { do: 'cancel' });
  d.service.close();
});

it('takes a review that Kestrel stopped under for failed after a restart, with a retry', async () => {
  const d = planDesk();
  const id = await saved(d, ['Schema']);
  // Written down, and stopped before its session was made.
  const start = d.runtime.start.bind(d.runtime);
  d.runtime.start = async () => { throw new Error('stopped'); };
  await expect(run(d, id)).rejects.toThrow('stopped');
  d.runtime.start = start;
  d.service.close();
  const again = d.restarted();
  await settle(again);
  expect((await rowOf(again, id)).plan).toMatchObject({ state: 'failed' });
  await ask(again, id, { do: 'review' });
  expect(again.fake.starts).toHaveLength(1);
  await settle(again);
  again.service.close();
});

it('starts nothing to review when every item is done, and refuses settings that name what is not there', async () => {
  const d = planDesk();
  const id = await saved(d, ['Schema']);
  await reviewed(d, id, { tracks: [{ steps: [{ name: 'Fix the schema', by: 'session', items: ['Schema'] }] }] });
  const box = Object.keys((await rowOf(d, id)).plan!.boxes)[0]!;
  await expect(ask(d, id, { do: 'box', box, set: { project: 'gone' } })).rejects.toThrow('no longer available');
  await expect(ask(d, id, { do: 'box', box, set: { machines: ['gone'] } })).rejects.toThrow('cannot take work');
  await expect(ask(d, id, { do: 'box', box, set: { by: 'factory', factory: 'gone' } })).rejects.toThrow('not on this account');
  await expect(ask(d, id, { do: 'box', box, set: { name: `Use ghp_${'a1B2'.repeat(9)}` } })).rejects.toThrow('holds a key');
  await ask(d, id, { do: 'box', box, set: { name: 'Mend the schema' } });
  expect((await rowOf(d, id)).plan!.boxes[box]!.name).toBe('Mend the schema');
  const done = await saved(d, ['Notes']);
  await d.service.saveManual(done, { item: 0, checked: true });
  await expect(run(d, done)).rejects.toThrow('no unchecked');
  d.service.close();
});
