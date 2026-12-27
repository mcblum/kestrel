// Changing a run while it is in progress, through the operation a window asks (followups.plan): the list and its plan
// change together, what is added waits for the user, and nothing that started is taken away.
import { afterEach, expect, it, vi } from 'vitest';
import { Refused } from '@kestrel/agent-contract/core';
import { layoutOf, removalOf } from '@kestrel/factories';
import { followupOf } from '../shared/account-followups.ts';
import { planOf } from '../shared/followup-plan-fields.ts';
import { askOfPlan, RUNNER_IS_OLDER } from './held-ops.ts';
import { ask, confirm, keyOf, planDesk, repo, reviewed, rowOf, saved, settle, type PlanDesk } from './plan-test-support.ts';

const open: PlanDesk[] = [];
const kept = <T extends PlanDesk>(d: T): T => {
  open.push(d);
  return d;
};
afterEach(() => {
  for (const d of open.splice(0)) d.service.close();
});
const step = (name: string) => ({ name, by: 'session' as const, items: [name] });
const KEY = 'added-by-the-window';
const started = async (d: PlanDesk): Promise<string[]> => {
  const { sessions, links } = await d.workspace.state();
  return links.filter((l) => l.kind === 'delegate').map((l) => sessions.find((s) => s.id === l.childId)!.title);
};
const tracks = async (d: PlanDesk, id: string) => {
  const row = await rowOf(d, id);
  return layoutOf(row.plan!, row, await d.runs.plans.facts(row)).tracks;
};
const running = async (d: PlanDesk): Promise<string> => {
  const id = await saved(d, ['Schema', 'Screen', 'Notes']);
  await reviewed(d, id, { tracks: [{ name: 'Product', steps: [step('Schema'), step('Screen')] }, { steps: [step('Notes')] }], waits: [{ item: 'Notes', after: 'Screen', why: 'Describes it' }] });
  await confirm(d, id);
  return id;
};
const check = async (d: PlanDesk, id: string, text: string) => {
  await d.service.saveManual(id, { item: (await rowOf(d, id)).items.findIndex((i) => i.text === text), checked: true });
  await settle(d);
};

it('adds an item to a running track, which starts only once the user confirms it', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const [product] = await tracks(d, id);
  expect(product!.name).toBe('Product');
  await ask(d, id, { do: 'add', key: KEY, text: 'Check the logs', to: { track: product!.id } });
  await check(d, id, 'Schema');
  await check(d, id, 'Screen');
  expect(await started(d)).toEqual(['Schema', 'Screen', 'Notes']);
  // Kestrel stopped and opened again: the item and its place were stored together.
  await d.runtime.shutdown();
  const again = kept(d.restarted());
  await confirm(again, id);
  expect(await started(again)).toEqual(['Schema', 'Screen', 'Notes', 'Check the logs']);
});

it('writes the list and the plan in one change, or nothing', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const seen: boolean[] = [];
  const book = d.workspace.followups;
  const change = book.change.bind(book);
  vi.spyOn(book, 'change').mockImplementation((work) => change(async (fields, now, tx) => {
    const result = await work(fields, now, tx);
    const list = followupOf(result.book, id)?.followup.items.some((i) => i.key === KEY) ?? false;
    seen.push(list === (planOf(result.book, id)?.places[KEY] !== undefined));
    return result;
  }));
  await ask(d, id, { do: 'add', key: KEY, text: 'More', to: { track: '+' } });
  await ask(d, id, { do: 'remove', item: KEY, delete: true });
  await ask(d, id, { do: 'add-track', name: 'Mail', items: [{ key: KEY, text: 'Write it' }, { key: `${KEY}-3`, text: 'Send it' }] });
  expect((await tracks(d, id)).at(-1)).toMatchObject({ name: 'Mail', boxes: [{ name: 'Mail', items: [{ text: 'Write it' }, { text: 'Send it' }] }] });
  expect(seen.length).toBeGreaterThanOrEqual(3);
  expect(seen).not.toContain(false);
  const before = JSON.stringify(await book.book());
  await expect(ask(d, id, { do: 'add', key: `${KEY}-2`, text: 'More', to: { track: 'gone' } })).rejects.toThrow(/plan changed/);
  expect(JSON.stringify(await book.book())).toBe(before);
});

it('adds a track in another project and starts it in one write, once, with one session', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const mailer = await repo(d, 'Mailer');
  const track = { do: 'add-track' as const, name: 'Refund emails', project: mailer.id, start: true as const, items: [{ key: KEY, text: 'Retry them' }, { key: `${KEY}-2`, text: 'Test it' }] };
  await expect(ask(d, id, { ...track, project: 'nowhere' })).rejects.toThrow(/no longer available/);
  await expect(d.runs.plans.ask(id, track, async () => { throw new Refused('No starts from there.'); })).rejects.toThrow('No starts from there.');
  expect((await rowOf(d, id)).items).toHaveLength(3);
  await ask(d, id, track);
  await ask(d, id, track);
  await settle(d);
  expect(await started(d)).toEqual(['Schema', 'Refund emails']);
  const { sessions } = await d.workspace.state();
  expect(sessions.find((s) => s.title === 'Refund emails')!.startedIn).toBe(mailer.id);
});

it('takes an item others wait for out of the run and leaves it on the list, starts what is free now, and puts it back', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const row = await rowOf(d, id);
  await expect(ask(d, id, { do: 'remove', item: keyOf(row, 'Schema') })).rejects.toThrow(/“Schema” has started/);
  const undo = removalOf(row.plan!, row, keyOf(row, 'Screen'))!;
  expect(undo.waited).toMatchObject([{ item: keyOf(row, 'Notes'), why: 'Describes it' }]);
  await ask(d, id, { do: 'remove', item: keyOf(row, 'Screen') });
  await settle(d);
  expect(await started(d)).toEqual(['Schema', 'Notes']);
  expect((await rowOf(d, id)).items.map((i) => i.text)).toEqual(['Schema', 'Screen', 'Notes']);
  await check(d, id, 'Schema');
  expect(await started(d)).toEqual(['Schema', 'Notes']);
  await ask(d, id, undo);
  await settle(d);
  const back = await rowOf(d, id);
  expect(back.items.map((i) => i.text)).toEqual(['Schema', 'Screen', 'Notes']);
  expect(back.plan!.picks[keyOf(row, 'Screen')]).toBe('go');
  expect(await started(d)).toEqual(['Schema', 'Notes', 'Screen']);
});

it('deletes an item from the run and the list, and puts both back', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const row = await rowOf(d, id);
  const undo = removalOf(row.plan!, row, keyOf(row, 'Screen'), true)!;
  await ask(d, id, { do: 'remove', item: keyOf(row, 'Screen'), delete: true });
  expect((await rowOf(d, id)).items.map((i) => i.text)).toEqual(['Schema', 'Notes']);
  await ask(d, id, undo);
  const back = await rowOf(d, id);
  expect(back.items.map((i) => i.text)).toEqual(['Schema', 'Screen', 'Notes']);
  expect(back.plan!.picks[keyOf(row, 'Screen')]).toBe('go');
});

it('names a track, and refuses words that look like a key', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const second = (await tracks(d, id))[1]!;
  await ask(d, id, { do: 'track', track: second.id, name: 'Writing' });
  expect((await tracks(d, id)).map((t) => t.name)).toEqual(['Product', 'Writing']);
  const secret = `ghp_${'a1B2'.repeat(9)}`;
  await expect(ask(d, id, { do: 'track', track: second.id, name: secret })).rejects.toThrow(/holds a key/);
  await expect(ask(d, id, { do: 'add', key: KEY, text: `Use ${secret}`, to: { track: '+' } })).rejects.toThrow(/holds a key/);
  await expect(ask(d, id, { do: 'add-track', name: 'Mail', items: [{ key: KEY, text: `Use ${secret}` }] })).rejects.toThrow(/holds a key/);
  await expect(ask(d, id, { do: 'add', key: KEY, text: 'Fine', context: secret, to: { track: '+' } })).rejects.toThrow(/holds a key/);
});

it('does not start put-back work for a device that may not start any', async () => {
  const d = kept(planDesk());
  const id = await running(d);
  const row = await rowOf(d, id);
  const undo = removalOf(row.plan!, row, keyOf(row, 'Screen'))!;
  await ask(d, id, { do: 'remove', item: keyOf(row, 'Screen') });
  const mayNot = async () => { throw new Refused('No starts from there.'); };
  await expect(d.runs.plans.ask(id, undo, mayNot)).rejects.toThrow('No starts from there.');
  await d.runs.plans.ask(id, { ...undo, pick: 'on' }, mayNot);
  expect((await rowOf(d, id)).plan!.picks[keyOf(row, 'Screen')]).toBe('on');
});

it('says that the computer that runs the list is older when it does not know the change', async () => {
  const older = { perform: async () => { throw new Refused('That is not a change to a plan.'); } };
  await expect(askOfPlan(older, 'f', { do: 'remove', item: 'a' })).rejects.toThrow(RUNNER_IS_OLDER);
  await expect(askOfPlan(older, 'f', { do: 'nonsense' })).rejects.toThrow('That is not a change to a plan.');
  const other = { perform: async () => { throw new Refused('Offline.'); } };
  await expect(askOfPlan(other, 'f', { do: 'remove', item: 'a' })).rejects.toThrow('Offline.');
});
