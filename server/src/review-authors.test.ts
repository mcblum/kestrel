// Who reviews a session's work (issue 139; delegation.ts `reviewerFor`, shared/who-does-what.ts
// `reviewAuthors`, `pickReviewer`): the authors are those seen changing files in the worktree under
// review, every reviewer set is considered in the user's order, and the review is refused only when
// nobody is set or every reviewer is exactly the sole author.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@kestrel/agent-contract/model';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { cleanWhoDoesWhat, type ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, until, type Turn } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const preset = (id: string, agent: Agent, model: string): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });
const codexX = preset('Codex X', 'codex', 'x');
const claudeOpus = preset('Claude Opus', 'claude', 'opus');
const far = preset('Far', 'opencode', 'big');
const presets = [codexX, claudeOpus, far];

/** A file edit the agent reports, as every adapter does for a file tool that finished (agents/edited-paths.ts). */
let edits = 0;
const editFile = (turn: Turn, file: string) => turn.emit({ type: 'tool', id: `edit-${++edits}`, name: 'Edit', summary: `Edit ${file}`, status: 'finished', paths: [file] });

async function world(agents: readonly Agent[] = ['claude', 'codex', 'opencode']) {
  const workspace = new Workspace(memoryPersistence());
  const fakes = { claude: new FakeAgents(), codex: new FakeAgents(), opencode: new FakeAgents() };
  const adapters = Object.fromEntries(agents.map((a) => [a, fakes[a].adapter()]));
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-review-authors-')));
  const make = () => new SessionRuntime(workspace, adapters, dataDir);
  const runtime = make();
  const project = await runtime.registerProject(makeRepo(), 'app');
  const reviewers = (ids: string[], extra: Record<string, unknown> = {}) => runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets, roles: {}, reviewers: ids, instruction: '', ...extra }, () => 'x'));
  const reviewer = async (id: string) => (await runtime.delegation.reviewerFor(id)).reviewer?.name ?? null;
  const restarted = async () => {
    const next = make();
    await next.recoverAfterRestart();
    return next;
  };
  return { workspace, ...fakes, runtime, project, reviewers, reviewer, restarted };
}

describe('the authors of a review are those who changed files in its worktree', () => {
  it('a Codex sub-session in its own worktree is reviewed by the Claude preset; its Claude orchestrator is no author', async () => {
    const { claude, codex, runtime, project, reviewers, reviewer, workspace } = await world();
    await reviewers([codexX.id, claudeOpus.id]);
    claude.script = async (turn) => {
      if (turn.text === 'Lead it') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Build the page', agent: 'codex' }] });
    };
    codex.script = (turn) => editFile(turn, 'page.ts');
    const lead = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Lead it', model: 'opus', permission: 'auto' });
    await until(() => codex.turns.length === 1, 'the sub-session');
    const sub = (await workspace.state()).sessions.find((s) => s.agent === 'codex')!;
    await runtime.idle(sub.id);
    await runtime.idle(lead.id);
    expect(await reviewer(sub.id)).toBe('Claude Opus');
  });

  it('a Codex Build guest that wrote in a Claude host’s worktree, where the host wrote nothing, is reviewed by the Claude preset', async () => {
    const { codex, runtime, project, reviewers, reviewer, restarted } = await world();
    await reviewers([codexX.id, claudeOpus.id], { roles: { build: codexX.id } });
    codex.script = (turn) => editFile(turn, 'logic.ts');
    const host = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Plan it', model: 'opus', permission: 'auto' });
    await runtime.idle(host.id);
    await runtime.delegation.startRole(host.id, 'build', 'Write the logic');
    await until(() => codex.turns.length === 1, 'the build part');
    await runtime.idle(host.id);
    expect(await reviewer(host.id)).toBe('Claude Opus');
    // The mark is kept with the session's record: after a restart the guest is still the author.
    const after = await restarted();
    await after.whoDoesWhat.set(await runtime.whoDoesWhat.current());
    expect((await after.delegation.reviewerFor(host.id)).reviewer?.name).toBe('Claude Opus');
    expect((await runtime.delegation.startReview(host.id)).reviewer).toBe('Claude Opus (Claude · opus)');
  });

  it('when host and guest both wrote: a reviewer neither is, else one other than the most recent writer', async () => {
    const { claude, codex, runtime, project, reviewers, reviewer } = await world();
    await reviewers([codexX.id, claudeOpus.id], { roles: { build: codexX.id } });
    claude.script = (turn) => editFile(turn, 'plan.md');
    codex.script = (turn) => editFile(turn, 'logic.ts');
    const host = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Start it', model: 'opus', permission: 'auto' });
    await runtime.idle(host.id);
    await runtime.delegation.startRole(host.id, 'build', 'Write the logic');
    await until(() => codex.turns.length === 1, 'the build part');
    await runtime.idle(host.id);
    // Codex wrote last: Claude Opus reviews, though it wrote some too.
    expect(await reviewer(host.id)).toBe('Claude Opus');
    await reviewers([codexX.id, claudeOpus.id, far.id]);
    expect(await reviewer(host.id)).toBe('Far');
    // Every reviewer is the most recent writer: the next writer back decides, and it is still not refused.
    await reviewers([codexX.id]);
    expect(await reviewer(host.id)).toBe('Codex X');
  });

  it('with no file edit seen, the worktree’s own session is the author', async () => {
    const { opencode, runtime, project, reviewers, reviewer } = await world();
    await reviewers([far.id, codexX.id]);
    const plain = await runtime.start({ agent: 'opencode', projectId: project.id, prompt: 'Look around', model: 'big', permission: 'auto' });
    await runtime.idle(plain.id);
    expect(await reviewer(plain.id)).toBe('Codex X');
    opencode.script = (turn) => editFile(turn, 'a.ts');
    const wrote = await runtime.start({ agent: 'opencode', projectId: project.id, prompt: 'Change it', model: 'big', permission: 'auto' });
    await runtime.idle(wrote.id);
    expect(await reviewer(wrote.id)).toBe('Codex X');
  });

  it('skips a reviewer whose agent cannot run, and says so when none that could review can', async () => {
    const { codex, runtime, project, reviewers, reviewer } = await world(['claude', 'codex']);
    codex.script = (turn) => editFile(turn, 'a.ts');
    const session = await runtime.start({ agent: 'codex', projectId: project.id, prompt: 'Build it', model: 'x', permission: 'auto' });
    await runtime.idle(session.id);
    await reviewers([far.id, claudeOpus.id]);
    expect(await reviewer(session.id)).toBe('Claude Opus');
    await reviewers([codexX.id, far.id]);
    expect((await runtime.delegation.reviewerFor(session.id)).reason).toBe('Review would go to "Far" (OpenCode · big), but OpenCode is not connected.');
  });

  it('is refused only when every reviewer set is the sole author’s agent and model, and says what to do', async () => {
    const { codex, runtime, project, reviewers } = await world();
    codex.script = (turn) => editFile(turn, 'a.ts');
    const session = await runtime.start({ agent: 'codex', projectId: project.id, prompt: 'Build it', model: 'x', permission: 'auto' });
    await runtime.idle(session.id);
    await reviewers([codexX.id]);
    const answer = await runtime.delegation.reviewerFor(session.id);
    expect(answer.reviewer).toBeNull();
    expect(answer.reason).toBe('This work was written by Codex (x), and the only reviewer set, "Codex X", is the same agent and model. Whoever wrote the code does not review it: add a reviewer on a different agent or model in Settings → Models & roles → Who does what.');
    await reviewers([]);
    expect((await runtime.delegation.reviewerFor(session.id)).reason).toBe('No agent is set to review. Choose one in Settings → Models & roles → Who does what.');
  });
});
