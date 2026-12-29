// What is looked at before a run's combined work is offered, and that a pull request opens or merges by itself only where
// the user granted that, whatever their saved choices are.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanWhoDoesWhat } from '@kestrel/agent-contract';
import * as mergeApi from '../pull-requests/merge-api.ts';
import { OPENING_TAKEN_BACK } from '../pull-requests/run-grant.ts';
import { FakeAgents, until } from '../test-agent.ts';
import { testTempDir } from '../test-temp.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { branchOf, call, closeAll, combines, commit, flowOf, git, handIn, merge, shop, start, wired } from './combine-test-support.ts';
import { baseNotPushed, baseNotTaken } from './combiner.ts';
import { ask, planDesk, rowOf, settle } from './plan-test-support.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

afterEach(() => {
  vi.restoreAllMocks();
  closeAll();
});

it.each([
  ['nothing granted: the card waits, though the saved choices would start it', {}, { order: 'skip' as const }, { awaitingStart: true }],
  ['opening granted: it starts with exactly the grant, though the saved choices ask', { open: true }, { order: null }, { awaitingStart: false, choices: { order: 'skip', ci: false, merge: false, unattended: true, complete: false, pipeline: false } }],
  ['Autopilot and merge granted', { open: true, autopilot: true, merge: true }, { order: null }, { awaitingStart: false, choices: { ci: true, merge: true } }],
  ['a review granted that nobody can do: the card waits', { open: true, review: true }, { order: 'skip' as const }, { awaitingStart: true }],
])('%s', async (_name, policy, prWorkflowSaved, wanted) => {
  const { s, id, lead } = await shop(['Schema'], policy);
  await s.runtime.completionPrefs.change({ prWorkflowSaved: { ...prWorkflowSaved, ...(prWorkflowSaved.order ? { askBeforeFixing: false, after: { ci: true, merge: true, pipeline: false, complete: false } } : {}) } });
  // What it does once it runs is the workflow's own; here it only counts whether it was started, and with what.
  const seen: object[] = [];
  const set = s.workspace.setPRWorkflow.bind(s.workspace);
  vi.spyOn(s.workspace, 'setPRWorkflow').mockImplementation(async (session, record, expected) => { if (record && expected === null) seen.push(record); return set(session, record, expected); });
  await start(s, id);
  await call(s, lead);
  expect(seen).toMatchObject([wanted]);
  expect((await combines(s, id))[0]!.opened).toBe(wanted.awaitingStart ? undefined : true);
});

it('opens nothing of a worker by saved choices, and lets the combining session offer nothing itself', async () => {
  const { s, id, lead } = await shop(['Schema']);
  await s.runtime.completionPrefs.change({ prWorkflowSaved: { order: 'skip', askBeforeFixing: false, after: { ci: true, merge: true, pipeline: false, complete: false } } });
  await start(s, id);
  const worker = (await rowOf(s, id)).items[0]!.launchedSessionId!;
  s.combine = async (turn) => { s.answers.push(await turn.options.tools.offerPRWorkflow({ title: 'Mine', body: '', base: 'main' }).then((r) => r.text, (e: Error) => e.message)); };
  await call(s, lead);
  expect(s.answers).toEqual([expect.stringMatching(/followup_combine/)]);
  await s.runtime['toolHost'](worker).offerPRWorkflow({ title: 'Schema', body: '', base: 'main' });
  expect(await flowOf(s, worker)).toMatchObject({ awaitingStart: true });
});

it('lets nothing be offered that misses a commit, is not committed, holds other work or an old base', async () => {
  const { s, id, lead, project } = await shop(['Schema', 'Notes']);
  // Both change the same line: a conflict the session settles.
  s.work.Schema = (cwd) => commit(cwd, 'a.txt', 'schema\n', 'feat: Schema');
  s.work.Notes = (cwd) => commit(cwd, 'a.txt', 'notes\n', 'feat: Notes');
  await start(s, id);
  s.combine = async (turn, cwd) => {
    await handIn(s, turn);
    merge(turn, cwd);
    writeFileSync(join(cwd, 'left.txt'), 'x');
    await handIn(s, turn);
    git(cwd, 'clean', '-fdq');
    commit(project.folders[0]!.path, 'base.txt', 'b\n', 'chore: the base moved');
    await handIn(s, turn);
    git(cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'merge', '-q', '--no-edit', 'main');
    await handIn(s, turn);
  };
  await call(s, lead);
  expect(s.answers).toEqual([expect.stringMatching(/not in the branch/), expect.stringMatching(/not committed: left\.txt/), expect.stringMatching(/main moved on/), expect.stringMatching(/card shown/i)]);
  expect(await combines(s, id)).toMatchObject([{ state: 'offered' }]);
});

it.each([
  ['merged in', ['merge', '-q', '--no-edit', 'coworker']],
  ['taken as it is, before the rest', ['merge', '-q', '--ff-only', 'coworker']],
])('refuses other work %s, however new it is', async (_how, args) => {
  const { s, id, lead } = await shop(['Schema']);
  await start(s, id);
  const as = ['-c', 'user.email=t@example.com', '-c', 'user.name=T'];
  s.combine = async (turn, cwd) => {
    const other = join(cwd, '..', 'coworker');
    git(cwd, 'worktree', 'add', '-q', '-b', 'coworker', other, 'main');
    commit(other, 'other.txt', 'x', 'wip: other work');
    git(cwd, ...as, ...args);
    merge(turn, cwd);
    // What the session itself mends is its own.
    commit(cwd, 'mended.txt', 'x', 'fix: what the merge broke');
    await handIn(s, turn);
  };
  await call(s, lead);
  expect(s.answers).toEqual([expect.stringMatching(/nor of this work[^]*wip: other work/)]);
  expect(s.answers[0]).not.toMatch(/what the merge broke|Merge/);
  expect(await combines(s, id)).toMatchObject([{ state: 'combining' }]);
});

it('holds a merge back, and turns Autopilot off, once the user takes the grant back', async () => {
  const { s, id, lead } = await shop(['Schema'], { open: true, autopilot: true, merge: true });
  await start(s, id);
  await call(s, lead);
  const [made] = await combines(s, id);
  const flow = (await flowOf(s, made!.id))!;
  expect(flow.grant).toEqual({ followup: id, combine: made!.id });
  vi.spyOn(s.workspace, 'autopilot').mockResolvedValue({ on: true, merge: true, workflowId: flow.id, runId: 'r1', number: 7 } as never);
  const head = git((await branchOf(s, made!.id)).worktreePath!, 'rev-parse', 'HEAD');
  expect(await s.runtime.grantLetsMerge(made!.id, head)).toBe(true);
  await s.service.plan(id, (plan) => ({ ...plan!, policy: { ...plan!.policy!, merge: false } }));
  expect(await s.runtime.grantLetsMerge(made!.id, head)).toBe(false);
});

it('has a later pull request take the base in again once an earlier one of the run is merged', async () => {
  const { s, id, lead, project } = await shop(['Schema', 'Notes'], { combine: 'track', open: true, autopilot: true, merge: true });
  await start(s, id);
  const tracks = Object.keys((await rowOf(s, id)).plan!.tracks);
  for (const track of tracks) await call(s, lead, { track });
  const [first, second] = await combines(s, id);
  const flow = (await flowOf(s, second!.id))!;
  vi.spyOn(s.workspace, 'autopilot').mockResolvedValue({ on: true, merge: true, workflowId: flow.id, runId: 'r1', number: 8 } as never);
  const at = (await branchOf(s, second!.id)).worktreePath!;
  const head = () => git(at, 'rev-parse', 'HEAD');
  expect(await s.runtime.grantLetsMerge(second!.id, head())).toBe(true);
  const main = project.folders[0]!.path;
  git(main, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'merge', '-q', '--no-ff', '--no-edit', (await branchOf(s, first!.id)).branch!);
  const done = (await flowOf(s, first!.id))!;
  await s.workspace.setPRWorkflow(first!.id, { ...done, number: 7, mergedAt: 1 });
  const reply = vi.spyOn(s.runtime, 'reply').mockResolvedValue(undefined as never);
  expect(await s.runtime.grantLetsMerge(second!.id, head())).toBe(false);
  expect(await s.runtime.grantLetsMerge(second!.id, head())).toBe(false);
  expect(reply.mock.calls.map((c) => c[1])).toEqual([expect.stringMatching(/merged into main[^]*merge it into this branch/)]);
  // Its turn ended without it: the user is told, rather than nobody.
  const turnOff = vi.fn();
  s.runtime.autopilot = { turnOff } as never;
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  expect(await s.runtime.grantLetsMerge(second!.id, head())).toBe(false);
  expect(turnOff.mock.calls).toEqual([[second!.id, baseNotTaken('main'), 'r1']]);
  expect(reply).toHaveBeenCalledTimes(1);
  later.mockRestore();
  git(at, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'merge', '-q', '--no-edit', 'main');
  expect(await s.runtime.grantLetsMerge(second!.id, head())).toBe(true);
});

it('says that the push is missing when the base was taken in on this computer only, and waits for one the host has', async () => {
  const { s, id, lead, project } = await shop(['Schema', 'Notes'], { combine: 'track', open: true, autopilot: true, merge: true });
  const main = project.folders[0]!.path;
  const origin = join(testTempDir('kestrel-origin-'), 'origin.git');
  git(main, 'clone', '-q', '--bare', main, origin);
  git(main, 'remote', 'add', 'origin', origin);
  git(main, 'fetch', '-q', 'origin');
  await start(s, id);
  for (const track of Object.keys((await rowOf(s, id)).plan!.tracks)) await call(s, lead, { track });
  const [first, second] = await combines(s, id);
  const flow = (await flowOf(s, second!.id))!;
  vi.spyOn(s.workspace, 'autopilot').mockResolvedValue({ on: true, merge: true, workflowId: flow.id, runId: 'r1', number: 8 } as never);
  const { worktreePath: at, branch } = await branchOf(s, second!.id);
  const push = () => git(at!, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  push();
  const pushed = git(at!, 'rev-parse', 'HEAD');
  git((await branchOf(s, first!.id)).worktreePath!, 'push', '-q', 'origin', 'HEAD:main');
  await s.workspace.setPRWorkflow(first!.id, { ...(await flowOf(s, first!.id))!, number: 7, mergedAt: 1 });
  vi.spyOn(s.runtime, 'reply').mockResolvedValue(undefined as never);
  const turnOff = vi.fn();
  s.runtime.autopilot = { turnOff } as never;
  expect(await s.runtime.grantLetsMerge(second!.id, pushed)).toBe(false);
  git(at!, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'merge', '-q', '--no-edit', 'origin/main');
  // Within the time its turn may take to begin, nothing is said.
  expect(await s.runtime.grantLetsMerge(second!.id, pushed)).toBe(false);
  expect(turnOff).not.toHaveBeenCalled();
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  expect(await s.runtime.grantLetsMerge(second!.id, pushed)).toBe(false);
  expect(turnOff.mock.calls).toEqual([[second!.id, baseNotPushed('main'), 'r1']]);
  // Asked again, and pushed this time: what was read of the host before that is not held against it.
  await s.runtime.grantLetsMerge(second!.id, pushed);
  push();
  later.mockReturnValue(Date.now() + 61_000);
  expect(await s.runtime.grantLetsMerge(second!.id, pushed)).toBe(false);
  expect(turnOff).toHaveBeenCalledTimes(1);
  expect(await s.runtime.grantLetsMerge(second!.id, git(at!, 'rev-parse', 'HEAD'))).toBe(true);
});

it('sends no merge once the grant is taken back while the host is read, with Autopilot still on', async () => {
  const { s, id, lead } = await shop(['Schema'], { open: true, autopilot: true, merge: true });
  await start(s, id);
  await call(s, lead);
  const [made] = await combines(s, id);
  const flow = (await flowOf(s, made!.id))!;
  vi.spyOn(s.workspace, 'autopilot').mockResolvedValue({ on: true, merge: true, workflowId: flow.id, runId: 'r1', number: 7 } as never);
  // What the runtime hands the merge as its last look (merge-api.ts `mergeWhenGreen`).
  const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
  await s.runtime.autopilot!['deps'].merge(made!.id, { number: 7, headSha: 'a' } as never, 'r1');
  const last = merge.mock.calls[0]![7]!;
  expect(await last()).toBe(true);
  await s.service.plan(id, (plan) => ({ ...plan!, policy: { ...plan!.policy!, merge: false } }));
  expect(await last()).toBe(false);
});

it('lets a review under way end once opening is taken back, opens nothing after it, and goes on once it is allowed again', async () => {
  const codex = new FakeAgents();
  codex.hold = true;
  const s = wired(planDesk(undefined, undefined, undefined, codex));
  const preset = { id: 'rev', name: 'Reviewer', agent: 'codex' as const, model: 'x', effort: '', fast: false };
  await s.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [preset], roles: { review: 'rev' }, reviewers: ['rev'], instruction: '' }, () => 'x'));
  const { id, lead } = await shop(['Schema'], { open: true, review: true, autopilot: true }, s);
  await start(s, id);
  await call(s, lead);
  const [made] = await combines(s, id);
  await until(() => codex.turns.length === 1, 'the review runs');
  const review = () => s.runtime.delegation.reviewOf(made!.id);
  expect(review()?.status).toBe('reviewing');
  await ask(s, id, { do: 'policy', set: { open: false } });
  await settle(s);
  expect(review()?.status).toBe('reviewing');
  expect((await flowOf(s, made!.id))!).toMatchObject({ status: 'working', index: 0 });
  codex.turns[0]!.emit({ type: 'message', id: 'v', text: 'Nothing to fix.\n\nVERDICT: NOTHING TO FIX', delta: '', done: true });
  codex.turns[0]!.done();
  await until(async () => (await flowOf(s, made!.id))!.index === 1, 'the review ends');
  await settle(s);
  expect((await flowOf(s, made!.id))!).toMatchObject({ status: 'needs your input', line: OPENING_TAKEN_BACK });
  expect((await flowOf(s, made!.id))!.cancelled).toBeUndefined();
  // Given again, it goes on by itself: here as far as a host that is not there.
  await ask(s, id, { do: 'policy', set: { open: true } });
  await settle(s);
  expect((await flowOf(s, made!.id))!.line).not.toBe(OPENING_TAKEN_BACK);
});

it('brings together a run from before policies when the user asks, and only offers it', async () => {
  const { s, id, lead, project } = await shop(['Schema'], { open: true });
  await start(s, id);
  await s.service.plan(id, (plan) => { const { policy: _policy, ...older } = plan!; return older; });
  await settle(s);
  const told = (await s.workspace.state()).sessions.find((x) => x.id === lead)!.updatedAt;
  await settle(s);
  expect((await s.workspace.state()).sessions.find((x) => x.id === lead)!.updatedAt).toBe(told);
  expect(await combines(s, id)).toEqual([]);
  await ask(s, id, { do: 'combine', project: project.id });
  await settle(s);
  const [made] = await combines(s, id);
  expect(made).toMatchObject({ state: 'offered', by: 'user' });
  expect(made).not.toHaveProperty('opened');
  expect(await flowOf(s, made!.id)).toMatchObject({ awaitingStart: true });
});
