// Two desks of one account and a session on the Mac mini whose work is reviewed: what the tests of reviews across computers
// share (review-across.test.ts, review-fixes-across.test.ts). Not imported by the app.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { account, closeDesks, type Desk } from '../connect/link/two-desks.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { cleanWhoDoesWhat, type ModelPreset } from '@kestrel/agent-contract';
import { REVIEW_KIND } from '../suggestions/review-kind.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { until, type Turn } from '../test-agent.ts';
import { repos, childThere } from './across-test-support.ts';

export const preset = (id: string, agent: Agent, model: string): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });
export const codexX = preset('Codex X', 'codex', 'x');
export const builder = preset('Builder', 'opencode', 'big');

export const isReviewer = (turn: Turn) => turn.text.startsWith('You are reviewing the work of the session') || turn.text.includes('[Kestrel] The author acted on your findings');
export const say = (turn: Turn, text: string) => turn.emit({ type: 'message', id: `m-${turn.n}-${text.length}`, text, delta: '', done: true });
export const reviewOver = (desk: Desk) => desk.fake.turns.filter((t) => t.text.startsWith('[Kestrel] You asked for a review of the work of the session'));
export const cards = (desk: Desk, id: string) => desk.runtime.overlay(id)?.messages.filter((m) => m.input || m.suggestion?.kind === REVIEW_KIND) ?? [];

/**
 * Two desks of one account with Shop on both. Only the Mac mini sets a reviewer (Codex X): the laptop has none, so a
 * review that starts at all was picked there. A lead on the laptop delegates "Screenshots" to the Mac mini, whose
 * turns run `there` (the first changes a file unless told not to); a reviewer's turn there approves unless `reviewer`
 * says otherwise. `ask` makes the lead's next turn call delegate with a review task naming `session`.
 */
export async function world(opts: { writes?: boolean; there?: (turn: Turn) => Promise<void> | void; reviewer?: (turn: Turn) => Promise<void> | void } = {}) {
  const a = await account({}, { projects: true });
  const r = repos();
  const shopHere = await a.laptop.runtime.registerProject(r.laptop, 'Shop');
  await a.mini.runtime.registerProject(r.mini, 'Shop');
  await a.mini.desk.held!.run();
  await a.laptop.desk.projects!.run();
  await until(async () => (await a.laptop.workspace.view()).projects.find((p) => p.id === shopHere.id)?.alsoOn?.some((m) => m.id === a.mini.id()) === true, 'the laptop reads the Mac mini\'s Shop as its own');
  await a.laptop.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX], reviewers: [], instruction: '' }, () => 'x'));
  await a.mini.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX, builder], roles: { build: builder.id }, reviewers: [codexX.id], instruction: '' }, () => 'x'));

  let away = '';
  const answers: ToolResult[] = [];
  let next: Record<string, unknown> | null = null;
  a.mini.fake.script = async (turn) => {
    if (isReviewer(turn)) {
      if (opts.reviewer) return opts.reviewer(turn);
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
      return say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
    }
    if (turn.n === 1 && opts.writes !== false) writeFileSync(join(turn.options.directory, 'shots.txt'), 'four screenshots\n');
    if (opts.there) await opts.there(turn);
    say(turn, 'Took the screenshots.');
  };
  a.laptop.fake.script = async (turn) => {
    if (turn.text === 'split') {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Take the screenshots.', title: 'Screenshots', machine: 'Mac mini' }] })).text;
      away = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    }
    if (turn.text === 'Review it' && next) answers.push(await turn.options.tools.delegate({ tasks: [next as never] }));
  };
  a.mini.fake.hold = true;
  const lead = await a.laptop.runtime.start({ agent: 'claude', projectId: shopHere.id, prompt: 'split', permission: 'auto' });
  await a.laptop.settle();
  await until(async () => (await childThere(a.mini, away))?.state === 'running', 'the screenshots run on the Mac mini');
  await a.mini.desk.held!.run();
  await a.laptop.desk.replica!.run();
  await until(async () => (await a.laptop.workspace.view()).sessions.find((s) => s.id === away) !== undefined, 'the laptop reads its head');

  /** The child there finishes its turn, and the lead heard its delegated part finished. */
  const finish = async () => {
    // The session says running before its agent's turn has begun: wait for the turn itself (held open, so this polls).
    await until(() => a.mini.fake.turns.length > 0, 'its turn begins there');
    a.mini.fake.hold = false;
    a.mini.fake.turns[0]!.done();
    await until(async () => (await childThere(a.mini, away))?.state === 'done', 'its turn ends there');
    await until(() => a.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the lead hears its delegated part finished');
    await a.laptop.runtime.idle(lead.id);
  };
  const ask = async (task: Record<string, unknown>) => {
    next = task;
    const before = answers.length;
    await a.laptop.runtime.reply(lead.id, 'Review it');
    await until(() => answers.length === before + 1, 'the delegate answer');
    await a.laptop.runtime.idle(lead.id);
    return answers.at(-1)!;
  };
  return { ...a, lead, away: () => away, finish, ask };
}

/** Called once at the top of each test file. */
export function reviewDesks() {
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
  afterEach(closeDesks);
}
