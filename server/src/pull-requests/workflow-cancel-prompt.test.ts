// Cancelling a pull request workflow answers once the cancel is saved, whatever else this computer is at: another
// session's slow host call, or its own agent taking its time to stop (reviews.md, "Cancelling a workflow").
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { account, closeDesks, laptopWindow, type Desk } from '../connect/link/two-desks.ts';
import { until } from '../test-agent.ts';
import { PullRequestStore } from './store.ts';

// The host: signed in, with no request open. Nothing here reaches a network.
const path = process.env.PATH;
beforeAll(() => {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-cancel-bin-')));
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "[]"\n');
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}${delimiter}${path}`;
});
afterAll(() => { process.env.PATH = path; });

let holds: string[] = [];
afterEach(async () => {
  for (const hold of holds) rmSync(hold, { force: true });
  holds = [];
  await closeDesks();
});

/** A repository whose push waits as long as `hold` is there, or, with none, fails at once in words no rule knows. */
function repository(held: boolean): { cwd: string; hold: string; reached: string } {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-cancel-repo-')));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('remote', 'add', 'origin', 'git@github.com:example/app.git');
  const remote = join(cwd, 'remote.git');
  if (held) git('init', '-q', '--bare', remote);
  git('config', 'remote.origin.pushurl', held ? remote : join(cwd, 'gone.git'));
  const hold = join(cwd, 'hold');
  const reached = join(cwd, 'reached');
  if (held) {
    writeFileSync(hold, '');
    writeFileSync(join(cwd, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch '${reached}'\nwhile [ -e '${hold}' ]; do sleep 0.05; done\n`);
    chmodSync(join(cwd, '.git', 'hooks', 'pre-push'), 0o755);
    holds.push(hold);
  }
  return { cwd, hold, reached };
}

/** A session of `desk` whose workflow is to open its request. */
async function workflowOn(desk: Desk, held: boolean, name: string) {
  const repo = repository(held);
  const project = await desk.runtime.registerProject(repo.cwd, name);
  const session = await desk.runtime.start({ agent: 'claude', projectId: project.id, prompt: `Work on ${name}`, permission: 'auto' });
  await until(() => !desk.runtime.isRunning(session.id), 'the first turn');
  const branch = (await desk.workspace.state()).sessions.find((s) => s.id === session.id)!.branch!;
  const start = () => desk.workspace.setPRWorkflow(session.id, { choices: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, index: 0, status: 'working', line: '', branch, form: { title: name, body: '', base: 'main', draft: false } });
  const record = async () => (await desk.workspace.prWorkflowRecords())[session.id]!;
  return { id: session.id, repo, start, record };
}

it('from another computer: answers at once while the holder pushes for another session and the agent is slow to stop', { timeout: 90_000 }, async () => {
  const a = await account({}, { agents: true, callTimeoutMs: 30_000 });
  const { laptop, mini } = a;
  const window = await laptopWindow(laptop, true);
  const mine = await workflowOn(mini, false, 'mine');
  const other = await workflowOn(mini, true, 'other');
  let stopping = 0;
  let stopped!: () => void;
  const slowStop = new Promise<void>((resolve) => { stopped = resolve; });
  mini.fake.script = (turn) => (turn.text.includes('cannot go on') ? new Promise<void>(() => undefined) : undefined);
  mini.fake.onStop = () => (stopping++, slowStop);
  mini.runtime.watchRequestAttention(new PullRequestStore(() => 0));
  await mine.start();
  await until(() => mini.runtime.isRunning(mine.id), 'the agent repairs the step');
  await other.start();
  await until(() => existsSync(other.repo.reached), 'the other session pushes');
  await until(async () => (await laptop.workspace.view()).sessions.some((s) => s.id === mine.id && s.prWorkflow), 'the laptop shows the workflow');
  const workflowId = (await mine.record()).id;
  const answer = await window.post(`/api/sessions/${mine.id}/pr-workflow`, { action: 'cancel', workflowId });
  expect(answer).toMatchObject({ status: 204 });
  expect(await mine.record()).toMatchObject({ cancelled: true, cancellationPending: true });
  // Its own clean-up is under way though the other session's push still is: neither waits for the other.
  await until(() => stopping === 1, 'the agent is asked to stop');
  stopped();
  await until(async () => (await mine.record()).cancellationPending === undefined, 'the clean-up is over');
  expect(existsSync(other.repo.hold)).toBe(true);
  expect(mini.runtime.isRunning(mine.id)).toBe(false);
  // Asked again (an answer that got lost): the same yes, and nothing more is done.
  expect(await window.post(`/api/sessions/${mine.id}/pr-workflow`, { action: 'cancel', workflowId })).toMatchObject({ status: 204 });
  expect(stopping).toBe(1);
  await until(async () => !(await laptop.workspace.view()).sessions.find((s) => s.id === mine.id)?.prWorkflow, 'it is gone from the laptop’s copy');
  mini.fake.onStop = undefined;
});

it('Stop on a session on another computer answers though the agent takes its time, and the turn still ends', { timeout: 90_000 }, async () => {
  const { laptop, mini } = await account({}, { agents: true, callTimeoutMs: 30_000 });
  const window = await laptopWindow(laptop, true);
  mini.fake.script = () => new Promise<void>(() => undefined);
  const repo = repository(false);
  const project = await mini.runtime.registerProject(repo.cwd, 'slow');
  const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Work', permission: 'auto' });
  // Not only `isRunning`: that is true while the session is still starting, and a Stop then abandons the start without the agent.
  await until(() => mini.fake.turns.length === 1, 'the agent has the turn');
  await until(async () => (await laptop.workspace.view()).sessions.some((s) => s.id === session.id), 'the laptop lists it');
  let stopped!: () => void;
  mini.fake.onStop = () => new Promise<void>((resolve) => { stopped = resolve; });
  expect(await window.post(`/api/sessions/${session.id}/stop`)).toMatchObject({ status: 204 });
  expect(mini.runtime.isRunning(session.id)).toBe(true);
  stopped();
  await until(() => !mini.runtime.isRunning(session.id), 'the turn ended');
  mini.fake.onStop = undefined;
});
