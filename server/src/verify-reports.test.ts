// A verify part's report (Factories, design section 5; verify-reports.ts): the tool only a verify part may call, the card
// on the top of the tree with its rounds, the failed claims sent to the builder and tried again, and "Try it before it is
// called done" holding a Build part's report until the card is answered.
import { writeFileSync } from 'node:fs';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { VERIFY_KIND } from '@kestrel/agent-contract/shared/verify-report';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from './test-agent.ts';
import { makeRepoWithOrigin } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import { turnFactoriesOn } from './test-factories.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const who: WhoDoesWhat = {
  presets: [{ id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false }],
  roles: { design: null, build: 'astra', review: null },
  instruction: '',
};

type ToolText = { text: string; isError?: boolean };
let edits = 0;

/** A turn that changes a file in its worktree and says so. */
async function builds(turn: Turn, said: string): Promise<void> {
  writeFileSync(join(turn.options.directory, `form-${turn.n}.ts`), `export const n = ${turn.n};\n`);
  turn.emit({ type: 'tool', id: `edit-${++edits}`, name: 'Edit', summary: 'Edit form', status: 'finished', paths: [`form-${turn.n}.ts`] });
  turn.emit({ type: 'message', id: `b${turn.n}`, text: said, delta: '', done: true });
}

/** The verifier's pass: a screenshot of what it saw, and its claims. Round 1 has a failure; later rounds work. */
async function tries(turn: Turn, results: ToolText[]): Promise<void> {
  if (turn.text.includes('Your turn ended without verify_report')) return;
  const shot = `seen-${turn.n}.png`;
  writeFileSync(join(turn.options.directory, shot), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
  const second = turn.n === 1 ? { claim: 'Saving keeps the draft', result: 'fails', note: 'The draft was empty after saving.', shots: [shot] } : { claim: 'Saving keeps the draft', result: 'works', shots: [shot] };
  results.push((await turn.options.tools.verifyReport({ claims: [{ claim: 'The form opens', result: 'works', shots: [shot] }, second], summary: `Pass ${turn.n}.` })) as ToolText);
  turn.emit({ type: 'message', id: `v${turn.n}`, text: 'Reported.', delta: '', done: true });
  turn.emit({ type: 'done', reason: 'complete', tokens: { input: 500, output: 100 } });
}

async function world(opts: { noOpencode?: boolean } = {}) {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-verify-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), ...(opts.noOpencode ? {} : { opencode: opencode.adapter() }) }, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  // Its factory: agents and workflows belong to one (Factories design, section 16).
  await runtime.factories.create({ name: 'App', projects: ['example.org/team/app'] });
  await runtime.whoDoesWhat.set(who);
  const qa = await runtime.agentBook.addRole({ name: 'QA', kind: 'verify', about: 'Runs it and says what it saw' });
  const { id: qaAgent } = await runtime.agentBook.create({ def: { name: 'Kestrel QA', role: qa.id, scope: 'all', runner: { agent: 'opencode', model: 'm-1', effort: '' }, fallbacks: [], servers: [], done: 'Every claim has a screenshot.', run: { command: 'pnpm dev', ready: 'it prints ready', url: 'http://localhost:5173' } }, text: 'Click everything.' });
  const cards = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === VERIFY_KIND ? [m.suggestion] : [])) ?? [];
  const sessions = async () => (await workspace.state()).sessions;
  return { workspace, claude, codex, opencode, runtime, project, cards, sessions, qa, qaAgent };
}

describe('verify_report', () => {
  it('is refused to a session that is not a verify part, with the reason', async () => {
    const w = await world();
    let answer: ToolText | null = null;
    w.claude.script = async (turn) => {
      answer = (await turn.options.tools.verifyReport({ claims: [{ claim: 'x', result: 'fails' }] })) as ToolText;
    };
    await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Try it', permission: 'auto', byUser: true });
    await quiet(() => answer !== null, 'the tool answered');
    expect(answer).toMatchObject({ isError: true, text: expect.stringContaining('only for a part whose role is of kind verify') });
  });
});

describe('Try it before it is called done', () => {
  it('holds a Build part’s report while QA tries it, sends a failure back, tries again and reports how it ended', async () => {
    const w = await world();
    await w.runtime.agentBook.setTryFirst(true);
    const host: string[] = [];
    const reported: ToolText[] = [];
    w.claude.script = async (turn) => {
      host.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Make saving keep the draft', role: 'build' }] });
    };
    w.codex.script = (turn) => builds(turn, turn.n === 1 ? 'Saving now keeps the draft.' : 'Fixed: the draft is written before the reload.');
    w.opencode.script = (turn) => tries(turn, reported);
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => w.cards(session.id).length === 1, 'the verify card');
    const all = await w.sessions();
    const builder = all.find((s) => s.agent === 'codex')!;
    const verifier = all.find((s) => s.agent === 'opencode')!;
    // QA ran as a read-only guest in the same worktree, given what was asked and what was claimed.
    expect(w.runtime.recordOf(verifier.id)!.guest).toMatchObject({ hostId: session.id, writes: false, kind: 'verify' });
    expect(w.opencode.turns[0]!.text).toContain('What was asked for:\nMake saving keep the draft');
    expect(w.opencode.turns[0]!.text).toContain('Saving now keeps the draft.');
    expect(w.opencode.turns[0]!.text).toContain('Call verify_report last');
    expect(reported[0]!.isError).toBeFalsy();
    // The card is on the top of the tree, about the verifier; the host has not been told the work is done.
    const first = w.cards(session.id)[0]!;
    expect(first).toMatchObject({ about: verifier.id, state: 'open', title: 'One claim failed' });
    expect(first.buttons.map((b) => [b.id, !!b.primary])).toEqual([['open', false], ['accept', false], ['send', true]]);
    expect(host).toHaveLength(1);
    // A failure is counted for the builder and for the verify agent.
    await quiet(async () => (await w.workspace.agentParts.list()).some((p) => p.session === verifier.id && p.claimsTried === 2), 'the claims counted');
    expect((await w.workspace.agentParts.list()).find((p) => p.session === verifier.id)).toMatchObject({ claimsTried: 2, claimsFailed: 1 });

    await w.runtime.suggestions.answer(session.id, first.id, 'send');
    await quiet(() => w.cards(session.id).filter((c) => c.state === 'open').length === 1 && w.opencode.turns.length === 2, 'the second round');
    // The builder was given the failed claim through the review loop's wording, and QA tried again.
    expect(w.codex.turns[1]!.text).toContain('Saving keeps the draft');
    expect(w.codex.turns[1]!.text).toContain('The draft was empty after saving.');
    expect(w.opencode.turns[1]!.text).toContain('round 2 of 2');
    const second = w.cards(session.id).find((c) => c.state === 'open')!;
    expect(second).toMatchObject({ title: 'The fix works' });
    expect((second.payload.rounds as unknown[]).length).toBe(2);
    expect(second.buttons.map((b) => [b.label, !!b.primary])).toEqual([['Open QA session', false], ['Accept report', true]]);
    expect(host).toHaveLength(1);

    await w.runtime.suggestions.answer(session.id, second.id, 'accept');
    await quiet(() => host.length === 2, 'the build report');
    expect(host[1]).toContain(builder.title);
    expect(host[1]).toContain('Tried by Kestrel QA in 2 rounds: 2 work · 0 fail · 0 could not try. The user accepted it.');
  });

  it('does not hold the report when nothing was changed, or the setting is off', async () => {
    const w = await world();
    const host: string[] = [];
    w.claude.script = async (turn) => {
      host.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Make saving keep the draft', role: 'build' }] });
    };
    w.codex.script = (turn) => builds(turn, 'Done.');
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => host.length === 2, 'the build report');
    expect(w.opencode.starts).toHaveLength(0);
    expect(w.cards(session.id)).toHaveLength(0);
    expect(host[1]).not.toContain('Tried by');
  });

  it('says why it was not tried when QA cannot run, and reports at once', async () => {
    const w = await world({ noOpencode: true });
    await w.runtime.agentBook.setTryFirst(true);
    const host: string[] = [];
    w.claude.script = async (turn) => {
      host.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Make saving keep the draft', role: 'build' }] });
    };
    w.codex.script = (turn) => builds(turn, 'Done.');
    await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => host.length === 2, 'the build report');
    expect(host[1]).toContain('Not tried by Kestrel QA: OpenCode is not connected.');
  });
});

describe('a QA part the agent delegated', () => {
  it('raises the card on the top of the tree, and its starter hears how the user answered', async () => {
    const w = await world();
    const host: string[] = [];
    const reported: ToolText[] = [];
    w.claude.script = async (turn) => {
      host.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Try the form', role: 'QA' }] });
    };
    w.opencode.script = (turn) => tries(turn, reported);
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Is the form right?', permission: 'auto', byUser: true });
    await quiet(() => w.cards(session.id).length === 1 && host.length === 2, 'the card and the look');
    expect(host[1]).toContain('the user is shown it on a card in “Is the form right?”');
    const card = w.cards(session.id)[0]!;
    // Sending back goes to the work's author, here the session that asked: told the claims themselves.
    await w.runtime.suggestions.dismiss(session.id, card.id);
    await quiet(() => host.length === 3, 'the answer');
    expect(host[2]).toContain('declined the report');
    expect(w.cards(session.id)[0]).toMatchObject({ state: 'dismissed' });
  });
});
