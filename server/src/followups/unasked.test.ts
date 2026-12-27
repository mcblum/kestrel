// Finished work is brought together also when the agent that orchestrates the run does not think of it: once, by the
// same rules as when it asks, and never while it waits for the user.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Refused } from '@kestrel/agent-contract/core';
import { needsOf } from '@kestrel/factories';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { addFolder, setDefaultFolder } from '../project-store.ts';
import { until } from '../test-agent.ts';
import { call, closeAll, combines, commit, flowOf, shop, start, step, wired, type Shop } from './combine-test-support.ts';
import { ask, confirm, planDesk, repo, reviewed, rowOf, saved, settle } from './plan-test-support.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
afterEach(() => {
  vi.restoreAllMocks();
  closeAll();
});

const forgetful = (): Shop => wired(planDesk(), { forgets: true });
const combining = async (s: Shop) => (await s.workspace.state()).sessions.filter((x) => x.title.startsWith('Combine the work'));
const needs = async (s: Shop, id: string) => {
  const row = await rowOf(s, id);
  return needsOf(row.plan!, row, await s.runs.plans.facts(row)).needs;
};
/** The same computer after Kestrel was stopped and opened again. */
const reopened = async (s: Shop): Promise<Shop> => {
  s.service.close();
  const again = wired((s as unknown as ReturnType<typeof planDesk>).restarted(), { forgets: true });
  await settle(again);
  return again;
};

it('combines the work an orchestrator said nothing of, once, only offers it, and tells the orchestrator', async () => {
  const { s, id, lead } = await shop(['Schema', 'Notes'], {}, forgetful());
  await start(s, id);
  const [made, ...more] = await combines(s, id);
  expect(made).toMatchObject({ by: 'kestrel', state: 'offered', track: null, parts: [{ did: ['feat: Schema'] }, { did: ['feat: Notes'] }] });
  expect(more).toEqual([]);
  expect(made).not.toHaveProperty('opened');
  expect(await flowOf(s, made!.id)).toMatchObject({ awaitingStart: true });
  // It had its chance first, and hears what came of it.
  const told = s.fake.turns.filter((t) => t.text.includes('You orchestrate')).map((t) => t.text);
  const chance = told.findIndex((t) => t.includes('"what":"work-complete"'));
  expect(chance).toBeGreaterThanOrEqual(0);
  expect(chance).toBeLessThan(told.findIndex((t) => t.includes('"what":"combine-started"')));
  expect(told.filter((t) => t.includes('"what":"combine-started"'))).toHaveLength(1);
  expect(await call(s, lead)).toMatchObject({ isError: true });
  const again = await reopened(s);
  expect(await combines(again, id)).toHaveLength(1);
  expect(await combining(again)).toHaveLength(1);
});

it('goes by what was granted: it opens the pull request only then', async () => {
  const { s, id } = await shop(['Schema'], { open: true }, forgetful());
  await start(s, id);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', opened: true }]);
});

it('combines it when the orchestrator’s turn fails', async () => {
  const { s, id } = await shop(['Schema'], {}, forgetful());
  s.lead = () => { throw new Error('limit reached'); };
  await start(s, id);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', state: 'offered' }]);
});

it.each(['archived', 'deleted'])('combines it when the orchestrator was %s', async (how) => {
  const { s, id, lead } = await shop(['Schema']);
  await start(s, id);
  expect(await combines(s, id)).toEqual([]);
  if (how === 'archived') await s.workspace.setArchived('session', lead, true);
  else await s.workspace.deleteSession(lead);
  const again = await reopened(s);
  expect(await combines(again, id)).toMatchObject([{ by: 'kestrel', state: 'offered' }]);
  expect((await again.workspace.state()).links).toContainEqual(expect.objectContaining({ parentId: lead, childId: (await combines(again, id))[0]!.id }));
});

it.each(['archived', 'deleted'])('does not bring back a run whose session was %s while that would start more of it, and says that it stands still', async (how) => {
  const s = wired(planDesk());
  const [one, two] = [await repo(s, 'Shop'), await repo(s, 'Mailer')];
  const id = await saved(s, ['Schema', 'Approve', 'Mail'], one.id);
  const lead = await reviewed(s, id, { tracks: [step('Schema'), { steps: [{ name: 'Approve', by: 'you', items: ['Approve'] }, { name: 'Mail', by: 'session', items: ['Mail'], project: two.name }] }] });
  await confirm(s, id);
  if (how === 'archived') await s.workspace.setArchived('session', lead, true);
  else await s.workspace.deleteSession(lead);
  const again = await reopened(s);
  // Nothing is before the step in the other project any more.
  await again.service.saveManual(id, { item: 1, checked: true });
  await settle(again);
  const mail = async () => (await again.workspace.state()).sessions.filter((x) => x.title === 'Mail');
  expect(await combines(again, id)).toEqual([]);
  expect(await mail()).toEqual([]);
  expect((await again.workspace.state()).sessions.some((x) => x.id === lead)).toBe(false);
  // A session may be on its way here for a while: one that is gone is said to be after that.
  const row = await rowOf(again, id);
  const found = needsOf(row.plan!, row, { ...(await again.runs.plans.facts(row)), now: Date.now() + 180_000 }).needs;
  expect(found).toContainEqual(expect.objectContaining({ kind: 'stopped', session: how === 'archived' ? lead : null, why: expect.stringContaining(`was ${how}`) }));
  // The user takes it up again: both go on.
  await ask(again, id, { do: 'resume' });
  await settle(again);
  expect(await mail()).toHaveLength(1);
  expect((await combines(again, id)).map((c) => c.state)).toContain('offered');
});

it('waits while the orchestrator has a question open, and goes on after the answer', async () => {
  const { s, id, lead } = await shop(['Schema'], {}, forgetful());
  s.lead = async (turn) => { if (turn.text.includes('work-complete')) await turn.options.tools.nextStep({ recap: 'The schema is done.', ask: 'Leave the old table in?', replies: ['Leave it', 'Drop it'] }); };
  await start(s, id);
  await settle(s);
  expect(await combines(s, id)).toEqual([]);
  expect(await needs(s, id)).toContainEqual(expect.objectContaining({ kind: 'asks', session: lead }));
  await s.runtime.reply(lead, 'Leave it');
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', state: 'offered' }]);
});

it('adds nothing to what the orchestrator brings together itself', async () => {
  const { s, id } = await shop(['Schema'], {}, forgetful());
  s.lead = async (turn) => { if (turn.text.includes('work-complete')) await turn.options.tools.followupCombine({}); };
  await start(s, id);
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ by: 'orchestrator', state: 'offered' }]);
  expect(await combining(s)).toHaveLength(1);
  expect(s.fake.turns.some((t) => t.text.includes('"what":"combine-started"'))).toBe(false);
});

it('starts one session when Kestrel stops between deciding and starting it', async () => {
  const { s, id } = await shop(['Schema'], {}, forgetful());
  vi.spyOn(s.runs.combiner as never, 'begin').mockResolvedValue(undefined as never);
  await start(s, id);
  const [decided] = await combines(s, id);
  expect(decided).toMatchObject({ by: 'kestrel', state: 'starting' });
  const again = await reopened(s);
  expect(await combines(again, id)).toMatchObject([{ id: decided!.id, state: 'offered' }]);
  expect((await combining(again)).map((x) => x.id)).toEqual([decided!.id]);
});

it('combines each track when its own orchestrator does not', async () => {
  const { s, id } = await shop(['Schema', 'Notes'], { orchestrators: 'track', combine: 'track' }, forgetful());
  await start(s, id);
  await settle(s);
  const { plan } = await rowOf(s, id);
  const made = await combines(s, id);
  expect(made.map((c) => [c.track, c.by, c.state]).sort()).toEqual(Object.keys(plan!.orchestrators!).map((t) => [t, 'kestrel', 'offered']).sort());
  expect(made).toHaveLength(2);
});

it('says that the run needs the user when it cannot start, and does not try again', async () => {
  const { s, id } = await shop(['Schema'], {}, forgetful());
  const combine = vi.spyOn(s.runs.combiner, 'combineUnasked').mockRejectedValue(new Refused('Its project is no longer available.'));
  await start(s, id);
  await s.service.plan(id, (plan) => ({ ...plan!, names: { [Object.keys(plan!.tracks)[0]!]: 'Tables' } }));
  await settle(s);
  expect(await needs(s, id)).toMatchObject([{ kind: 'combine', stand: 'blocked', session: null, why: 'Its project is no longer available.', items: [expect.any(String)] }]);
  expect(combine).toHaveBeenCalledTimes(1);
});

it('leaves work that is in the way as it is, for the user', async () => {
  const { s, id } = await shop(['Schema', 'Notes'], {}, forgetful());
  s.work.Notes = (cwd) => { commit(cwd, 'Notes.txt', 'n\n', 'feat: Notes'); writeFileSync(join(cwd, 'forgotten.txt'), 'x\n'); };
  const combine = vi.spyOn(s.runs.combiner, 'combineUnasked');
  await start(s, id);
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', state: 'blocked', blocked: [{ why: expect.stringContaining('forgotten.txt') }] }]);
  expect((await needs(s, id)).map((n) => n.kind)).toEqual(['combine']);
  expect(combine).toHaveBeenCalledTimes(1);
});

it('leaves a run alone that nobody granted a policy', async () => {
  const { s, id } = await shop(['Schema'], {}, forgetful());
  await s.service.plan(id, (plan) => { const { policy: _policy, ...older } = plan!; return older; });
  await confirm(s, id);
  await settle(s);
  expect((await rowOf(s, id)).items[0]!.checked).toBe(true);
  expect(await combines(s, id)).toEqual([]);
});

it('settles work in a folder without git, which has nothing to bring together', async () => {
  const s = forgetful();
  const folder = await s.runtime.registerProject(mkdtempSync(join(tmpdir(), 'kestrel-plain-')), 'Papers');
  s.work.Letter = () => undefined;
  const id = await saved(s, ['Letter'], folder.id);
  await reviewed(s, id, { tracks: [step('Letter')] });
  await start(s, id);
  expect(await combines(s, id)).toMatchObject([{ state: 'nothing', left: [{ settled: true, why: expect.stringMatching(/no git/) }] }]);
  expect(await needs(s, id)).toEqual([]);
});

it('leaves a run archived while its combination waits for room, and goes on once it is restored', async () => {
  const s = forgetful();
  const [one, two] = [await repo(s, 'Shop'), await repo(s, 'Mailer')];
  const id = await saved(s, ['Schema', 'Approve', 'Mail'], one.id);
  const lead = await reviewed(s, id, { tracks: [step('Schema'), { steps: [{ name: 'Approve', by: 'you', items: ['Approve'] }, { name: 'Mail', by: 'session', items: ['Mail'], project: two.name }] }] });
  const room = s.runtime.delegation.planRoom.bind(s.runtime.delegation);
  let isFull = false;
  vi.spyOn(s.runtime.delegation, 'planRoom').mockImplementation(async (parent, project, folder) => (isFull && project ? 'Full.' : room(parent, project, folder)));
  s.work.Schema = (cwd) => { commit(cwd, 'Schema.txt', 's\n', 'feat: Schema'); isFull = true; };
  await confirm(s, id);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', state: 'starting' }]);
  await s.workspace.setArchived('session', lead, true);
  isFull = false;
  await s.service.plan(id, (plan) => ({ ...plan!, names: { [Object.keys(plan!.tracks)[0]!]: 'Tables' } }));
  await settle(s);
  const isThere = async () => (await s.workspace.state()).sessions.some((x) => x.id === lead);
  expect(await isThere()).toBe(false);
  expect(await combines(s, id)).toMatchObject([{ state: 'starting' }]);
  expect(await needs(s, id)).toContainEqual(expect.objectContaining({ kind: 'stopped', session: lead }));
  await s.workspace.setArchived('session', lead, false);
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ state: 'offered' }]);
});

it('combines a track whose orchestrator never began when the run’s session was deleted', async () => {
  const { s, id, lead } = await shop(['Schema'], { orchestrators: 'track', combine: 'track' }, forgetful());
  let finish = () => undefined as void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const script = s.fake.script;
  s.fake.script = async (turn) => { if (turn.text.includes('Item key')) await gate; return script(turn); };
  const going = start(s, id);
  await until(() => s.fake.turns.some((t) => t.text.includes('Item key')), 'the worker is at work');
  await s.workspace.deleteSession(lead);
  finish();
  await going;
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', state: 'offered', parts: [{}] }]);
});

it.each(['is read', 'cannot be read'])('looks afresh when a worker gets a pull request of its own while the other’s branch %s', async (how) => {
  const { s, id } = await shop(['Schema', 'Notes'], {}, forgetful());
  const worker = async (text: string) => (await rowOf(s, id)).items.find((i) => i.text === text)!.launchedSessionId!;
  const [attempt, facts] = [s.runtime.held.attempt.bind(s.runtime.held), s.runs.plans.facts.bind(s.runs.plans)];
  let own: string | null = null;
  vi.spyOn(s.runs.plans, 'facts').mockImplementation(async (row) => {
    const now = await facts(row);
    const request = { stage: 'open' as const, workflow: null, number: 7, title: null, url: null, line: null };
    return { ...now, sessionOf: (x) => { const known = now.sessionOf(x); return known?.has && x === own ? { ...known, has: { ...known.has, requests: [request] } } : known; } };
  });
  vi.spyOn(s.runtime.held, 'attempt').mockImplementation((async (op: 'session.branch', args: { sessionId: string }, opts?: object) => {
    if (op === 'session.branch' && own === null) {
      own = await worker('Schema');
      if (how === 'cannot be read') throw new Error('stopped');
    }
    return attempt(op, args, opts as never);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await start(s, id);
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ state: 'offered', parts: [{ session: await worker('Notes') }], left: [{ session: own, why: expect.stringMatching(/#7/) }] }]);
});

it('settles a worker in a folder without git and combines the others', async () => {
  const { s, id } = await shop(['Schema', 'Notes'], {}, forgetful());
  const attempt = s.runtime.held.attempt.bind(s.runtime.held);
  const notes = async () => (await rowOf(s, id)).items.find((i) => i.text === 'Notes')!.launchedSessionId!;
  vi.spyOn(s.runtime.held, 'attempt').mockImplementation((async (op: 'session.branch', args: { sessionId: string }, opts?: object) =>
    (op === 'session.branch' && args.sessionId === (await notes()) ? { ok: true, result: { plain: true } } : attempt(op, args, opts as never))) as never);
  await start(s, id);
  expect(await combines(s, id)).toMatchObject([{ state: 'offered', parts: [{ did: ['feat: Schema'] }], left: [{ session: await notes(), settled: true }] }]);
});

it.each(['is read', 'cannot be read'])('waits for the user when the orchestrator asks something while a branch %s', async (how) => {
  const { s, id, lead } = await shop(['Schema'], { open: true }, forgetful());
  const attempt = s.runtime.held.attempt.bind(s.runtime.held);
  let isAsked = false;
  vi.spyOn(s.runtime.held, 'attempt').mockImplementation((async (op: 'session.branch', args: { sessionId: string }, opts?: object) => {
    if (op === 'session.branch' && !isAsked) {
      isAsked = true;
      s.lead = async (turn) => void (await turn.options.tools.nextStep({ recap: 'One thing is open.', ask: 'Leave the old table in?', replies: ['Leave it'] }));
      // What the user types is no news of the run.
      const script = s.fake.script;
      s.fake.script = (turn) => (turn.text.includes('Wait a moment') ? s.lead(turn, '') : script(turn));
      await s.runtime.reply(lead, 'Wait a moment');
      await until(async () => (await needs(s, id)).some((n) => n.kind === 'asks'), 'the question is open');
      s.lead = () => undefined;
      if (how === 'cannot be read') throw new Error('stopped');
    }
    return attempt(op, args, opts as never);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await start(s, id);
  expect(isAsked).toBe(true);
  expect(await combines(s, id)).toEqual([]);
  await s.runtime.reply(lead, 'Leave it');
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ by: 'kestrel', state: 'offered' }]);
});

it('brings work together where its git folder is, though the project’s default is a folder without git', async () => {
  const { s, id, project } = await shop(['Schema', 'Letter']);
  s.work.Letter = () => undefined;
  await start(s, id);
  const { folders } = await addFolder(s.workspace, project.id, mkdtempSync(join(tmpdir(), 'kestrel-plain-')));
  const plain = folders.find((f) => !f.isGit)!;
  await setDefaultFolder(s.workspace, project.id, plain.id);
  const again = await reopened(s);
  const [made] = await combines(again, id);
  expect(made).toMatchObject({ by: 'kestrel', state: 'offered', parts: [{ did: ['feat: Schema'] }] });
  const session = (await again.workspace.state()).sessions.find((x) => x.id === made!.id)!;
  expect(session.folderId).toBe(project.folders[0]!.id);
  expect(existsSync(join(session.worktreePath!, 'Schema.txt'))).toBe(true);
});
