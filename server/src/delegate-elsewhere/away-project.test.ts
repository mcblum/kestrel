// A project only another computer of the account holds, named by a session's tools (Matt, 2026-12-20: one account,
// one view). Between two real desks: the laptop has Notes, the Mac mini has Shop. `handoff` starts the task in Shop on
// the Mac mini; `start_review` of a pull request in Shop makes the review there (`reviews.start` through the funnel);
// `move_to_project` cannot move a session's agent to another computer, and says to hand the task over instead.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { account, closeDesks } from '../connect/link/two-desks.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { makeRepo, makeRepoWithOrigin } from '../test-repo.ts';
import { type Quiescent, until, whenQuiet } from '../test-agent.ts';
import type { Session } from '@kestrel/agent-contract/model';
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import { movedOnlyByHandoff } from '@kestrel/agent-contract/shared/delegate-elsewhere';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
afterEach(closeDesks);

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

/** The laptop with Notes and a session in it that has said one thing; the Mac mini with Shop, which the laptop lists as away. */
async function world() {
  const a = await account({}, { projects: true });
  quiets.push(a.laptop.workspace, a.laptop.fake, a.mini.workspace, a.mini.fake);
  const notes = await a.laptop.runtime.registerProject(makeRepo(), 'Notes');
  const shop = await a.mini.runtime.registerProject(makeRepoWithOrigin('shop'), 'Shop');
  await a.mini.desk.projects!.run();
  await a.laptop.desk.projects!.run();
  await quiet(async () => (await a.laptop.workspace.view()).projects.some((p) => p.away && p.name === 'Shop'), 'the laptop lists the Mac mini\'s Shop');
  const caller = await a.laptop.runtime.start({ agent: 'claude', projectId: notes.id, prompt: 'Review https://example.org/team/shop/pull/7', permission: 'auto' });
  await a.laptop.settle();
  return { ...a, notes, shop, caller, tools: a.laptop.runtime.delegation.hostFor(caller.id) };
}

type World = Awaited<ReturnType<typeof world>>;

const card = (w: World, tool: string) => w.laptop.runtime.overlay(w.caller.id)?.messages.find((m) => m.input?.tool === tool && !m.input.resolved)?.input;

it('hands the task over to Shop on the Mac mini, where it starts from the summary', async () => {
  const w = await world();
  const result = await w.tools.handoff({ project: 'Shop', summary: 'Fix the checkout button.' });
  expect(result.isError, result.text).toBeFalsy();
  await quiet(async () => (await w.mini.workspace.state()).sessions.some((s) => s.startedIn === w.shop.id), 'a session in Shop on the Mac mini');
  await until(() => w.mini.fake.turns.some((t) => t.text.includes('Fix the checkout button.')), 'it starts from the summary');
  expect((await w.laptop.workspace.state()).sessions.filter((s) => s.startedIn === w.notes.id)).toHaveLength(1);
});

it('makes a review of a pull request in Shop a review session on the Mac mini, in place of this one', async () => {
  const w = await world();
  const request: ReviewRequest = { host: 'github', hostName: 'example.org', repository: 'team/shop', number: 7, title: 'Checkout', author: 'sam', url: 'https://example.org/team/shop/pull/7', updatedAt: 1, key: 'example.org/team/shop#7', projectId: w.shop.id };
  const asked = vi.spyOn(w.mini.runtime, 'requestToReview').mockResolvedValue(request);
  const started = vi.spyOn(w.mini.runtime, 'startReview').mockResolvedValue({ id: 'review-7' } as Session);
  const reply = w.tools.startReview({ pull_request: 'https://example.org/team/shop/pull/7' });
  await until(() => !!card(w, 'start_review'), 'the question is asked here');
  expect(card(w, 'start_review')!.detail).toContain('Shop on Mac mini');
  await w.laptop.runtime.answer(w.caller.id, card(w, 'start_review')!.id, { optionId: 'manual' });
  const result = await reply;
  expect(result.isError, result.text).toBeFalsy();
  expect(result.text).toContain('(review-7)');
  expect(asked).toHaveBeenCalledWith(expect.objectContaining({ repository: 'team/shop' }), 7, 'https://example.org/team/shop/pull/7');
  expect(started).toHaveBeenCalledWith(request, { remote: true, autoPermissions: false });
});

it('says why a review there did not start, and asks nothing when no computer has the repository', async () => {
  const w = await world();
  await w.mini.runtime.remoteStarts.setAllowed(false);
  const reply = w.tools.startReview({ pull_request: 'https://example.org/team/shop/pull/7' });
  await until(() => !!card(w, 'start_review'), 'the question is asked here');
  await w.laptop.runtime.answer(w.caller.id, card(w, 'start_review')!.id, { optionId: 'allow' });
  expect(await reply).toMatchObject({ isError: true, text: expect.stringContaining('Mac mini did not start the review:') });
  await expect(w.tools.startReview({ pull_request: 'https://example.org/team/other/pull/2' })).resolves.toMatchObject({ isError: true, text: expect.stringContaining('team/other #2 is not in a project registered in Kestrel') });
});

it('refuses to move a session with no project into Shop, which only the Mac mini has, pointing to handoff', async () => {
  const w = await world();
  const loose = await w.laptop.runtime.start({ agent: 'claude', projectId: null, prompt: 'Look at the shop', permission: 'auto' });
  await w.laptop.settle();
  const moved = await w.laptop.runtime.delegation.hostFor(loose.id).moveToProject({ project: 'Shop' });
  expect(moved, moved.text).toMatchObject({ isError: true, text: movedOnlyByHandoff('Shop', 'Mac mini') });
});
