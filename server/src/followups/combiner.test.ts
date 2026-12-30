// A run's finished work brought together: what goes in, what blocks it, and which session does it.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { combineStand } from '@kestrel/factories';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { branchOf, call, closeAll, combines, commit, flowOf, git, handIn, merge, shop, start, step, wired } from './combine-test-support.ts';
import { ask, confirm, keyOf, planDesk, repo, reviewed, rowOf, saved, settle } from './plan-test-support.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

afterEach(() => {
  vi.restoreAllMocks();
  closeAll();
});

it('brings a repository’s work together in one session, in plan order, and shows one card with every item', async () => {
  const { s, id, lead } = await shop(['Schema', 'Notes']);
  await start(s, id);
  expect((await call(s, lead)).isError).toBeUndefined();
  const [made] = await combines(s, id);
  expect(made).toMatchObject({ state: 'offered', by: 'orchestrator', parts: [{ did: ['feat: Schema'] }, { did: ['feat: Notes'] }], left: [] });
  expect(made).not.toHaveProperty('opened');
  expect((await s.workspace.state()).links).toContainEqual(expect.objectContaining({ parentId: lead, childId: made!.id }));
  const { worktreePath } = await branchOf(s, made!.id);
  expect(git(worktreePath!, 'ls-files').split('\n').sort()).toEqual(['Notes.txt', 'Schema.txt', 'a.txt']);
  const flow = await flowOf(s, made!.id);
  expect(flow).toMatchObject({ awaitingStart: true, form: { title: 'Release', base: 'main' } });
  expect(flow!.form!.body).toMatch(/\*\*Schema\*\*[^]*Did Schema[^]*\*\*Notes\*\*[^]*feat: Notes/);
  expect(flow).not.toHaveProperty('grant');
  // The orchestrator hears of it, and nothing is left to bring together.
  expect(s.fake.turns.some((t) => t.text.includes('"what":"combine-offered"'))).toBe(true);
  expect(await call(s, lead)).toMatchObject({ isError: true, text: expect.stringMatching(/no finished work/) });
});

it('names uncommitted work as what is in the way and starts nothing, then goes on once it is settled', async () => {
  const { s, id, lead } = await shop(['Schema', 'Notes']);
  s.work.Notes = (cwd) => { commit(cwd, 'Notes.txt', 'n\n', 'feat: Notes'); writeFileSync(join(cwd, 'forgotten.txt'), 'x\n'); };
  await start(s, id);
  const said = await call(s, lead);
  expect(said).toMatchObject({ isError: true, text: expect.stringMatching(/“Notes”[^]*1 file not committed \(forgotten\.txt\)/) });
  expect(await combines(s, id)).toMatchObject([{ state: 'blocked', parts: [], blocked: [{ why: expect.stringContaining('forgotten.txt') }] }]);
  expect(s.fake.turns.filter((t) => t.text.startsWith('Bring the'))).toHaveLength(0);
  const notes = (await rowOf(s, id)).items.find((i) => i.text === 'Notes')!.launchedSessionId!;
  // The user is told by its title, and what they can do about it.
  const project = (await rowOf(s, id)).plan!.boxes[Object.keys((await rowOf(s, id)).plan!.boxes)[0]!]!.project!;
  const told = await ask(s, id, { do: 'combine', project }).then(() => '', (e: Error) => e.message);
  expect(told).toMatch(/“Notes”: it has 1 file not committed[^]*combine the rest without it/);
  expect(told).not.toContain(notes);
  commit((await branchOf(s, notes)).worktreePath!, 'forgotten.txt', 'x\n', 'feat: the rest');
  expect((await call(s, lead)).isError).toBeUndefined();
  expect(await combines(s, id)).toMatchObject([{ state: 'offered' }]);
});

it('says once that work changed nothing, starts nothing for it, and carries what a session said into the pull request', async () => {
  const { s, id, lead } = await shop(['Look around', 'Schema']);
  s.work['Look around'] = () => undefined;
  await start(s, id, ['Look around']);
  expect(await call(s, lead)).toMatchObject({ isError: true, text: expect.stringMatching(/changed no files/) });
  expect(await combines(s, id)).toMatchObject([{ state: 'nothing', left: [{ settled: true }] }]);
  await call(s, lead);
  expect(await combines(s, id)).toHaveLength(1);
  await ask(s, id, { do: 'pick', items: [keyOf(await rowOf(s, id), 'Schema')], on: true });
  await start(s, id);
  await call(s, lead);
  const row = await rowOf(s, id);
  expect(row.items[1]!.agentCompletion!.result).toBe('Did Schema.');
  const made = (await combines(s, id)).at(-1)!;
  expect((await flowOf(s, made.id))!.form!.body).toMatch(/\*\*Schema\*\*\s+Did Schema\.[^]*Not in this pull request[^]*changed no files/);
});

it.each([
  ['does not answer', { reached: false, reason: 'no answer' }, /“Notes”[^]*cannot be reached/],
  ['has an older Kestrel', { reached: true, reason: 'A phone cannot ask for "session.branch": it is not something Kestrel Connect does.' }, /“Notes”[^]*older Kestrel[^]*Update Kestrel there/],
])('names a branch whose computer %s', async (_name, answer, said) => {
  const { s, id, lead } = await shop(['Schema', 'Notes']);
  await start(s, id);
  const attempt = s.runtime.held.attempt.bind(s.runtime.held);
  const notes = (await rowOf(s, id)).items.find((i) => i.text === 'Notes')!.launchedSessionId!;
  vi.spyOn(s.runtime.held, 'attempt').mockImplementation(((op: 'session.branch', args: { sessionId: string }, opts?: object) => (op === 'session.branch' && args.sessionId === notes ? Promise.resolve({ ok: false, machine: 'mini', ...answer }) : attempt(op, args, opts))) as never);
  expect((await call(s, lead)).text).toMatch(said);
  expect(await combines(s, id)).toMatchObject([{ state: 'blocked' }]);
});

it('takes the commits a session made to settle and mend the merge', async () => {
  const { s, id, lead } = await shop(['Schema']);
  await start(s, id);
  s.combine = async (turn, cwd) => { merge(turn, cwd); commit(cwd, 'mended.txt', 'x', 'fix: what the merge broke'); await handIn(s, turn); };
  await call(s, lead);
  expect(await combines(s, id)).toMatchObject([{ state: 'offered' }]);
});

it.each(['uncommitted', 'unreachable'])('offers nothing while a session it holds the work of is %s, and goes on once it is not', async (how) => {
  const { s, id, lead } = await shop(['Schema']);
  await start(s, id);
  const worker = (await rowOf(s, id)).items[0]!.launchedSessionId!;
  const at = (await branchOf(s, worker)).worktreePath!;
  const held = s.runtime.held.attempt.bind(s.runtime.held);
  let isAway = false;
  vi.spyOn(s.runtime.held, 'attempt').mockImplementation(((op: 'session.branch', args: { sessionId: string }, opts?: object) =>
    (op === 'session.branch' && isAway ? Promise.resolve({ ok: false, reached: false, reason: 'no answer', machine: 'mini' }) : held(op, args, opts as never))) as never);
  s.combine = async (turn, cwd) => {
    merge(turn, cwd);
    if (how === 'uncommitted') writeFileSync(join(at, 'correction.txt'), 'x\n');
    else isAway = true;
    await handIn(s, turn);
    isAway = false;
    if (how === 'uncommitted') commit(at, 'correction.txt', 'x\n', 'fix: the correction');
    await handIn(s, turn);
  };
  await call(s, lead);
  expect(s.answers[0]).toMatch(how === 'uncommitted' ? /“Schema”[^]*1 file not committed \(correction\.txt\)/ : /“Schema”[^]*cannot be reached/);
  // The correction it made since belongs in it.
  expect(s.answers[1]).toMatch(how === 'uncommitted' ? /not in the branch/ : /card/);
  expect((await combines(s, id))[0]!.state).toBe(how === 'uncommitted' ? 'combining' : 'offered');
});

it('tells of a combination whose session stopped short or gave up', async () => {
  const { s, id, lead } = await shop(['Schema']);
  await start(s, id);
  s.combine = () => undefined;
  await call(s, lead);
  const [made] = await combines(s, id);
  const row = await rowOf(s, id);
  expect(combineStand(made!, await s.runs.plans.facts(row)).stand).toBe('stopped');
  expect(s.fake.turns.some((t) => t.text.includes('"what":"combine-stopped"'))).toBe(true);
  await s.runtime['toolHost'](made!.id).followupCombine({ problem: 'The tests need a database.' });
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ state: 'blocked', why: 'The tests need a database.' }]);
  expect(s.fake.turns.some((t) => t.text.includes('"what":"combine-blocked"') && t.text.includes('a database'))).toBe(true);
});

it('keeps the orchestrator to a finished repository, and lets the user ask for less, then again for the rest', async () => {
  const { s, id, lead } = await shop(['Schema', 'Notes']);
  await start(s, id, ['Schema']);
  const row = await rowOf(s, id);
  // Notes is confirmed too, and held up.
  s.work.Notes = () => { throw new Error('stopped'); };
  await ask(s, id, { do: 'pick', items: [keyOf(row, 'Notes')], on: true });
  await start(s, id);
  expect((await call(s, lead)).text).toMatch(/Not all the confirmed work/);
  expect(await call(s, lead, { items: [keyOf(row, 'Schema')] })).toMatchObject({ isError: true });
  await expect(ask(s, id, { do: 'combine', project: (await rowOf(s, id)).projectId!, items: [keyOf(row, 'Notes')] })).rejects.toThrow(/Notes/);
  await ask(s, id, { do: 'combine', project: (await rowOf(s, id)).projectId! });
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ state: 'offered', by: 'user', parts: [{ items: [keyOf(row, 'Schema')] }], left: [{ why: expect.any(String) }] }]);
  const notes = (await rowOf(s, id)).items.find((i) => i.text === 'Notes')!.launchedSessionId!;
  commit((await branchOf(s, notes)).worktreePath!, 'Notes.txt', 'n\n', 'feat: Notes');
  await s.service.saveManual(id, { item: 1, checked: true });
  await settle(s);
  await ask(s, id, { do: 'combine', project: (await rowOf(s, id)).projectId! });
  await settle(s);
  const both = await combines(s, id);
  expect(both).toHaveLength(2);
  expect(both[1]).toMatchObject({ state: 'offered', parts: [{ session: notes }], left: [{ why: 'in an earlier combination' }] });
});

it('keeps two repositories apart', async () => {
  const s = wired(planDesk());
  const [one, two] = [await repo(s, 'Shop'), await repo(s, 'Mailer')];
  const id = await saved(s, ['Schema', 'Mail'], one.id);
  const lead = await reviewed(s, id, { tracks: [step('Schema'), step('Mail', 'Mailer')] });
  await start(s, id);
  expect((await call(s, lead)).text).toMatch(/Say which project: Shop, Mailer|Say which project: Mailer, Shop/);
  await call(s, lead, { project: 'Shop' });
  await call(s, lead, { project: 'mailer' });
  expect((await combines(s, id)).map((c) => [c.project, c.parts.length, c.state])).toEqual([[one.id, 1, 'offered'], [two.id, 1, 'offered']]);
});

it.each(['before its session is made', 'after its session is made'])('starts one session when Kestrel stops %s', async (when) => {
  const { s, id, lead } = await shop(['Schema']);
  await start(s, id);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  if (when.startsWith('before')) vi.spyOn(s.runs.combiner as never, 'begin').mockResolvedValue(undefined as never);
  else vi.spyOn(s.runs.combiner as never, 'write').mockRejectedValue(new Error('stopped') as never);
  await s.runtime['toolHost'](lead).followupCombine({});
  await settle(s);
  expect(await combines(s, id)).toMatchObject([{ state: 'starting' }]);
  s.service.close();
  const again = wired((s as unknown as ReturnType<typeof planDesk>).restarted());
  await settle(again);
  await settle(again);
  const [made] = await combines(again, id);
  expect(['combining', 'offered']).toContain(made!.state);
  expect((await again.workspace.state()).sessions.filter((x) => x.title.startsWith('Combine the work'))).toHaveLength(1);
});

it('starts a worker from the base, though the project remembers starting from a checkout with other work on it', async () => {
  const { s, id, lead, project } = await shop(['Schema']);
  const main = project.folders[0]!.path;
  git(main, 'checkout', '-q', '-b', 'other');
  commit(main, 'other.txt', 'x', 'wip: something else');
  await s.runtime.startBase.remember(project.id, 'current');
  await start(s, id);
  expect((await call(s, lead)).isError).toBeUndefined();
  const [made] = await combines(s, id);
  expect(made).toMatchObject({ state: 'offered', parts: [{ did: ['feat: Schema'] }] });
  expect(git((await branchOf(s, made!.id)).worktreePath!, 'log', '--format=%s')).not.toContain('something else');
});

it('starts no worker, and says why on the plan, where the base branch cannot be found', async () => {
  const { s, id, project } = await shop(['Schema']);
  commit(project.folders[0]!.path, 'other.txt', 'x', 'wip: something else');
  vi.spyOn(s.runtime.gitDefaults, 'of').mockResolvedValue({ baseBranch: 'gone', remote: 'origin' });
  const before = (await s.workspace.state()).sessions.length;
  await start(s, id);
  expect(JSON.stringify((await rowOf(s, id)).plan!.work)).toContain('gone could not be found');
  expect((await s.workspace.state()).sessions).toHaveLength(before);
});

it('brings nothing together from a worker that holds other work, and says which', async () => {
  const { s, id, lead } = await shop(['Schema']);
  s.work.Schema = (cwd) => {
    commit(cwd, 'other.txt', 'x', 'wip: something else');
    // As an older Kestrel recorded it: in the config alone.
    rmSync(join(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'kestrel'), { recursive: true });
    rmSync(join(git(cwd, 'rev-parse', '--absolute-git-dir'), 'kestrel-base.json'));
    git(cwd, 'config', `branch.${git(cwd, 'branch', '--show-current')}.kestrelbase`, git(cwd, 'rev-parse', 'HEAD'));
    commit(cwd, 'Schema.txt', 'y', 'feat: Schema');
  };
  await start(s, id);
  expect(await call(s, lead)).toMatchObject({ isError: true, text: expect.stringMatching(/not on main: \w+ wip: something else/) });
  expect(await combines(s, id)).toMatchObject([{ state: 'blocked', parts: [] }]);
});

it('is refused to a session that is no part of a run', async () => {
  const { s, id } = await shop(['Schema']);
  await confirm(s, id);
  const worker = (await rowOf(s, id)).items[0]!.launchedSessionId!;
  expect(await call(s, worker)).toMatchObject({ isError: true });
  expect(await call(s, worker, { finished: { checks: 'ok' } })).toMatchObject({ isError: true });
});

it('lets a track’s own orchestrator bring together its track and no other', async () => {
  const { s, id } = await shop(['Schema', 'Notes', 'Later'], { orchestrators: 'track', combine: 'track' });
  await start(s, id, ['Schema', 'Notes']);
  const { plan } = await rowOf(s, id);
  const [one, two] = Object.keys(plan!.orchestrators!);
  const lead = plan!.orchestrators![one!]!;
  expect(await call(s, lead.id, { track: two })).toMatchObject({ isError: true, text: expect.stringMatching(/another track/) });
  // It judges, and starts no item the plan still holds open.
  expect(await s.runtime['toolHost'](lead.id).delegate({ tasks: [{ project: 'Shop', brief: 'Later' }] }).catch((e: Error) => ({ isError: true, text: e.message }))).toMatchObject({ isError: true, text: expect.stringMatching(/Kestrel starts the work/) });
  expect((await call(s, lead.id)).isError).toBeUndefined();
  expect(await combines(s, id)).toMatchObject([{ track: one, state: 'offered', parts: [{}] }]);
});
