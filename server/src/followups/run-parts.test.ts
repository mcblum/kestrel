// A session of a followup's run works without the user: nothing optional is shown in it, and its orchestrator, not the
// user, decides where its work is done.
import { afterEach, expect, it, vi } from 'vitest';
import { WORKS_WITHOUT_USER } from '@kestrel/factories';
import { MOVE_ASKED_OF_LEAD, MOVE_NOT_YOURS } from '../shared/session-move.ts';
import { NOT_SHOWN_IN_RUN } from '../suggestions/service.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import type { Turn } from '../test-agent.ts';
import { confirm, planDesk, repo, reviewed, saved, settle, type PlanDesk } from './plan-test-support.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const open: PlanDesk[] = [];
afterEach(() => {
  for (const d of open.splice(0)) d.service.close();
});

const isWorker = (t: Turn) => t.text.includes('Item key');
/** A confirmed run of one item with no project (or `project`), whose session does `work` in its first turn. */
async function run(work: (tools: Turn['options']['tools']) => Promise<unknown>, lead: (turn: Turn) => Promise<unknown> = async () => undefined, project?: string) {
  const d = planDesk();
  open.push(d);
  const shop = await repo(d, 'Shop');
  const id = await saved(d, ['Notes']);
  const runId = await reviewed(d, id, { tracks: [{ steps: [{ name: 'Notes', by: 'session', items: ['Notes'], ...(project ? { project } : {}) }] }] });
  d.fake.script = async (turn) => { await (isWorker(turn) ? work(turn.options.tools) : lead(turn)); };
  await confirm(d, id);
  await settle(d);
  const { sessions, links } = await d.workspace.state();
  const worker = sessions.find((s) => links.some((l) => l.childId === s.id && l.parentId === runId))!;
  const cards = (session: string) => d.runtime.overlay(session)?.messages.filter((m) => m.input || m.suggestion) ?? [];
  return { d, shop, runId, worker, cards };
}

it('shows no optional card in a session of a run, and says so to its agent', async () => {
  const said: string[] = [];
  const { d, worker, runId, cards } = await run(async (tools) => {
    said.push((await tools.suggest({ kind: 'followup', title: 'Later', description: 'For another day.', items: ['Tidy up'] })).text);
  });
  expect(said).toEqual([NOT_SHOWN_IN_RUN]);
  expect(cards(worker.id)).toEqual([]);
  expect(d.fake.turns.find(isWorker)!.text).toContain(WORKS_WITHOUT_USER);
  // The run's own session speaks with the user.
  expect((await d.runtime.suggestions.suggest(runId, { kind: 'followup', title: 'Later', description: 'For another day.', items: ['Tidy up'] })).text).not.toBe(NOT_SHOWN_IN_RUN);
});

it('has the orchestrator decide a move, which the user is not asked about', async () => {
  const said: string[] = [];
  const { d, shop, worker, runId, cards } = await run(
    async (tools) => { said.push((await tools.moveToProject({ project: 'Shop', reason: 'The notes live there.' })).text); },
    async (turn) => {
      const id = /asks to move to Shop[^]*with session "([^"]+)"/.exec(turn.text)?.[1];
      if (id) said.push((await turn.options.tools.moveToProject({ project: 'Shop', session: id })).text);
    },
  );
  expect(said[0]).toBe(MOVE_ASKED_OF_LEAD);
  expect(said[1]).toContain('moves to Shop');
  // The move itself is made behind the answer: a fetch and a worktree.
  await vi.waitFor(() => expect(d.fake.turns.some((t) => t.text.includes('You are now in Shop'))).toBe(true), { timeout: 20_000 });
  expect((await d.workspace.state()).sessions.find((s) => s.id === worker.id)!.startedIn).toBe(shop.id);
  await settle(d);
  expect([...cards(worker.id), ...cards(runId)].filter((m) => m.input)).toEqual([]);
});

it('moves another session only for the orchestrator of its run', async () => {
  const { d, worker } = await run(async () => undefined);
  const stranger = await d.runtime.start({ agent: 'claude', projectId: null, prompt: 'Hello' });
  await settle(d);
  expect(await d.runtime.delegation.hostFor(stranger.id).moveToProject({ project: 'Shop', session: worker.id })).toEqual({ isError: true, text: MOVE_NOT_YOURS });
});

it('hands nothing off from a session of a run', async () => {
  const said: string[] = [];
  const { d, worker, cards } = await run(async (tools) => { said.push((await tools.handoff({ project: 'Shop', summary: 'Do it there.', archive_self: true })).text); });
  expect(said[0]).toContain('the orchestrator’s decision');
  expect(cards(worker.id)).toEqual([]);
  expect((await d.workspace.state()).links.some((l) => l.kind === 'handoff')).toBe(false);
});

it('asks the user when the orchestrator is not there to decide', async () => {
  const { d, worker, runId } = await run(async () => undefined);
  await d.workspace.setArchived('session', runId, true, { only: [runId] });
  void d.runtime.delegation.hostFor(worker.id).moveToProject({ project: 'Shop' });
  await vi.waitFor(() => expect(d.runtime.overlay(worker.id)?.messages.some((m) => m.input?.title === 'Move this session to Shop?')).toBe(true));
});
