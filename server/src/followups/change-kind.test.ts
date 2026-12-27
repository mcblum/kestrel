// What an orchestrator proposes because the user asked: a card, nothing written before it is accepted, and never twice.
import { afterEach, expect, it, vi } from 'vitest';
import type { Turn } from '../test-agent.ts';
import { CHANGE_NOT_ASKED, CHANGE_NOT_YOUR_TRACK, CHANGE_NOT_YOURS } from './change-kind.ts';
import { ask, confirm, keyOf, planDesk, repo, reviewed, rowOf, saved, settle, type PlanDesk } from './plan-test-support.ts';

const open: PlanDesk[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of open.splice(0)) d.service.close();
});

type Args = Parameters<Turn['options']['tools']['followupChange']>[0];
async function run() {
  const d = planDesk();
  open.push(d);
  const project = await repo(d, 'Shop');
  await repo(d, 'Mailer');
  const id = await saved(d, ['Schema', 'Notes'], project.id);
  const lead = await reviewed(d, id, { tracks: [{ name: 'Data', steps: [{ name: 'Schema', by: 'session', items: ['Schema'] }] }, { name: 'Words', steps: [{ name: 'Notes', by: 'session', items: ['Notes'] }] }] });
  return { d, id, lead, project };
}
/** The user writes to the orchestrator, which calls the tool in that turn. */
async function asked(d: PlanDesk, lead: string, args: Args) {
  let said: { isError?: boolean; text: string } = { text: '' };
  d.fake.script = async (turn) => { if (turn.text.includes('Please')) said = await turn.options.tools.followupChange(args); };
  await d.runtime.reply(lead, 'Please change the run.', {});
  await settle(d);
  d.fake.script = () => undefined;
  return said;
}
const cards = async (d: PlanDesk, lead: string) => (await d.runtime.suggestions.cardsIn(lead)).filter((c) => c.kind === 'run-change');
const track = { name: 'Receipts', project: 'mailer', items: [{ text: 'Write the template', context: 'Use the old one.' }, { text: 'Send it' }] };

it('puts a track on a card, writes nothing before it is accepted, then adds and starts exactly it', async () => {
  const { d, id, lead } = await run();
  const before = (await rowOf(d, id)).plan;
  expect((await asked(d, lead, { track })).text).toMatch(/until the user accepts/);
  expect((await rowOf(d, id)).plan).toEqual(before);
  const [card] = await cards(d, lead);
  expect(card).toMatchObject({ state: 'open', title: 'Add the track “Receipts” and start it', detail: '- Write the template\n- Send it', buttons: [{ label: 'Add and start track' }] });
  await d.runtime.suggestions.answer(lead, card!.id, 'accept');
  await settle(d);
  const row = await rowOf(d, id);
  expect(row.items.slice(2).map((i) => [i.text, i.context])).toEqual([['Write the template', 'Use the old one.'], ['Send it', undefined]]);
  // Only what the card showed has started.
  expect(row.items.map((i) => row.plan!.picks[i.key!])).toEqual(['on', 'on', 'go', 'go']);
  expect(Object.values(row.plan!.work).flat()).toHaveLength(1);
  await expect(d.runtime.suggestions.answer(lead, card!.id, 'accept')).rejects.toThrow();
  expect((await rowOf(d, id)).items).toHaveLength(4);
});

it('adds nothing twice when Kestrel stopped before the card said it was accepted', async () => {
  const { d, id, lead } = await run();
  await asked(d, lead, { track });
  const [card] = await cards(d, lead);
  await d.runtime.suggestions.answer(lead, card!.id, 'accept', undefined, undefined, undefined, { answers: { items: 'Write the template\nSend them all' } });
  await settle(d);
  // The card as it was before, and nothing in memory of the answer.
  d.runtime.suggestions['pressed'].delete(card!.id);
  d.runtime.suggestions.replace(card!);
  await d.runtime.suggestions.answer(lead, card!.id, 'accept');
  await settle(d);
  expect((await rowOf(d, id)).items.map((i) => i.text)).toEqual(['Schema', 'Notes', 'Write the template', 'Send them all']);
});

it('takes the user’s edits of the card, and changes nothing on Cancel', async () => {
  const { d, id, lead } = await run();
  await asked(d, lead, { track });
  const [first] = await cards(d, lead);
  await d.runtime.suggestions.dismiss(lead, first!.id);
  expect((await rowOf(d, id)).items).toHaveLength(2);
  await asked(d, lead, { track });
  const second = (await cards(d, lead)).find((c) => c.state === 'open')!;
  await d.runtime.suggestions.answer(lead, second.id, 'accept', undefined, undefined, undefined, { answers: { name: 'Mail', items: 'Write the template' } });
  await settle(d);
  const row = await rowOf(d, id);
  expect(row.items.slice(2).map((i) => [i.text, i.context])).toEqual([['Write the template', 'Use the old one.']]);
  expect(Object.values(row.plan!.names!)).toContain('Mail');
});

it('leaves the card open, and the plan as it was, when it cannot start', async () => {
  const { d, id, lead } = await run();
  await asked(d, lead, { track });
  const [card] = await cards(d, lead);
  const write = vi.spyOn(d.service, 'run').mockRejectedValue(Object.assign(new (await import('@kestrel/agent-contract/core')).Refused('None of its computers can take it.')));
  await expect(d.runtime.suggestions.answer(lead, card!.id, 'accept')).rejects.toThrow(/None of its computers/);
  write.mockRestore();
  expect((await cards(d, lead))[0]!.state).toBe('open');
  expect((await rowOf(d, id)).items).toHaveLength(2);
});

it('deletes an item only by the user’s click', async () => {
  const { d, id, lead } = await run();
  await asked(d, lead, { remove: { item: keyOf(await rowOf(d, id), 'Notes'), delete: true } });
  expect((await rowOf(d, id)).items).toHaveLength(2);
  const [card] = await cards(d, lead);
  expect(card).toMatchObject({ buttons: [{ label: 'Remove and delete item' }], reason: expect.stringMatching(/deleted/) });
  await d.runtime.suggestions.answer(lead, card!.id, 'accept');
  expect((await rowOf(d, id)).items.map((i) => i.text)).toEqual(['Schema']);
});

it('is refused in a turn the user did not begin, to other sessions, and for what cannot be done', async () => {
  const { d, id, lead } = await run();
  const own = d.runtime['toolHost'](lead);
  expect(await own.followupChange({ track })).toEqual({ isError: true, text: CHANGE_NOT_ASKED });
  await confirm(d, id);
  const worker = (await rowOf(d, id)).items[0]!.launchedSessionId!;
  expect(await d.runtime['toolHost'](worker).followupChange({ track })).toEqual({ isError: true, text: CHANGE_NOT_YOURS });
  expect(await asked(d, lead, { track: { ...track, project: 'Nowhere' } })).toMatchObject({ isError: true, text: expect.stringMatching(/no project “Nowhere”/) });
  expect(await asked(d, lead, { item: { text: 'More' } })).toMatchObject({ isError: true, text: expect.stringMatching(/Data, Words/) });
  expect(await asked(d, lead, { remove: { item: keyOf(await rowOf(d, id), 'Schema') } })).toMatchObject({ isError: true });
  expect(await asked(d, lead, {})).toMatchObject({ isError: true });
  expect(await cards(d, lead)).toEqual([]);
});

it('drops the notes of an item the user rewrote on the card, and keeps those of one left as it was', async () => {
  const { d, id, lead } = await run();
  for (const text of ['Write it anew', 'Write the page']) {
    await asked(d, lead, { item: { text: 'Write the page', context: 'Use the old one.', track: 'Data' } });
    const card = (await cards(d, lead)).find((c) => c.state === 'open')!;
    await d.runtime.suggestions.answer(lead, card.id, 'accept', undefined, undefined, undefined, { answers: { items: text } });
    await settle(d);
  }
  expect((await rowOf(d, id)).items.slice(2).map((i) => [i.text, i.context])).toEqual([['Write it anew', undefined], ['Write the page', 'Use the old one.']]);
});

it('keeps a track’s orchestrator to its own track, also when the item moved after the card was shown', async () => {
  const { d, id, lead } = await run();
  await d.service.plan(id, (plan) => ({ ...plan!, policy: { ...plan!.policy!, orchestrators: 'track' } }));
  const row = await rowOf(d, id);
  const [data, words] = Object.keys(row.plan!.tracks).sort((a, b) => row.plan!.tracks[a]! - row.plan!.tracks[b]!);
  // The run's own session stands in for the track's.
  await d.service.plan(id, (plan) => ({ ...plan!, orchestrators: { [data!]: { id: lead, at: 1, state: 'started' } } }));
  for (const args of [{ track }, { item: { text: 'More', track: 'Words' } }, { remove: { item: keyOf(row, 'Notes') } }]) {
    expect(await asked(d, lead, args)).toEqual({ isError: true, text: CHANGE_NOT_YOUR_TRACK });
  }
  expect((await asked(d, lead, { remove: { item: keyOf(row, 'Schema'), delete: true } })).isError).toBeUndefined();
  const [card] = await cards(d, lead);
  await ask(d, id, { do: 'move', item: keyOf(row, 'Schema'), to: { track: words! } });
  await expect(d.runtime.suggestions.answer(lead, card!.id, 'accept')).rejects.toThrow(CHANGE_NOT_YOUR_TRACK);
  expect((await rowOf(d, id)).items).toHaveLength(2);
});

it('deletes nothing of another track when the item moves while the accepted change is being made', async () => {
  const { d, id, lead } = await run();
  const row = await rowOf(d, id);
  const [data, words] = Object.keys(row.plan!.tracks).sort((a, b) => row.plan!.tracks[a]! - row.plan!.tracks[b]!);
  await d.service.plan(id, (plan) => ({ ...plan!, policy: { ...plan!.policy!, orchestrators: 'track' }, orchestrators: { [data!]: { id: lead, at: 1, state: 'started' } } }));
  await asked(d, lead, { remove: { item: keyOf(row, 'Schema'), delete: true } });
  const [card] = await cards(d, lead);
  // Moved after everything was read for the change, right before its write.
  const write = d.service.run.bind(d.service);
  vi.spyOn(d.service, 'run').mockImplementationOnce(async (list, change) => {
    await ask(d, id, { do: 'move', item: keyOf(row, 'Schema'), to: { track: words! } });
    return write(list, change);
  });
  await expect(d.runtime.suggestions.answer(lead, card!.id, 'accept')).rejects.toThrow(CHANGE_NOT_YOUR_TRACK);
  expect((await rowOf(d, id)).items).toHaveLength(2);
});
