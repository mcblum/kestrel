// A repair round through the real runtime: the message reaches the session's own agent, whichever it is, as a turn that is
// not the user's; the user's own word or a cancel takes it back; a round that no longer stands is never delivered.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Agent } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, whenQuiet, type Quiescent } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { PullRequestStore } from './store.ts';
import { TOOK_OVER } from './workflow.ts';

// The host: signed in, with no request open. Nothing here reaches a network.
const path = process.env.PATH;
beforeAll(() => {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-repair-bin-')));
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "[]"\n');
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}${delimiter}${path}`;
});
afterAll(() => { process.env.PATH = path; });

let quiets: Quiescent[] = [];
beforeEach(() => { quiets = []; });
const quiet = (check: () => boolean | Promise<boolean>, what: string) => whenQuiet(check, what, ...quiets);

/** Its request can never open: what it pushes to is not a repository, which git says in words no rule knows. `origin` false: it has none at all. */
function repository(origin = true): string {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-repair-repo-')));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  if (origin) git('remote', 'add', 'origin', 'git@github.com:example/app.git');
  if (origin) git('config', 'remote.origin.pushurl', join(cwd, 'gone.git'));
  return cwd;
}

/** A session whose workflow cannot open its request: git cannot push (`repository`). `held`: its agent's repair turns stay open. */
async function world(agent: Agent, held = false, origin = true) {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  quiets.push(workspace, agents);
  const release: (() => void)[] = [];
  const runtime = new SessionRuntime(workspace, { [agent]: agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-repair-'))));
  const project = await runtime.registerProject(repository(origin), 'app');
  const session = await runtime.start({ agent, projectId: project.id, prompt: 'Add the average', permission: 'auto' });
  await quiet(() => !runtime.isRunning(session.id), 'the first turn');
  if (held) agents.script = (turn) => (turn.text.includes('cannot go on') ? new Promise<void>((resolve) => release.push(resolve)) : undefined);
  runtime.watchRequestAttention(new PullRequestStore(() => 0));
  const branch = (await workspace.state()).sessions.find((s) => s.id === session.id)!.branch!;
  await workspace.setPRWorkflow(session.id, { choices: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, index: 0, status: 'working', line: '', branch, form: { title: 'T', body: '', base: 'main', draft: false } });
  const record = async () => (await workspace.prWorkflowRecords())[session.id]!;
  const rounds = () => agents.turns.filter((turn) => turn.text.includes('cannot go on'));
  return { workspace, agents, runtime, id: session.id, record, rounds, release };
}

it.each(['claude', 'codex', 'opencode'] as const)('asks %s twice, then the user', async (agent) => {
  const w = await world(agent);
  await quiet(async () => (await w.record()).status === 'needs your input', 'the question');
  expect(w.rounds()).toHaveLength(2);
  expect((await w.record()).line).toContain('The agent looked into it twice');
  // Kestrel's words, never the user's.
  expect(w.runtime.recordOf(w.id)!.messages.filter((m) => m.author === 'you').slice(1).every((m) => m.composed)).toBe(true);
  await w.runtime.shutdown();
});

it('asks the user at once where a repository with no remote is to be published, and no agent', async () => {
  const w = await world('claude', false, false);
  await quiet(async () => (await w.record()).status === 'needs your input', 'the question');
  expect((await w.record()).line).toBe('This repository has no remote. Add a remote on GitHub or GitLab, then try again.');
  expect(w.rounds()).toHaveLength(0);
  await w.runtime.shutdown();
});

it('the user’s message during a round takes the session back, and a stop does too', async () => {
  for (const act of ['reply', 'stop'] as const) {
    const w = await world('claude', true);
    await whenHeld(() => w.rounds().length === 1);
    if (act === 'reply') await w.runtime.reply(w.id, 'I will look myself.');
    else await w.runtime.stop(w.id);
    for (const done of w.release) done();
    await quiet(() => !w.runtime.isRunning(w.id), 'the turn to end');
    expect(await w.record()).toMatchObject({ status: 'needs your input', line: TOOK_OVER });
    expect(w.rounds()).toHaveLength(1);
    await w.runtime.shutdown();
  }
});

it('a cancel during a round stops its turn, and the round’s message is not delivered afterwards', async () => {
  const w = await world('claude', true);
  await whenHeld(() => w.rounds().length === 1);
  const { id, repair } = await w.record();
  await w.runtime.cancelPRWorkflow(w.id, id);
  // Answered before the turn has ended; it is stopped right after.
  await whenHeld(() => !w.runtime.isRunning(w.id));
  for (const done of w.release) done();
  await quiet(() => !w.runtime.isRunning(w.id), 'the turn to end');
  const turns = w.agents.turns.length;
  await w.runtime.reply(w.id, 'an old round', {}, { autopilot: true, autopilotRun: repair!.round!.id });
  await quiet(() => !w.runtime.isRunning(w.id), 'nothing to run');
  expect(w.agents.turns).toHaveLength(turns);
  await w.runtime.shutdown();
});

/** While a turn is held open nothing is ever quiet: looked at until it is so. */
async function whenHeld(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
}
