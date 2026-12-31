// The work of a confirmed plan: what starts, when, and that it starts once.
import { execFileSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { Refused } from '@kestrel/agent-contract/core';
import { BY_HAND_MS, boxesOf, dayOf, layoutOf } from '@kestrel/factories';
import { bookWithChange, followupOf } from '../shared/account-followups.ts';
import { HAS_SESSION, PLAN_HAS_ITEM } from './service.ts';
import { HELD_BY_HAND } from './words.ts';
import type { PlanDesk } from './plan-test-support.ts';
import { sessionOriginRun, type RequestOutcome } from '@kestrel/agent-contract/factories';
import { turnFactoriesOn } from '../test-factories.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { ask, confirm, keyOf, planDesk, repo, reviewed, rowOf, saved, settle } from './plan-test-support.ts';

const open: PlanDesk[] = [];
const desk = () => {
  const d = planDesk();
  open.push(d);
  return d;
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const d of open.splice(0)) d.service.close();
});

const step = (name: string, items: string[] = [name], more: object = {}) => ({ name, by: 'session' as const, items, ...more });
const box = async (d: PlanDesk, id: string, name: string) => {
  const row = await rowOf(d, id);
  return boxesOf(layoutOf(row.plan!, row, await d.runs.plans.facts(row))).find((b) => b.name === name)!;
};
/** The sessions started for the plan, by title, in order; the reviewing one left out. */
const started = async (d: PlanDesk) => {
  const { sessions, links } = await d.workspace.state();
  return links.filter((l) => l.kind === 'delegate').map((l) => sessions.find((s) => s.id === l.childId)!.title);
};
const check = async (d: PlanDesk, id: string, text: string) => {
  await d.service.saveManual(id, { item: (await rowOf(d, id)).items.findIndex((i) => i.text === text), checked: true });
  await settle(d);
};

it('starts tracks side by side and each box only when the one above it is done', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Screen', 'Notes']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Screen')] }, { steps: [step('Notes')] }] });
  expect(await started(d)).toEqual([]);
  await confirm(d, id);
  expect((await started(d)).sort()).toEqual(['Notes', 'Schema']);
  // A turn that ends with its item open is no completion.
  await settle(d);
  expect(await started(d)).toHaveLength(2);
  await check(d, id, 'Schema');
  expect(await started(d)).toContain('Screen');
});

it('gives a box one session, which checks its items one by one, and asks for no approval', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Index', 'Screen']);
  const run = await reviewed(d, id, { tracks: [{ steps: [step('Database', ['Schema', 'Index']), step('Screen')] }] });
  const choice = vi.spyOn(d.runtime, 'requestChoice');
  await confirm(d, id);
  const { work } = await box(d, id, 'Database');
  expect(work).toMatchObject([{ kind: 'session', state: 'started', items: [keyOf(await rowOf(d, id), 'Schema'), keyOf(await rowOf(d, id), 'Index')] }]);
  const worker = work[0]!;
  expect((await d.workspace.state()).links).toContainEqual(expect.objectContaining({ parentId: run, childId: worker.id }));
  expect((await rowOf(d, id)).items.slice(0, 2).map((i) => i.launchedSessionId)).toEqual([worker.id, worker.id]);
  // The work the user confirmed does not stop at its first command.
  expect(d.fake.starts.at(-1)!.options.permission).toBe('auto');
  const tools = d.fake.starts.at(-1)!.options.tools;
  const key = async (text: string) => keyOf(await rowOf(d, id), text);
  expect(d.fake.starts.at(-1)!.prompt).toContain(`{"key":"${await key('Index')}","text":"Index"}`);
  // The list shifts under it: the number it might have used is another of its items now, so only keys are taken.
  const before = await rowOf(d, id);
  await d.service.saveManual(id, { original: { title: before.title, items: before.items }, edit: { title: before.title, items: [{ text: 'Added', checked: false }, ...before.items.map(({ text, checked }) => ({ text, checked }))] }, itemOrigins: [null, 0, 1, 2] });
  expect((await tools.followupCheck({ followup: id, item: 1 })).text).toMatch(/key/);
  expect((await tools.followupCheck({ followup: id, item: await key('Schema') })).isError).toBeFalsy();
  await settle(d);
  expect(await started(d)).toEqual(['Database']);
  await tools.followupCheck({ followup: id, item: await key('Index') });
  await settle(d);
  expect(await started(d)).toEqual(['Database', 'Screen']);
  expect(choice).not.toHaveBeenCalled();
});

it('holds a box for an item in another track, and for one the user does', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Sign the form', 'Screen']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }, { steps: [{ ...step('Sign the form'), by: 'you' }] }, { steps: [step('Screen')] }], waits: [{ item: 'Screen', after: 'Schema', why: 'Reads it.' }, { item: 'Screen', after: 'Sign the form', why: 'Needs approval.' }] });
  await confirm(d, id);
  expect(await started(d)).toEqual(['Schema']);
  await check(d, id, 'Schema');
  expect(await started(d)).toEqual(['Schema']);
  await check(d, id, 'Sign the form');
  expect(await started(d)).toEqual(['Schema', 'Screen']);
});

it('starts only what was confirmed, and the rest when it is added during the run', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Notes']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }, { steps: [step('Notes')] }] });
  const notes = keyOf(await rowOf(d, id), 'Notes');
  await ask(d, id, { do: 'pick', items: [notes], on: false });
  await confirm(d, id);
  expect(await started(d)).toEqual(['Schema']);
  await ask(d, id, { do: 'pick', items: [notes], on: true });
  await settle(d);
  // Chosen is not confirmed.
  expect(await started(d)).toEqual(['Schema']);
  await confirm(d, id);
  expect(await started(d)).toEqual(['Schema', 'Notes']);
});

it('keeps boxes over the limit waiting, says nothing is wrong, and starts them when there is room', async () => {
  const d = desk();
  await d.workspace.limits.set({ ...(await d.workspace.limits.current()), maxLiveSessionsPerTree: 1 });
  const id = await saved(d, ['Schema', 'Notes']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }, { steps: [step('Notes')] }] });
  d.fake.hold = true;
  await confirm(d, id);
  expect(await started(d)).toEqual(['Schema']);
  expect(await box(d, id, 'Notes')).toMatchObject({ work: [] });
  d.fake.hold = false;
  d.fake.turns.at(-1)!.done();
  await settle(d);
  expect(await started(d)).toEqual(['Schema', 'Notes']);
});

it('waits for a date and starts on its day', async () => {
  const d = desk();
  const id = await saved(d, ['Notes', 'Schema']);
  const tomorrow = dayOf(Date.now() + 36 * 3_600_000);
  await reviewed(d, id, { tracks: [{ steps: [step('Notes')] }, { steps: [step('Schema')] }], dates: [{ item: 'Notes', not_before: tomorrow }] });
  await confirm(d, id);
  expect(await started(d)).toEqual(['Schema']);
  const later = Date.now() + 3 * 86_400_000;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  await d.runs.engine.run();
  await settle(d);
  expect(await started(d)).toContain('Notes');
  vi.restoreAllMocks();
});

it('says why a box did not start, holds what waits for it, and starts it when tried again', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Screen']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Screen')] }] });
  const start = vi.spyOn(d.runtime.delegation, 'startPlanned').mockRejectedValueOnce(new Refused('No such model.'));
  await confirm(d, id);
  const stopped = await box(d, id, 'Schema');
  expect(stopped.work).toMatchObject([{ state: 'refused', why: 'No such model.' }]);
  // Another pass with nothing new does not try by itself.
  await d.runs.engine.run();
  expect(start).toHaveBeenCalledTimes(1);
  await ask(d, id, { do: 'retry', box: stopped.id });
  await settle(d);
  expect(await started(d)).toEqual(['Schema']);
  expect((await box(d, id, 'Schema')).work).toMatchObject([{ over: true }, { state: 'started' }]);
});

it('tries a stopped session again in a new one, and keeps the first try on the box', async () => {
  const d = desk();
  const id = await saved(d, ['Schema']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }] });
  d.fake.hold = true;
  await confirm(d, id);
  const first = (await box(d, id, 'Schema')).work[0]!.id;
  await expect(ask(d, id, { do: 'retry', box: (await box(d, id, 'Schema')).id })).rejects.toThrow('still under way');
  await d.runtime.stop(first);
  d.fake.hold = false;
  await settle(d);
  await ask(d, id, { do: 'retry', box: (await box(d, id, 'Schema')).id });
  await settle(d);
  const { work } = await box(d, id, 'Schema');
  expect(work.map((w) => w.id)).toEqual([first, expect.not.stringMatching(first)]);
  expect((await rowOf(d, id)).items[0]!.launchedSessionId).toBe(work[1]!.id);
  expect(d.fake.turns.findLast((t) => t.text.includes('Item key:'))!.text).toContain(first);
});

it('takes up a start Kestrel stopped under, once, whether or not its session was made', async () => {
  for (const made of [false, true]) {
    const d = desk();
    const id = await saved(d, ['Schema']);
    await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }] });
    const real = d.runtime.delegation.startPlanned.bind(d.runtime.delegation);
    let began = () => {};
    const reached = new Promise<void>((done) => { began = done; });
    // Stopped mid-start: nothing after it is written down.
    d.runtime.delegation.startPlanned = async (...args) => {
      if (made) await real(...args);
      began();
      return new Promise(() => {});
    };
    await ask(d, id, { do: 'start', items: [keyOf(await rowOf(d, id), 'Schema')] });
    await reached;
    const reserved = (await box(d, id, 'Schema')).work;
    expect(reserved).toMatchObject([{ state: 'starting' }]);
    const again = d.restarted();
    open.push(again);
    await settle(again);
    expect(await started(again)).toEqual(['Schema']);
    expect((await box(again, id, 'Schema')).work).toMatchObject([{ id: reserved[0]!.id, state: 'started' }]);
    await again.runs.engine.run();
    expect(await started(again)).toHaveLength(1);
    open.splice(open.indexOf(d), 1);
  }
});

it('follows a list edited during the run: a new item waits to be chosen, a removed one holds nothing up', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Screen']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Screen')] }] });
  await confirm(d, id);
  const row = await rowOf(d, id);
  const kept = row.items.filter((i) => i.text !== 'Schema');
  await d.service.saveManual(id, { edit: { title: row.title, items: [...kept.map(({ text, checked }) => ({ text, checked })), { text: 'Docs', checked: false }] }, original: { title: row.title, items: row.items }, itemOrigins: [...kept.map((i) => row.items.indexOf(i)), null] });
  await settle(d);
  expect(await started(d)).toEqual(['Schema', 'Screen']);
  expect((await box(d, id, 'Added since the plan')).items.map((i) => i.text)).toEqual(['Docs']);
});

it('starts nothing while its run is archived, and takes it up again', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Screen']);
  const run = await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Screen')] }] });
  await confirm(d, id);
  await d.workspace.setArchived('session', run, true);
  await check(d, id, 'Schema');
  const before = await started(d);
  expect(before).not.toContain('Screen');
  await ask(d, id, { do: 'resume' });
  await settle(d);
  expect(await started(d)).toContain('Screen');
});

it('starts a box in its own project with the agent and model chosen for it', async () => {
  const d = desk();
  const shop = await repo(d, 'Shop');
  const site = await repo(d, 'Site');
  const id = await saved(d, ['Schema'], shop.id);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }] });
  await ask(d, id, { do: 'box', box: (await box(d, id, 'Schema')).id, set: { project: site.id, agent: 'claude', model: 'model-a' } });
  await confirm(d, id);
  const { work } = await box(d, id, 'Schema');
  expect((await d.workspace.state()).sessions.find((s) => s.id === work[0]!.id)).toMatchObject({ startedIn: site.id, agent: 'claude' });
  expect(d.fake.starts.at(-1)!.options.model).toBe('model-a');
});

it('starts a box on the Build choice, unless the box names its own', async () => {
  const d = desk();
  const shop = await repo(d, 'Shop');
  const preset = { id: 'builder', name: 'Builder', agent: 'claude' as const, model: 'build-model', effort: 'high', fast: false };
  const who = await d.runtime.whoDoesWhat.current();
  await d.runtime.whoDoesWhat.set({ ...who, presets: [preset], roles: { ...who.roles, build: preset.id } });
  const id = await saved(d, ['Schema', 'Screen'], shop.id);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }, { steps: [step('Screen')] }] });
  await ask(d, id, { do: 'box', box: (await box(d, id, 'Screen')).id, set: { agent: 'claude', model: 'model-a' } });
  await confirm(d, id);
  expect(d.fake.starts.slice(1).map((s) => [s.options.model, s.options.effort])).toEqual([['build-model', 'high'], ['model-a', d.fake.starts[2]!.options.effort]]);
});

/** A list whose first item a factory does and whose second waits for it, confirmed. */
async function asked() {
  const d = desk();
  await turnFactoriesOn(d.runtime);
  const folder = makeRepoWithOrigin('config');
  const config = await d.runtime.registerProject(folder, 'Config');
  const factory = await d.runtime.factories.create({ name: 'Infrastructure', projects: ['example.org/team/config'] });
  const id = await saved(d, ['Runner', 'Screen']);
  const session = await reviewed(d, id, { tracks: [{ steps: [step('Runner'), step('Screen')] }] });
  await ask(d, id, { do: 'box', box: (await box(d, id, 'Runner')).id, set: { by: 'factory', factory: factory.id, project: config.id } });
  await confirm(d, id);
  const sent = async () => d.runtime.factoryRequests.sentBySession(session);
  const back = async (outcome: RequestOutcome, gen?: number) => {
    await d.runtime.factoryRequests.received({ arrival: (await sent())[0]!.arrival, factoryName: 'Infrastructure', run: sessionOriginRun(session), stage: null, outcome, ...(gen ? { gen } : {}) }, true);
    await settle(d);
  };
  return { d, id, session, sent, back, folder };
}

it('asks a factory for a box, says when it waits on the user, and checks its items when it comes back done', async () => {
  const { d, id, sent, back } = await asked();
  expect(await sent()).toMatchObject([{ factoryName: 'Infrastructure', project: 'example.org/team/config', waits: true }]);
  // Nobody can run its foreman here, so the request waits on the user.
  expect((await box(d, id, 'Runner')).work).toMatchObject([{ kind: 'request', state: 'started', asked: expect.any(String), arrival: (await sent())[0]!.arrival }]);
  expect(await started(d)).toEqual([]);
  const turns = d.fake.turns.length;
  await back({ result: 'done', summary: 'It runs.', runs: [] });
  expect((await rowOf(d, id)).items[0]).toMatchObject({ checked: true, agentCompletion: { title: 'Infrastructure' } });
  expect((await box(d, id, 'Runner')).work[0]).toMatchObject({ state: 'done' });
  expect((await box(d, id, 'Runner')).work[0]).not.toHaveProperty('asked');
  expect(await started(d)).toEqual(['Screen']);
  // The new session had a turn, and the run's own one: to judge what came back, with the request's own answer.
  const after = d.fake.turns.slice(turns).map((t) => t.text);
  expect(after.filter((t) => !t.includes('You orchestrate'))).toHaveLength(1);
  expect(after.filter((t) => t.includes('You orchestrate'))[0]).toContain('"step-done"');
});

it('stops at a request that failed, sends another when tried again, and takes a later end of the first for it', async () => {
  const { d, id, sent, back } = await asked();
  await back({ result: 'failed', summary: 'No room for it.', runs: ['r1'] });
  const runner = await box(d, id, 'Runner');
  expect(runner.work).toMatchObject([{ state: 'failed', why: expect.stringContaining('No room for it.') }]);
  expect(await started(d)).toEqual([]);
  await back({ result: 'done', summary: 'It runs after all.', runs: ['r1'] }, 1);
  expect((await rowOf(d, id)).items[0]!.checked).toBe(true);
  expect(await sent()).toHaveLength(1);
  expect(await started(d)).toEqual(['Screen']);
});

it('sends a request again for another try, once, and not again after a restart', async () => {
  const { d, id, session, sent, back } = await asked();
  await back({ result: 'declined', summary: 'Not this week.', runs: [] });
  await ask(d, id, { do: 'retry', box: (await box(d, id, 'Runner')).id });
  await settle(d);
  expect((await sent()).map((s) => s.ref)).toEqual((await box(d, id, 'Runner')).work.map((w) => w.id));
  expect(await sent()).toHaveLength(2);
  // Stopped after it was sent and before that was written on the plan.
  await d.service.plan(id, (plan) => ({ ...plan!, work: Object.fromEntries(Object.entries(plan!.work).map(([b, work]) => [b, work.map((w, i) => (i === 1 ? { ...w, state: 'starting' as const } : w))])) }));
  d.service.close();
  const again = d.restarted();
  open.splice(open.indexOf(d), 1, again);
  await settle(again);
  expect(await again.runtime.factoryRequests.sentBySession(session)).toHaveLength(2);
  expect((await box(again, id, 'Runner')).work[1]).toMatchObject({ state: 'started' });
});

it('sends no factory a question nobody answered, of a request an older Kestrel left half made', async () => {
  const { d, id, session, sent } = await asked();
  const runner = await box(d, id, 'Runner');
  await d.workspace.followups.change((fields, now) => {
    const { followup } = followupOf(fields, id)!;
    const decision = { options: [{ id: 'more', label: 'Add one' }, { id: 'less', label: 'Remove one' }] };
    return { book: bookWithChange(fields, id, followup, { ...followup, items: followup.items.map((i) => (i.text === 'Runner' ? { ...i, decision } : i)) }, now), answer: null };
  });
  await d.service.plan(id, (plan) => ({ ...plan!, work: { [runner.id]: [{ ...runner.work[0]!, id: 'left', state: 'starting' as const }] } }));
  d.service.close();
  const again = d.restarted();
  open.splice(open.indexOf(d), 1, again);
  await again.runs.engine.run();
  await settle(again);
  expect(await sent()).toHaveLength(1);
  expect(await again.runtime.factoryRequests.sentBySession(session)).toHaveLength(1);
  expect((await rowOf(again, id)).plan!.work[runner.id] ?? []).toEqual([]);
});

it('has a session troubleshoot a request that failed, told why and where, which finishes its items', async () => {
  const { d, id, sent, back, folder } = await asked();
  // A session of a run starts from what origin has.
  execFileSync('git', ['-C', folder, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
  // Its origin is only a name: a fetch fails at once instead of waiting for the network.
  vi.stubEnv('GIT_SSH_COMMAND', 'false');
  await back({ result: 'failed', summary: 'No room for it.', runs: ['r1'] });
  await ask(d, id, { do: 'troubleshoot', box: (await box(d, id, 'Runner')).id });
  await settle(d);
  const { by, work } = await box(d, id, 'Runner');
  expect([by, work]).toMatchObject(['session', [{ kind: 'request', over: true, troubleshoot: true }, { kind: 'session', state: 'started' }]]);
  expect(await started(d)).toEqual(['Troubleshoot: Runner']);
  expect(await sent()).toHaveLength(1);
  const told = d.fake.turns.findLast((t) => t.text.includes('Item key:'))!.text;
  expect(told).toContain('First find out why it failed');
  expect(told).toContain('No room for it.');
  expect(told).toContain((await sent())[0]!.arrival);
  await check(d, id, 'Runner');
  expect(await started(d)).toContain('Screen');
});

it.each([['failed', 'The disk is full.'], ['stopped', 'Its session was stopped.']])('tells who troubleshoots a session that started and then %s why', async (how, why) => {
  const d = desk();
  const id = await saved(d, ['Runner']);
  await reviewed(d, id, { tracks: [{ steps: [step('Runner')] }] });
  d.fake.hold = true;
  await confirm(d, id);
  const first = (await box(d, id, 'Runner')).work[0]!;
  expect(first).toMatchObject({ state: 'started' });
  if (how === 'failed') d.fake.turns.at(-1)!.emit({ type: 'failed', reason: why, kind: 'other' });
  else await d.runtime.stop(first.id);
  await settle(d);
  await ask(d, id, { do: 'troubleshoot', box: (await box(d, id, 'Runner')).id });
  await settle(d);
  const told = d.fake.turns.findLast((t) => t.text.includes('The failed try, as data:'))!.text;
  expect(told).toContain(why);
  expect(told).toContain(first.id);
});

it('keeps a try nobody answered as it is, and asks again under the same id only after a while', async () => {
  const d = desk();
  const id = await saved(d, ['Runner']);
  await turnFactoriesOn(d.runtime);
  await d.runtime.registerProject(makeRepoWithOrigin('config'), 'Config');
  const factory = await d.runtime.factories.create({ name: 'Infrastructure', projects: ['example.org/team/config'] });
  await reviewed(d, id, { tracks: [{ steps: [step('Runner')] }] });
  await ask(d, id, { do: 'box', box: (await box(d, id, 'Runner')).id, set: { by: 'factory', factory: factory.id, project: null } });
  const send = vi.spyOn(d.runtime.factoryRequests, 'sendFromSession').mockResolvedValue({ arrival: 'a', factoryName: 'Infrastructure', machine: { id: 'node', name: 'Worker' }, waits: true, uncertain: 'No answer yet.' });
  await confirm(d, id);
  const { work } = await box(d, id, 'Runner');
  expect(work).toMatchObject([{ state: 'starting', why: 'Infrastructure has not answered yet.' }]);
  await d.runs.engine.run();
  expect(send).toHaveBeenCalledTimes(1);
  send.mockRestore();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
  await d.runs.engine.run();
  clock.mockRestore();
  await settle(d);
  expect((await box(d, id, 'Runner')).work).toMatchObject([{ id: work[0]!.id, state: 'started' }]);
});

/** What the window's Start session does before its session is made: the item held, its key taken. Answers the key. */
const holdByHand = async (d: PlanDesk, id: string, text: string, attempt = `try-${text}`): Promise<string> => {
  const { items } = await rowOf(d, id);
  const at = items.findIndex((i) => i.text === text);
  const launchKey = items[at]!.launchKey ?? `key-${text}`;
  await ask(d, id, { do: 'hold', item: items[at]!.key!, attempt });
  await d.service.saveManual(id, { item: at, launchKey, expectSession: items[at]!.launchedSessionId ?? null, outline: items.map((i) => [i.text, i.depth ?? 0]) });
  return launchKey;
};
/** The window's own Start session of an item: its key taken, then its session named. */
const startByHand = async (d: PlanDesk, id: string, text: string): Promise<string> => {
  const launchKey = await holdByHand(d, id, text);
  const session = await d.runtime.start({ agent: 'claude', projectId: null, title: `By hand ${text}`, prompt: 'go' });
  await d.service.saveManual(id, { launchKey, launchedSessionId: session.id, expectSession: null, launchAttempt: `try-${text}` });
  await settle(d);
  return session.id;
};

it('leaves an item the user gave to a session of its own to that session, and holds what is below it until it is done', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Screen', 'Notes']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Screen'), step('Notes')] }] });
  await confirm(d, id);
  const mine = await startByHand(d, id, 'Screen');
  await check(d, id, 'Schema');
  expect(await started(d)).toEqual(['Schema']);
  expect(await box(d, id, 'Screen')).toMatchObject({ work: [], items: [{ own: { session: mine }, locked: true }] });
  expect((await rowOf(d, id)).items[1]!.launchedSessionId).toBe(mine);
  await check(d, id, 'Screen');
  expect(await started(d)).toEqual(['Schema', 'Notes']);
});

it('takes its try back when the user’s own session got the item while it was being started', async () => {
  const d = desk();
  const id = await saved(d, ['Schema']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }] });
  const mine = await d.runtime.start({ agent: 'claude', projectId: null, title: 'By hand', prompt: 'go' });
  await settle(d);
  const original = d.runtime.delegation.startPlanned.bind(d.runtime.delegation);
  vi.spyOn(d.runtime.delegation, 'startPlanned').mockImplementationOnce(async (parent, w) => {
    // A try holds its items against a start by hand here; what another computer wrote comes in with the book.
    await expect(startByHand(d, id, 'Schema')).rejects.toThrow(PLAN_HAS_ITEM);
    await d.workspace.followups.change((book, now) => {
      const { followup } = followupOf(book, id)!;
      return { book: bookWithChange(book, id, followup, { ...followup, items: followup.items.map((i) => ({ ...i, launchedSessionId: mine.id })) }, now), answer: undefined };
    });
    return original(parent, w);
  });
  await confirm(d, id);
  expect(await started(d)).toEqual([]);
  expect((await rowOf(d, id)).items[0]!.launchedSessionId).toBe(mine.id);
  expect(await box(d, id, 'Schema')).toMatchObject({ work: [], items: [{ own: { session: mine.id } }] });
  await expect(d.service.patch({ id }, { planLaunch: { keys: [keyOf(await rowOf(d, id), 'Schema')], session: 'another', tries: [] } })).rejects.toThrow('another session');
});

it.each(['linked', 'released', 'left'] as const)('starts nothing for an item the user is starting by hand, until that session is %s', async (end) => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Screen', 'Notes']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Screen'), step('Notes')] }] });
  await confirm(d, id);
  const launchKey = await holdByHand(d, id, 'Screen');
  // Its turn comes between the window's two writes, while the user's session is being made.
  await check(d, id, 'Schema');
  expect(await started(d)).toEqual(['Schema']);
  expect(await box(d, id, 'Screen')).toMatchObject({ work: [], items: [{ own: { session: null, stand: 'working' } }] });
  if (end === 'linked') {
    const session = await d.runtime.start({ agent: 'claude', projectId: null, title: 'By hand', prompt: 'go' });
    await d.service.saveManual(id, { launchKey, launchedSessionId: session.id, expectSession: null, launchAttempt: 'try-Screen' });
    await settle(d);
    expect(await started(d)).toEqual(['Schema']);
    expect((await rowOf(d, id)).items[1]!.launchedSessionId).toBe(session.id);
    expect((await box(d, id, 'Screen')).items[0]!.own).toMatchObject({ session: session.id });
    // Put away with its item open, it holds nothing any more.
    await d.workspace.setArchived('session', session.id, true);
    await settle(d);
    expect(await started(d)).toEqual(['Schema', 'Screen']);
    return;
  }
  if (end === 'released') await ask(d, id, { do: 'release', item: keyOf(await rowOf(d, id), 'Screen'), attempt: 'try-Screen' });
  else {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + BY_HAND_MS + 1);
    await d.runs.engine.run();
    vi.restoreAllMocks();
  }
  await settle(d);
  expect(await started(d)).toEqual(['Schema', 'Screen']);
});

it('lets one attempt at an item go on at a time, and only that one lets go of it', async () => {
  const d = desk();
  const id = await saved(d, ['Schema']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema')] }] });
  const item = keyOf(await rowOf(d, id), 'Schema');
  await holdByHand(d, id, 'Schema', 'first');
  await expect(holdByHand(d, id, 'Schema', 'second')).rejects.toThrow(HELD_BY_HAND);
  await ask(d, id, { do: 'release', item, attempt: 'second' });
  expect((await rowOf(d, id)).plan!.byHand).toMatchObject({ [item]: [{ id: 'first' }] });
  // Tried again after it failed: the first attempt's release, late, changes nothing.
  await ask(d, id, { do: 'release', item, attempt: 'first' });
  const launchKey = await holdByHand(d, id, 'Schema', 'third');
  await ask(d, id, { do: 'release', item, attempt: 'first' });
  await expect(d.service.saveManual(id, { launchKey, launchedSessionId: 'late', expectSession: null, launchAttempt: 'first' })).rejects.toThrow('another session');
  expect((await rowOf(d, id)).plan!.byHand).toMatchObject({ [item]: [{ id: 'third' }] });
});

it('holds no item that has a session, the plan’s or the user’s, until that session is archived', async () => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Notes']);
  await reviewed(d, id, { tracks: [{ steps: [step('Schema'), step('Notes')] }] });
  await confirm(d, id);
  expect(await started(d)).toEqual(['Schema']);
  const hold = async (text: string, attempt: string) => ask(d, id, { do: 'hold', item: keyOf(await rowOf(d, id), text), attempt });
  await expect(hold('Schema', 'one')).rejects.toThrow(PLAN_HAS_ITEM);
  await startByHand(d, id, 'Notes');
  await expect(hold('Notes', 'try-Notes')).rejects.toThrow(HAS_SESSION);
  await expect(hold('Notes', 'two')).rejects.toThrow(HAS_SESSION);
  for (const [i, text] of ['Schema', 'Notes'].entries()) {
    await d.workspace.setArchived('session', (await rowOf(d, id)).items[i]!.launchedSessionId!, true);
    await hold(text, 'three');
    expect((await rowOf(d, id)).plan!.byHand).toMatchObject({ [keyOf(await rowOf(d, id), text)]: [{ id: 'three' }] });
  }
});

it.each(['before the list was run', 'before another review'])('keeps an item held %s from the plan that comes of it', async (when) => {
  const d = desk();
  const id = await saved(d, ['Schema', 'Notes']);
  const plan = { tracks: [{ steps: [step('Schema')] }, { steps: [step('Notes')] }] };
  if (when === 'before the list was run') {
    await holdByHand(d, id, 'Schema');
    await reviewed(d, id, plan);
  } else {
    await reviewed(d, id, plan);
    await holdByHand(d, id, 'Schema');
    const list = await rowOf(d, id);
    const before = d.fake.script;
    d.fake.script = async (turn) => { await turn.options.tools.followupPlan({ tracks: ['Schema', 'Notes'].map((text) => ({ steps: [step(text, [keyOf(list, text)])] })) }); };
    await ask(d, id, { do: 'review' });
    await settle(d);
    d.fake.script = before;
    expect((await rowOf(d, id)).plan!.state).toBe('ready');
  }
  await ask(d, id, { do: 'start', items: [keyOf(await rowOf(d, id), 'Notes')] });
  await settle(d);
  expect(await started(d)).toEqual(['Notes']);
  expect((await box(d, id, 'Schema')).items[0]).toMatchObject({ locked: true, own: { session: null } });
});
