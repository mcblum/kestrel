// Sessions that share a worktree, with a fake agent of each provider and a reviewer: what the tests beside this share. They
// are several files because Vitest runs a file's tests one after another. Not imported by the app.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { newRun, parseWorkflow, STORED } from '@kestrel/agent-contract/workflows';
import { type WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, until, whenQuiet, type Turn } from '../test-agent.ts';
import { headCommit } from '../git.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import type { Agent } from '@kestrel/agent-contract/core';
import { PullRequestStore } from '../pull-requests/store.ts';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { ready } from '@kestrel/agent-contract/core';

/** Every server and agent of the test: what `quiet` waits out. */
let quiets: Quiescent[] = [];
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
export const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

/** Called once at the top of each test file: the time a test with real git may take, and nothing left to wait out from the last. */
export function guestSessions() {
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
  beforeEach(() => {
    quiets = [];
  });
}

export const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'critic', name: 'Critic', agent: 'codex', model: 'gpt-6.2', effort: '', fast: false },
  ],
  roles: { design: 'astra', build: null, review: 'critic' },
  instruction: '',
};

export async function world(reviewer: Agent = 'codex') {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  /** Comments Kestrel posted to a pull request: [request number, host, text]. */
  const posted: [number, string, string][] = [];
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-guests-')));
  const make = () => new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, { requestComment: async (_cwd, number, body, host) => void posted.push([number, host, body]) });
  const runtime = make();
  /** Kestrel started again over what was stored: a new runtime, with what a start does for sessions and reviews. */
  const restarted = async () => {
    const next = make();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    return next;
  };
  const project = await runtime.registerProject(makeRepo(), 'app');
  await runtime.whoDoesWhat.set(reviewer === 'codex' ? who : { ...who, presets: [...who.presets, { id: 'other', name: 'Other', agent: reviewer, model: 'm-1', effort: '', fast: false }], roles: { ...who.roles, review: 'other' } });
  const sessions = async () => (await workspace.state()).sessions;
  const notices = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.notice).map((m) => m.text) ?? [];
  const edit = (turn: Turn, file: string) => turn.options.intercept!({ tool: 'Edit', input: { file_path: join(turn.options.directory, file) } });
  const cards = (id: string) => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion ? [m.suggestion] : [])) ?? [];
  return { workspace, claude, codex, opencode, runtime, project, sessions, notices, edit, posted, cards, restarted };
}

/** A run of an account workflow (open → CI → merge) led by `lead`, at `at`, held by another computer so nothing here carries its stages out. */
export function runOf(lead: string, at: string, data: Record<string, unknown>) {
  const parsed = parseWorkflow({ name: 'Ship a fix', start: 'open', stages: {
    open: { does: { action: 'open-request' }, to: [{ stage: 'ci' }] },
    ci: { does: { action: 'watch-ci' }, to: [{ stage: 'merge' }] },
    merge: { does: { action: 'merge-when-green' }, to: [{ stage: 'end' }] },
  }, limits: { stages: 20, minutes: 600 } }, STORED);
  if (!parsed.ok) throw new Error(parsed.problem);
  const run = newRun({ id: 'run-1', workflow: { id: 'wf-1', version: 1, name: 'Ship a fix' }, def: parsed.workflow, machine: 'elsewhere', lead, project: null, input: { kind: 'you', text: 'Fix it.', session: null } }, Date.now());
  return { ...run, state: 'waiting' as const, at, data: data as never };
}

export const link = { host: 'github' as const, number: 12, url: 'https://example.test/pr/12', branch: 'b', state: 'open' as const };

export const failing = (): PullRequest => ({ number: 12, title: 'Add the average', state: 'open', checks: 'failing', failedChecks: [{ name: 'lint', url: 'https://ci/lint' }], review: 'none', url: link.url, headSha: '0123456789abcdef0123456789abcdef01234567', baseBranch: 'main', readiness: 'blocked' }) as PullRequest;
export async function withAutopilot() {
  const w = await world();
  const store = new PullRequestStore(() => 0);
  // The review card's own path: the pull request workflow card (pull-requests/workflow.ts) has tests of its own.
  w.runtime.watchRequestAttention(store, false, undefined, false);
  /** Another session whose agent opened a request: its review card. */
  const another = async (prompt: string, number: number) => {
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt, permission: 'auto' });
    await w.runtime.idle(session.id);
    await store.get(session.id, `k${number}`, async () => ready({ host: 'github' as const, pullRequests: [{ ...failing(), number }] }));
    await w.workspace.recordRequests(session.id, [{ ...link, number }]);
    await until(() => w.cards(session.id).some((c) => c.kind === 'review'), 'the review card');
    return { session, card: w.cards(session.id).find((c) => c.kind === 'review')! };
  };
  return { ...w, store, another, ...(await another('Add the average', 12)) };
}

/** A review with one finding waiting for the user's decision, verified once a fix is asked for. */
export async function oneFinding(before?: (w: Awaited<ReturnType<typeof withAutopilot>>) => Promise<void>) {
  const w = await withAutopilot();
  await before?.(w);
  await w.runtime.registerProject(makeRepo(), 'site');
  await w.workspace.reviewRounds.set(1);
  const headSha = await headCommit((await w.workspace.state()).sessions.find((s) => s.id === w.session.id)!.worktreePath!);
  await w.store.get(w.session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
  w.codex.script = async (turn) => {
    if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'Improve the error message.', priority: 'medium', blocking: true }] });
    else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed upstream.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The message was fixed where it comes from.' }] });
  };
  await w.runtime.suggestions.answer(w.session.id, w.card.id, 'start', undefined, ['autopilot', 'merge']);
  const end = () => shownReviewEnd(w.runtime.overlay(w.session.id)?.messages);
  // Not `quiet`: a session `before` left at work never goes quiet.
  await until(() => !!end(), 'the decision card');
  const waits = () => w.notices(w.session.id).some((n) => n.includes('has finished the fix it was given'));
  const over = () => quiet(() => w.runtime.delegation.reviewOf(w.session.id)?.round === 2 && w.runtime.delegation.reviewOf(w.session.id)?.status === 'done', 'the reviewer to look again');
  return { ...w, end, waits, over };
}
