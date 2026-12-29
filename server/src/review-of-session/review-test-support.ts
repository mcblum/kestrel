// A lead whose sub-session's work is reviewed, with a fake agent of each provider: what the tests of a review asked for by
// naming a session share. They are several files because Vitest runs a file's tests one after another. Not imported by the app.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { ToolResult } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { cleanWhoDoesWhat, type ModelPreset } from '@kestrel/agent-contract';
import { REVIEW_KIND } from '../suggestions/review-kind.ts';
import { FakeAgents, until, type Turn } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

export const preset = (id: string, agent: Agent, model: string): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });
export const codexX = preset('Codex X', 'codex', 'x');
export const claudeOpus = preset('Claude Opus', 'claude', 'opus');
export const builder = preset('Builder', 'opencode', 'big');
export const presets = [codexX, claudeOpus, builder];

export let edits = 0;
/** The author changes a file in its worktree, and says so as every adapter does for a file tool. */
export function write(turn: Turn, file: string): void {
  writeFileSync(join(turn.options.directory, file), `made in turn ${turn.n}\n`);
  turn.emit({ type: 'tool', id: `edit-${++edits}`, name: 'Edit', summary: `Edit ${file}`, status: 'finished', paths: [file] });
}
export const say = (turn: Turn, text: string) => turn.emit({ type: 'message', id: `m-${++edits}`, text, delta: '', done: true });
export const isReviewer = (turn: Turn) => turn.text.startsWith('You are reviewing the work of the session') || turn.text.includes('[Kestrel] The author acted on your findings');

export async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-review-of-session-')));
  /** Kestrel started again over what was stored. */
  const remake = () => new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir);
  const runtime = remake();
  const project = await runtime.registerProject(makeRepo(), 'app');
  const setWho = (extra: Record<string, unknown> = {}) => runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets, roles: { build: builder.id }, reviewers: [codexX.id, claudeOpus.id], instruction: '', ...extra }, () => 'x'));
  await setWho();
  const sessions = async () => (await workspace.state()).sessions;
  const approvals = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.input) ?? [];
  const reviewCards = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.suggestion?.kind === REVIEW_KIND) ?? [];
  return { workspace, claude, codex, opencode, runtime, project, setWho, sessions, approvals, reviewCards, remake };
}

/**
 * A Claude lead in Auto that delegated "Build the page" to a Codex session, which changed a file. `ask` makes the
 * lead's next turn call delegate with the given review task; the answers and everything the lead was told are kept.
 */
export async function ledWorld(opts: { subWrites?: boolean; reviewer?: (turn: Turn) => Promise<void> } = {}) {
  const w = await world();
  const told: string[] = [];
  const answers: ToolResult[] = [];
  let next: Record<string, unknown> | null = null;
  w.claude.script = async (turn) => {
    if (isReviewer(turn)) {
      if (opts.reviewer) await opts.reviewer(turn);
      else {
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
        say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
      }
      return;
    }
    if (turn.text === 'Lead it') return void (await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Build the page', agent: 'codex', title: 'Build the page' }] }));
    if (turn.text === 'Review it' && next) return void answers.push(await turn.options.tools.delegate({ tasks: [next as never] }));
    told.push(turn.text);
  };
  const author: string[] = [];
  w.codex.script = (turn) => {
    author.push(turn.text);
    if (turn.n === 1 && opts.subWrites !== false) write(turn, 'page.ts');
    say(turn, turn.n === 1 ? 'Built the page.' : `Worked on the findings (turn ${turn.n}).`);
  };
  const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Lead it', model: 'opus', permission: 'auto' });
  await until(async () => (await w.sessions()).some((s) => s.agent === 'codex'), 'the sub-session');
  const sub = (await w.sessions()).find((s) => s.agent === 'codex')!;
  await w.runtime.idle(sub.id);
  // The sub-session runs on Codex X's model: that reviewer is exactly who wrote the work.
  w.runtime.moveSettings(sub.id, { model: codexX.model });
  await until(() => told.length === 1, 'the lead to hear the work finished');
  await w.runtime.idle(lead.id);
  const ask = async (task: Record<string, unknown>) => {
    next = task;
    const before = answers.length;
    await w.runtime.reply(lead.id, 'Review it');
    await until(() => answers.length === before + 1, 'the delegate answer');
    return answers.at(-1)!;
  };
  return { ...w, lead, sub, told, author, ask };
}

export const reviewOver = (told: readonly string[]) => told.filter((t) => t.includes('the review of its work by'));


/** A review the lead asked for whose reviewer is at work and does not finish by itself. */
export const reading = async (reviewer: (turn: Turn) => Promise<void> = () => new Promise(() => undefined)) => {
  const w = await ledWorld({ reviewer });
  await w.setWho({ reviewers: [claudeOpus.id] });
  await w.ask({ role: 'review', session: w.sub.id });
  const reviewerId = w.runtime.delegation.reviewOf(w.sub.id)!.reviewerId;
  /** The asker has its one report: at once for a review that ended early, else once the user has put the review-end card away. */
  const heard = async (runtime = w.runtime) => {
    await until(() => runtime.overlay(w.sub.id)?.messages.some((m) => m.reviewEnd) === true, 'the review to end');
    const end = runtime.overlay(w.sub.id)!.messages.find((m) => m.reviewEnd)!;
    if (end.reviewEnd!.state === 'open' && !end.reviewEnd!.early) await runtime.reviewEnds.act(w.sub.id, end.id!, 'close');
    await until(() => reviewOver(w.told).length === 1, 'the one report of how the review ended');
    return reviewOver(w.told)[0]!;
  };
  return { ...w, reviewerId, heard };
};

export const AGAIN = 'Nothing was concluded, and it can be started again.';

/** Called once at the top of each test file. */
export function reviewsOfSessions() {
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
}
