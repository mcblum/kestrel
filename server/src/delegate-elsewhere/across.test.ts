// Delegating to another computer of the account, between two real desks (worker-nodes.md section 11.1; Matt,
// 2026-11-29): a session on the laptop delegates to the Mac mini. Kestrel commits the caller's changed files, pushes its
// branch to a real bare `origin`, and starts the child there through `session.start` at that commit; when the child's
// turn ends, its branch is pushed and its report crosses back and reaches the caller as a local child's would. Every
// refusal is said in words an agent can act on, and nothing runs on the laptop instead. Each desk runs one session in a
// test here, so its fake agent's turns are that session's.
import { Refused } from '@kestrel/agent-contract/core';
import { bookWithRole } from '@kestrel/agent-contract/factories';
import { addFolder, setDefaultFolder } from '../project-store.ts';
import { FollowupsService, PLAN_HAS_ITEM } from '../followups/service.ts';
import { askOfPlan } from '../followups/held-ops.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import { COMPLETE_ITEM, FollowupRuns } from '../followups/runs.ts';
import { ask, reviewed, rowOf, runFromBeforePlans, saved, type PlanDesk } from '../followups/plan-test-support.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectDispatcher } from '../connect/dispatcher.ts';
import { account, closeDesks, laptopWindow, type Desk } from '../connect/link/two-desks.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { realPushGit } from '../runtime/node-push.ts';
import { makeRepo } from '../test-repo.ts';
import { type Quiescent, until, whenQuiet, type Turn } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { NOBODY, type WhoDoesWhat } from '@kestrel/agent-contract';
import { archivesOnAccount } from '../arrange-elsewhere.ts';
import { archivedField } from '@kestrel/agent-contract/sidebar';
import { archivedOnAccountTold, restoredOnAccountTold } from '@kestrel/agent-contract/sidebar';
import { ARCHIVE_DECLINED, ARCHIVE_SESSION_KIND, archivedLine, restoredLine } from '@kestrel/navigation';
import { suggestionsIn } from '@kestrel/agent-contract/core';
import { designerText, REDRAW_TEXT } from '@kestrel/factories';
import { partElsewhereReportLine, RESTORED_NOTICE, workstreamRows } from '@kestrel/agent-contract/delegation';
import { scopeText, scopeView } from '@kestrel/agent-contract/delegation';
import { notYourStatus, unknownSession } from '@kestrel/agent-contract/delegation';
import { KEY_LINE_LEFT_OUT, NOTHING_TYPED, USER_SAID_END, USER_SAID_HEADING } from '@kestrel/agent-contract/sessions';

/** Every server and agent of the test: what `quiet` waits out. */
let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
afterEach(closeDesks);

/** What the account names the repository: a hosted address, which git sends to the bare `origin` on disk. */
const REMOTE = 'https://example.test/acme/shop.git';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A bare `origin` with one commit on `main`, and a clone of it for each desk that the account reads as one repository. */
function repos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-across-')));
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = (name: string) => {
    const dir = join(root, name);
    git(root, 'clone', '-q', origin, dir);
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    git(dir, 'config', 'commit.gpgsign', 'false');
    git(dir, 'remote', 'set-url', 'origin', REMOTE);
    git(dir, 'config', `url.${origin}.insteadOf`, REMOTE);
    return dir;
  };
  const laptop = clone('laptop');
  writeFileSync(join(laptop, 'a.txt'), 'one\n');
  git(laptop, 'add', '.');
  git(laptop, 'commit', '-q', '-m', 'first');
  git(laptop, 'push', '-q', 'origin', 'main');
  git(laptop, 'remote', 'set-head', 'origin', 'main');
  const mini = clone('mini');
  return { origin, laptop, mini };
}

/** Two desks of one account, each with its clone of Shop registered, the laptop reading the Mac mini's as the same project. */
async function world() {
  const a = await account({}, { projects: true });
  quiets.push(a.laptop.workspace, a.laptop.fake, a.mini.workspace, a.mini.fake);
  const r = repos();
  const shopHere = await a.laptop.runtime.registerProject(r.laptop, 'Shop');
  const shopThere = await a.mini.runtime.registerProject(r.mini, 'Shop');
  await a.mini.desk.held!.run();
  await a.laptop.desk.projects!.run();
  await quiet(async () => (await a.laptop.workspace.view()).projects.find((p) => p.id === shopHere.id)?.alsoOn?.some((m) => m.id === a.mini.id()) === true, 'the laptop reads the Mac mini\'s Shop as its own');
  return { ...a, r, shopHere, shopThere };
}

type World = Awaited<ReturnType<typeof world>>;

/** A session in the laptop's Shop, in Auto (no card), whose first turn runs `first`; it is started and settled. */
async function caller(w: World, first: (turn: Turn) => Promise<void>) {
  w.laptop.fake.script = async (turn) => {
    if (turn.n === 1) await first(turn);
  };
  const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
  await w.laptop.settle();
  return session;
}

const childThere = async (mini: Desk, id: string) => (await mini.workspace.state()).sessions.find((s) => s.id === id);

it.each([0, 1, 'startup failure'] as const)('reports a remote workflow outcome %s directly to the orchestrator even when its worker gives no final answer', async code => {
  const w = await world();
  await turnFactoriesOn(w.mini.runtime);
  if (code === 'startup failure') vi.spyOn(w.mini.runtime.delegation, 'startStage').mockRejectedValue(new Error('No execution path'));
  const factory = await w.mini.runtime.factories.create({ name: 'Shop', projects: ['example.test/acme/shop'] });
  await w.mini.runtime.workflows.save(null, {
    name: 'Inspect', start: 'wait', quiet: true,
    stages: {
      wait: { does: { gate: true }, prompt: 'Run?', to: [{ stage: 'check', when: 'Run' }] },
      check: code === 'startup failure'
        ? { does: { role: 'build' }, prompt: 'Run diagnostics.', retries: 0, to: [{ stage: 'end' }] }
        : { does: { command: `printf "Diagnostic result ${code}" > "$KESTREL_REPORT_FILE"; exit ${code}` }, retries: 0, to: [{ stage: 'end' }] },
    },
  }, factory.id);
  let started: ToolResult | undefined;
  w.mini.fake.script = async turn => {
    if (turn.n === 1) started = await turn.options.tools.workflowStart({ workflow: 'Inspect' });
  };
  const parent = await caller(w, async turn => {
    await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Start the check.', title: 'Inspect', machine: 'mac mini' }] });
  });
  await quiet(() => !!started, 'worker started its workflow');
  expect(started?.isError, started?.text).toBeFalsy();
  const run = (await w.mini.runtime.workflows.view()).runs[0]!;
  expect(run.state).toBe('waiting');
  w.laptop.runtime.recordOf(parent.id)!.handle = null;
  await w.mini.runtime.workflowRunner.control(run.id, { type: 'answer', stage: 'wait', to: 'check' });
  await quiet(async () => (await w.mini.runtime.workflows.view()).runs[0]!.state === (code ? 'stopped' : 'ended'), 'workflow settled');
  const reports = w.laptop.fake.turns.filter(t => t.text.includes(run.id));
  expect(reports).toHaveLength(1);
  expect(reports[0]!.text).toContain(code ? 'stopped' : 'finished');
  expect(reports[0]!.text).toContain(code === 'startup failure' ? 'No execution path' : `Diagnostic result ${code}`);
  expect(w.laptop.runtime.recordOf(parent.id)!.messages.filter(m => m.delegationReport?.markdown.includes(run.id))).toHaveLength(1);
});

it('in a run from before plans, chooses a remote followup worker and accepts explicit completion before that worker finishes', async () => {
  const w = await world();
  const lists = w.laptop.runtime.followups = new FollowupsService({ book: w.laptop.workspace.followups, workspace: w.laptop.workspace, runtime: w.laptop.runtime });
  lists.runs = w.laptop.runtime.followupRuns = new FollowupRuns(w.laptop.persistence, w.laptop.workspace, w.laptop.runtime, lists);
  const window = await laptopWindow(w.laptop, true, { followups: lists });
  const source = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'Plan verification' });
  await w.laptop.settle();
  const turn = w.laptop.runtime.recordOf(source.id)!.messages.find(message => message.author === 'you')!.id!;
  await w.laptop.runtime.updateFollowup(source, turn, () => ({
    title: 'Verify the release', items: [{ text: 'Check installer', checked: false, context: 'Use the signed build.' }, { text: 'Publish notes', checked: false }],
  }));
  const id = (await lists.view()).rows[0]!.id;
  // Asked from another device, the computer that would run the orchestrator goes by its name, not "This computer".
  const phone = new ConnectDispatcher({ workspace: w.laptop.workspace, runtime: w.laptop.runtime, deviceId: w.laptop.id(), here: 'MacBook Pro', send: () => undefined, keptOff: () => [], desk: { kindOf: () => 'phone' } });
  expect(await phone.answer('iphone', { op: 'followups.run', args: { id } })).toMatchObject({ ok: true, result: { computers: [{ id: null, name: 'MacBook Pro' }, { id: w.mini.id(), name: 'Mac mini' }] } });
  phone.close();
  await w.mini.runtime.remoteStarts.setAllowed(false);
  expect(await window.post('/api/followups/run', { id, machine: w.mini.id() })).toMatchObject({
    status: 409, body: { error: 'That computer can no longer take workers for this followup.' },
  });
  await w.mini.runtime.remoteStarts.setAllowed(true);
  const orchestrator = await runFromBeforePlans(w.laptop.persistence, w.laptop.runtime, lists, id, w.mini.id());
  expect(await window.post('/api/followups/run', { id, machine: null })).toMatchObject({ body: { sessionId: orchestrator } });
  const key = (await lists.view()).rows[0]!.items[0]!.launchKey;
  w.mini.fake.hold = true;
  const assigning = w.laptop.runtime.delegation.hostFor(orchestrator).delegate({ tasks: [
    { brief: key, title: 'Installer checks', machine: 'This computer' },
  ] });
  const card = () => w.laptop.runtime.overlay(orchestrator)?.messages.find(message => message.input?.tool === 'delegate')?.input;
  await until(() => !!card(), 'the orchestrator requests delegation approval');
  await w.laptop.runtime.answer(orchestrator, card()!.id, { optionId: 'allow' });
  expect((await assigning).text).toMatch(/Started 1 session/);
  const worker = (await lists.view()).rows[0]!.items[0]!.launchedSessionId!;
  await until(() => w.mini.fake.turns.length > 0, 'the remote worker starts');
  expect(w.mini.fake.turns.at(-1)?.text).toContain('Use the signed build.');
  expect((await w.laptop.workspace.state()).sessions.some(entry => entry.id === worker)).toBe(false);
  await w.mini.runtime.remoteStarts.setAllowed(false);
  expect(await window.post('/api/followups/run', { id })).toMatchObject({ body: { computers: [{ id: null }] } });
  expect(await window.post('/api/followups/run', { id, machine: null })).toMatchObject({ body: { sessionId: orchestrator } });
  expect((await lists.runs!.shouldConstrain(orchestrator))?.machine).toBeNull();
  const report = await w.mini.runtime.delegation.hostFor(worker).sendNote({ session: orchestrator, note: COMPLETE_ITEM });
  expect(report.isError, report.text).not.toBe(true);
  expect(w.mini.runtime.isRunning(worker)).toBe(true);
  const item = (await lists.view()).rows[0]!.items[0]!;
  expect(item).toMatchObject({ checked: true, agentCompletion: { title: 'Installer checks' } });
  await window.post('/api/followups/undo-completion', { id, token: item.agentCompletion!.token });
  expect((await lists.view()).rows[0]!.items[0]!.checked).toBe(false);
  w.mini.fake.turns.at(-1)?.done();
  lists.close();
});

it('runs a box of a followup’s plan on the computer chosen for it, whose session checks its items there, and starts what waits here', async () => {
  const w = await world();
  const [laptop, mini] = [w.laptop, w.mini].map((desk) => {
    const lists = (desk.runtime.followups = new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime }));
    lists.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, lists);
    return { ...desk, service: lists, runs: lists.runs };
  }) as [PlanDesk & Desk, PlanDesk & Desk];
  const id = await saved(laptop, ['Check installer', 'Publish notes'], w.shopHere.id);
  w.mini.runtime.knownModels = async () => ({ models: [{ id: '', label: 'Default' }, { id: 'model-b', label: 'Model B' }], fromSdk: true });
  const run = await reviewed(laptop, id, { tracks: [{ steps: [{ name: 'Installer', by: 'session', items: ['Check installer'] }, { name: 'Notes', by: 'session', items: ['Publish notes'] }] }] });
  const work = async (name: string) => {
    const { plan } = await rowOf(laptop, id);
    return plan!.work[Object.values(plan!.boxes).find((b) => b.name === name)!.id] ?? [];
  };
  const installer = Object.values((await rowOf(laptop, id)).plan!.boxes).find((b) => b.name === 'Installer')!.id;
  // Until the user chooses, the plan may use both computers.
  expect((await rowOf(laptop, id)).plan!.computers).toEqual([w.laptop.id(), w.mini.id()]);
  await ask(laptop, id, { do: 'box', box: installer, set: { machines: [w.mini.id()], agent: 'codex', model: 'model-b' } });
  // The Mac mini does not answer in time the first time, though it started the session.
  const attempt = w.laptop.runtime.held.attempt.bind(w.laptop.runtime.held);
  let late = 2;
  vi.spyOn(w.laptop.runtime.held, 'attempt').mockImplementation(async (op, args, to) => {
    const answer = await attempt(op, args, to);
    return op === 'session.start' && late-- > 0 ? { ok: false, reason: 'late', reached: false, late: true } as never : answer;
  });
  w.mini.fake.hold = true;
  const { plan } = await rowOf(laptop, id);
  await ask(laptop, id, { do: 'start', items: Object.keys(plan!.picks) });
  await until(async () => (await work('Installer'))[0]?.why === 'Mac mini has not answered yet.', 'the start nobody answered is kept');
  const [first] = await work('Installer');
  expect(first).toMatchObject({ state: 'starting', machine: w.mini.id() });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  await laptop.runs.engine.run();
  clock.mockRestore();
  expect(await work('Installer')).toMatchObject([{ id: first!.id, state: 'started' }]);
  await until(() => w.mini.fake.starts.length > 0, 'its session is at work there');
  expect(w.mini.fake.starts).toHaveLength(1);
  expect(w.mini.fake.starts[0]!.options.model).toBe('model-b');
  expect(await childThere(w.mini, first!.id)).toMatchObject({ agent: 'codex' });
  expect((await w.laptop.workspace.elsewhere()).children).toMatchObject([{ childId: first!.id, parentId: run }]);
  expect(await work('Notes')).toEqual([]);

  // The session there checks its item off; the laptop hears of it and starts what waited.
  for (const desk of [w.laptop, w.mini]) await desk.desk.followups!.run();
  const answer = await w.mini.fake.starts[0]!.options.tools.followupCheck({ followup: id, item: 0 });
  expect(answer.isError, answer.text).toBeFalsy();
  for (const desk of [w.mini, w.laptop]) await desk.desk.followups!.run();
  await until(async () => (await work('Notes'))[0]?.state === 'started', 'what waited is started');
  expect((await rowOf(laptop, id)).items[0]).toMatchObject({ checked: true, agentCompletion: { title: 'Installer' } });
  w.mini.fake.turns.at(-1)?.done();
  for (const desk of [laptop, mini]) desk.service.close();
});

it('brings the work of two computers together on one branch, asked from the computer that does not run the list', async () => {
  const w = await world();
  const [laptop, mini] = [w.laptop, w.mini].map((desk) => {
    const lists = (desk.runtime.followups = new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime }));
    lists.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, lists);
    return { ...desk, service: lists, runs: lists.runs };
  }) as [PlanDesk & Desk, PlanDesk & Desk];
  laptop.runtime.watchRequestAttention(new PullRequestStore(() => 0));
  // Here the user asks, before Kestrel does it by itself (followups/unasked.ts).
  await laptop.runs.unasked.close();
  const id = await saved(laptop, ['Schema', 'Notes'], w.shopHere.id);
  await reviewed(laptop, id, { tracks: ['Schema', 'Notes'].map((name) => ({ steps: [{ name, by: 'session', items: [name] }] })) });
  const boxes = Object.values((await rowOf(laptop, id)).plan!.boxes);
  const boxOf = (name: string) => boxes.find((b) => b.name === name)!.id;
  await ask(laptop, id, { do: 'box', box: boxOf('Notes'), set: { machines: [w.mini.id()] } });
  await ask(laptop, id, { do: 'box', box: boxOf('Schema'), set: { machines: [w.laptop.id()] } });
  const sync = async () => { for (const desk of [w.mini, w.laptop, w.mini]) await desk.desk.followups!.run(); };
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), `${file}\n`); git(cwd, 'add', '.'); git(cwd, 'commit', '-q', '-m', `feat: ${file}`); };
  const answers: string[] = [];
  let branch = '';
  laptop.fake.script = async (turn) => {
    const cwd = turn.options.directory;
    if (turn.text.startsWith('Bring the finished work')) {
      for (const part of JSON.parse(turn.text.split('\n').at(-1)!) as { branch: string; commit: string }[]) {
        if (part.branch === branch) git(cwd, 'fetch', '-q', 'origin', branch);
        git(cwd, 'merge', '-q', '--no-edit', part.commit);
      }
      answers.push((await turn.options.tools.followupCombine({ finished: { title: 'Release', checks: 'All pass.' } })).text);
    } else if (turn.text.includes('Item key')) commit(cwd, 'schema.txt');
  };
  mini.fake.script = (turn) => { if (turn.text.includes('Item key')) commit(turn.options.directory, 'notes.txt'); };
  await ask(laptop, id, { do: 'start', items: Object.keys((await rowOf(laptop, id)).plan!.picks) });
  const session = async (name: string) => (await rowOf(laptop, id)).plan!.work[boxOf(name)]?.find((x) => x.state === 'started')?.id;
  await until(async () => Boolean(await session('Schema')) && Boolean(await session('Notes')) && mini.fake.turns.length > 0, 'both are at work');
  await quiet(async () => (await childThere(w.mini, (await session('Notes'))!))?.state === 'done');
  branch = (await childThere(w.mini, (await session('Notes'))!))!.branch!;
  for (const item of [0, 1]) await laptop.service.saveManual(id, { item, checked: true });
  await sync();
  await until(async () => (await rowOf(mini, id))?.items.every((i) => i.checked) === true, 'the Mac mini has the list');
  await w.mini.desk.held!.run();
  await w.laptop.desk.replica!.run();
  const work = async () => Object.values((await rowOf(laptop, id)).plan!.combines ?? {});
  await quiet(async () => (await laptop.workspace.view()).archived.sessions.concat((await laptop.workspace.view()).sessions).some((s) => s.branch === branch && s.state === 'done'), 'the laptop knows it is done');
  await askOfPlan(mini.runtime.held, id, { do: 'combine', project: w.shopHere.id });
  await until(async () => (await work()).some((c) => c.state === 'offered'), 'it is offered');
  const [made] = await work();
  expect(made).toMatchObject({ by: 'user', left: [], parts: [{ items: [expect.any(String)] }, { branch, did: ['feat: notes.txt'] }] });
  expect(git(w.r.origin, 'rev-parse', branch)).toBe(made!.parts[1]!.sha);
  const at = (await laptop.workspace.state()).sessions.find((s) => s.id === made!.id)!.worktreePath!;
  expect(git(at, 'ls-files').split('\n')).toEqual(expect.arrayContaining(['notes.txt', 'schema.txt']));
  expect(answers).toEqual([expect.stringMatching(/card shown/i)]);
  for (const desk of [laptop, mini]) desk.service.close();
});

it.each(['as it was', 'a folder without git', 'gone'] as const)('brings work together on the computer that has it in git, when the run’s own folder has none and the default there is %s', async (there) => {
  const w = await world();
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-')));
  const { folders } = await addFolder(w.laptop.workspace, w.shopHere.id, plain);
  await setDefaultFolder(w.laptop.workspace, w.shopHere.id, folders.find((f) => !f.isGit)!.id);
  const [laptop, mini] = [w.laptop, w.mini].map((desk) => {
    const lists = (desk.runtime.followups = new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime }));
    lists.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, lists);
    return { ...desk, service: lists, runs: lists.runs };
  }) as [PlanDesk & Desk, PlanDesk & Desk];
  for (const desk of [laptop, mini]) desk.runtime.watchRequestAttention(new PullRequestStore(() => 0));
  // Here the user asks, before Kestrel does it by itself (followups/unasked.ts).
  await laptop.runs.unasked.close();
  const id = await saved(laptop, ['Schema', 'Notes'], w.shopHere.id);
  await reviewed(laptop, id, { tracks: ['Schema', 'Notes'].map((name) => ({ steps: [{ name, by: 'session', items: [name] }] })) });
  const boxes = Object.values((await rowOf(laptop, id)).plan!.boxes);
  const boxOf = (name: string) => boxes.find((b) => b.name === name)!.id;
  await ask(laptop, id, { do: 'box', box: boxOf('Notes'), set: { machines: [w.mini.id()] } });
  await ask(laptop, id, { do: 'box', box: boxOf('Schema'), set: { machines: [w.laptop.id()] } });
  const sync = async () => { for (const desk of [w.mini, w.laptop, w.mini]) await desk.desk.followups!.run(); };
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), `${file}\n`); git(cwd, 'add', '.'); git(cwd, 'commit', '-q', '-m', `feat: ${file}`); };
  const answers: string[] = [];
  let branch = '';
  mini.fake.script = async (turn) => {
    const cwd = turn.options.directory;
    if (turn.text.includes('Bring the finished work')) {
      for (const part of JSON.parse(turn.text.split('\n').find((l) => l.startsWith('[{"branch"'))!) as { commit: string }[]) git(cwd, 'merge', '-q', '--no-edit', part.commit);
      // The plan reaches it as any change of the account's does.
      await sync();
      answers.push((await turn.options.tools.followupCombine({ finished: { title: 'Release', checks: 'All pass.' } })).text);
    } else if (turn.text.includes('Item key')) commit(cwd, 'notes.txt');
  };
  await ask(laptop, id, { do: 'start', items: Object.keys((await rowOf(laptop, id)).plan!.picks) });
  const session = async (name: string) => (await rowOf(laptop, id)).plan!.work[boxOf(name)]?.find((x) => x.state === 'started')?.id;
  await until(async () => Boolean(await session('Schema')) && Boolean(await session('Notes')) && mini.fake.turns.length > 0, 'both are at work');
  await quiet(async () => (await childThere(w.mini, (await session('Notes'))!))?.state === 'done');
  branch = (await childThere(w.mini, (await session('Notes'))!))!.branch!;
  for (const item of [0, 1]) await laptop.service.saveManual(id, { item, checked: true });
  await sync();
  await until(async () => (await rowOf(mini, id))?.items.every((i) => i.checked) === true, 'the Mac mini has the list');
  await w.mini.desk.held!.run();
  await w.laptop.desk.replica!.run();
  const work = async () => Object.values((await rowOf(laptop, id)).plan!.combines ?? {});
  await quiet(async () => (await laptop.workspace.view()).archived.sessions.concat((await laptop.workspace.view()).sessions).some((s) => s.branch === branch && s.state === 'done'), 'the laptop knows it is done');
  const gitThere = (await w.mini.workspace.state()).projects.find((p) => p.id === w.shopThere.id)!.folders[0]!.id;
  if (there !== 'as it was') {
    const added = await addFolder(w.mini.workspace, w.shopThere.id, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-'))));
    await setDefaultFolder(w.mini.workspace, w.shopThere.id, added.folders.find((f) => !f.isGit)!.id);
  }
  if (there === 'gone') {
    const state = w.mini.workspace.state.bind(w.mini.workspace);
    vi.spyOn(w.mini.workspace, 'state').mockImplementation(async () => { const now = await state(); return { ...now, projects: now.projects.map((p) => ({ ...p, folders: p.folders.map((f) => ({ ...f, isGit: false })) })) }; });
  }
  const starts = vi.spyOn(w.mini.runtime, 'start');
  await askOfPlan(mini.runtime.held, id, { do: 'combine', project: w.shopHere.id });
  await until(async () => (await work()).some((c) => c.state !== 'starting'), 'its session is started');
  const [made] = await work();
  if (there === 'gone') {
    expect(made).toMatchObject({ state: 'blocked', why: expect.stringMatching(/no folder with git on/) });
    expect(await childThere(w.mini, made!.id)).toBeUndefined();
    for (const desk of [laptop, mini]) desk.service.close();
    return;
  }
  expect(made).toMatchObject({ machine: w.mini.id(), parts: [{ branch, did: ['feat: notes.txt'] }], left: [{ settled: true }] });
  await until(() => answers.length > 0, 'it is handed in');
  const combining = (await childThere(w.mini, made!.id))!;
  expect(combining.startedFolderId).toBe(gitThere);
  // From the base as that computer finds it in that folder.
  expect(starts.mock.calls.at(-1)![0]).toMatchObject({ id: made!.id, fromBase: true });
  expect(git(combining.worktreePath!, 'ls-files').split('\n')).toContain('notes.txt');
  // Handed in from its own worktree there.
  expect(answers).toEqual([expect.stringMatching(/card shown/i)]);
  for (const desk of [laptop, mini]) desk.service.close();
});

it.each(['asks the user something', 'has a worker with a pull request of its own'] as const)('pushes nothing from another computer when, while the branches are read, the run %s', async (what) => {
  const w = await world();
  const [laptop, mini] = [w.laptop, w.mini].map((desk) => {
    const lists = (desk.runtime.followups = new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime }));
    lists.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, lists);
    return { ...desk, service: lists, runs: lists.runs };
  }) as [PlanDesk & Desk, PlanDesk & Desk];
  laptop.runtime.watchRequestAttention(new PullRequestStore(() => 0));
  const id = await saved(laptop, ['Schema', 'Notes'], w.shopHere.id);
  await reviewed(laptop, id, { tracks: ['Schema', 'Notes'].map((name) => ({ steps: [{ name, by: 'session', items: [name] }] })) });
  const boxes = Object.values((await rowOf(laptop, id)).plan!.boxes);
  const boxOf = (name: string) => boxes.find((b) => b.name === name)!.id;
  await ask(laptop, id, { do: 'box', box: boxOf('Notes'), set: { machines: [w.mini.id()] } });
  await ask(laptop, id, { do: 'box', box: boxOf('Schema'), set: { machines: [w.laptop.id()] } });
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), `${file}\n`); git(cwd, 'add', '.'); git(cwd, 'commit', '-q', '-m', `feat: ${file}`); };
  laptop.fake.script = (turn) => { if (turn.text.includes('Item key')) commit(turn.options.directory, 'schema.txt'); };
  mini.fake.script = (turn) => { if (turn.text.includes('Item key')) commit(turn.options.directory, 'notes.txt'); };
  const session = async (name: string) => (await rowOf(laptop, id)).plan!.work[boxOf(name)]?.find((x) => x.state === 'started')?.id;
  let [isChanged, reads] = [false, 0];
  const pushes: string[] = [];
  const chance = laptop.runs.orchestrator.chanceLeft.bind(laptop.runs.orchestrator);
  vi.spyOn(laptop.runs.orchestrator, 'chanceLeft').mockImplementation(async (...args) => (what === 'asks the user something' && isChanged ? null : chance(...args)));
  const facts = laptop.runs.plans.facts.bind(laptop.runs.plans);
  vi.spyOn(laptop.runs.plans, 'facts').mockImplementation(async (row) => {
    const now = await facts(row);
    if (what === 'asks the user something' || !isChanged) return now;
    const own = await session('Notes');
    const request = { stage: 'open' as const, workflow: null, number: 7, title: null, url: null, line: null };
    return { ...now, sessionOf: (x) => { const known = now.sessionOf(x); return known?.has && x === own ? { ...known, has: { ...known.has, requests: [request] } } : known; } };
  });
  const attempt = laptop.runtime.held.attempt.bind(laptop.runtime.held);
  vi.spyOn(laptop.runtime.held, 'attempt').mockImplementation((async (op: 'session.branch', args: { sessionId: string; push?: boolean }, opts?: object) => {
    if (op === 'session.branch' && args.push) pushes.push(args.sessionId);
    const answer = await attempt(op, args, opts as never);
    if (op === 'session.branch' && ++reads === 2) isChanged = true;
    return answer;
  }) as never);
  await ask(laptop, id, { do: 'start', items: Object.keys((await rowOf(laptop, id)).plan!.picks) });
  await until(async () => Boolean(await session('Schema')) && Boolean(await session('Notes')) && mini.fake.turns.length > 0, 'both are at work');
  await quiet(async () => (await childThere(w.mini, (await session('Notes'))!))?.state === 'done');
  for (const item of [0, 1]) await laptop.service.saveManual(id, { item, checked: true });
  await w.mini.desk.held!.run();
  await w.laptop.desk.replica!.run();
  await until(() => isChanged, 'both branches were read');
  await quiet(() => true);
  expect(pushes).toEqual([]);
  const combines = Object.values((await rowOf(laptop, id)).plan!.combines ?? {});
  if (what === 'asks the user something') expect(combines).toEqual([]);
  else expect(combines).toMatchObject([{ by: 'kestrel', parts: [{ session: await session('Schema') }], left: [{ session: await session('Notes') }] }]);
  for (const desk of [laptop, mini]) desk.service.close();
});

it('holds an item started by hand from another computer on the one that runs the list, before any book is synced, and refuses it when that one is away', async () => {
  const w = await world();
  const [laptop, mini] = [w.laptop, w.mini].map((desk) => {
    const lists = (desk.runtime.followups = new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime }));
    lists.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, lists);
    return { ...desk, service: lists, runs: lists.runs };
  }) as [PlanDesk & Desk, PlanDesk & Desk];
  const id = await saved(laptop, ['Schema', 'Screen', 'Notes'], w.shopHere.id);
  const run = await reviewed(laptop, id, { tracks: [{ steps: ['Schema', 'Screen', 'Notes'].map((name) => ({ name, by: 'session', items: [name] })) }] });
  await ask(laptop, id, { do: 'computers', computers: [w.laptop.id()] });
  for (const desk of [w.laptop, w.mini]) await desk.desk.followups!.run();
  await until(async () => (await rowOf(mini, id))?.plan?.state === 'ready', 'the Mac mini has the plan');
  // Nothing written from here on reaches the other book.
  for (const desk of [w.laptop, w.mini]) await desk.desk.followups!.close();
  const items = (await rowOf(laptop, id)).items;
  const key = (text: string) => items.find((i) => i.text === text)!.key!;
  const children = async () => (await w.laptop.workspace.state()).links.filter((l) => l.parentId === run).length;
  const check = async (item: number) => {
    await laptop.service.saveManual(id, { item, checked: true });
    await laptop.runs.engine.run();
    await w.laptop.settle();
  };

  await ask(mini, id, { do: 'hold', item: key('Screen'), attempt: 'mine' });
  expect((await rowOf(mini, id)).plan!.byHand).toBeUndefined();
  await ask(laptop, id, { do: 'start', items: items.map((i) => i.key!) }).catch(() => ask(laptop, id, { do: 'start', items: [key('Schema'), key('Notes')] }));
  await laptop.runs.engine.run();
  await w.laptop.settle();
  expect(await children()).toBe(1);
  await check(0);
  // Screen is the Mac mini's now, and Notes waits for it.
  expect(await children()).toBe(1);
  await check(1);
  expect(await children()).toBe(2);
  // Notes has its session here now. The Mac mini has not heard of it, and is told so when it asks.
  const notes = (await rowOf(laptop, id)).items[2]!.launchedSessionId!;
  expect(notes).toBeTruthy();
  expect((await rowOf(mini, id)).items[2]!.launchedSessionId).toBeUndefined();
  await expect(ask(mini, id, { do: 'hold', item: key('Notes'), attempt: 'second' })).rejects.toThrow(PLAN_HAS_ITEM);
  expect((await rowOf(laptop, id)).plan!.byHand).not.toHaveProperty(key('Notes'));

  const port = w.mini.runtime.elsewhere!;
  w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
  await expect(ask(mini, id, { do: 'hold', item: key('Notes'), attempt: 'later' })).rejects.toThrow(Refused);
  for (const desk of [laptop, mini]) desk.service.close();
});

it.each([false, true])('runs a step there with the effort and speed chosen here, whatever that computer remembers (an older one: %s)', async (older) => {
  const w = await world();
  w.mini.runtime.knownModels = async () => ({ models: [{ id: '', label: 'Default' }, { id: 'model-b', label: 'Model B', efforts: ['low', 'high'], fast: true }], fromSdk: true });
  await w.mini.workspace.setUiState(JSON.stringify({ remembered: { agent: 'claude', byAgent: { claude: { model: '', effort: 'low', fast: true, permission: 'ask' } } } }));
  if (older) {
    const attempt = w.laptop.runtime.held.attempt.bind(w.laptop.runtime.held);
    vi.spyOn(w.laptop.runtime.held, 'attempt').mockImplementation(async (op, args, to) => {
      const field = op === 'session.start' ? ['effort', 'fast', 'modelPicked'].find((f) => f in args) : undefined;
      return field ? { ok: false, reached: true, reason: `session.start takes no ${field}.` } as never : attempt(op, args, to);
    });
  }
  const parent = await caller(w, async () => undefined);
  const start = vi.spyOn(w.mini.runtime, 'start');
  await w.laptop.runtime.delegation.startPlanned(parent.id, {
    id: '6f1c2a5e-7d43-4b8e-9a10-3c2d1e0f9a8b', title: 'Installer', brief: 'Check it.', project: w.shopHere, machine: { id: w.mini.id(), name: 'Mac mini' },
    agent: 'claude', picked: { model: 'model-b', effort: 'high', fast: false }, linked: async () => undefined, validate: async () => undefined,
  });
  const run = start.mock.calls[0]![0];
  expect(run).toMatchObject({ agent: 'claude', model: 'model-b', effort: older ? 'low' : 'high' });
  expect(run.fast === true).toBe(older);
});

it.each([false, true])('starts work that is to be from the base there, whatever its caller’s branch and that computer’s checkout hold (no git folder here: %s)', async (isPlainHere) => {
  const w = await world();
  if (isPlainHere) {
    const { folders } = await addFolder(w.laptop.workspace, w.shopHere.id, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-'))));
    await setDefaultFolder(w.laptop.workspace, w.shopHere.id, folders.find((f) => !f.isGit)!.id);
  }
  git(w.r.mini, 'checkout', '-q', '-b', 'other');
  git(w.r.mini, 'commit', '-q', '--allow-empty', '-m', 'wip there');
  await w.mini.runtime.startBase.remember(w.shopThere.id, 'current');
  const parent = await caller(w, async (turn) => { if (!isPlainHere) git(turn.options.directory, 'commit', '-q', '--allow-empty', '-m', 'wip here'); });
  const id = '6f1c2a5e-7d43-4b8e-9a10-3c2d1e0f9a8c';
  await w.laptop.runtime.delegation.startPlanned(parent.id, {
    id, title: 'Installer', brief: 'Check it.', project: (await w.laptop.workspace.view()).projects.find((p) => p.id === w.shopHere.id)!, machine: { id: w.mini.id(), name: 'Mac mini' },
    agent: 'claude', picked: { model: '', effort: '', fast: false }, fromBase: true, linked: async () => undefined, validate: async () => undefined,
  });
  await quiet(async () => (await childThere(w.mini, id))?.state === 'done', 'the work there ends');
  const { worktreePath, branch } = (await childThere(w.mini, id))!;
  expect(git(worktreePath!, 'log', '--format=%s')).toBe('first');
  expect(branch).not.toBe('main');
  // Nothing of the caller's travelled.
  expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
});

it.each([
  ['cannot be found', /gone could not be found/],
  ['was never fetched, with fetching off', /Run git fetch origin main:refs\/remotes\/origin\/main/],
] as const)('starts and pushes nothing on a computer whose base branch %s, though its checkout has work of its own', async (what, why) => {
  const w = await world();
  git(w.r.mini, 'commit', '-q', '--allow-empty', '-m', 'wip there');
  if (what === 'cannot be found') vi.spyOn(w.mini.runtime.gitDefaults, 'of').mockResolvedValue({ baseBranch: 'gone', remote: 'origin' });
  else {
    await w.mini.runtime.gitPrefs.setStartFromLatest(false);
    for (const ref of ['HEAD', 'main']) git(w.r.mini, 'update-ref', '--no-deref', '-d', `refs/remotes/origin/${ref}`);
  }
  // What a worker there would do, and its turn's report would push.
  w.mini.fake.script = (turn) => { git(turn.options.directory, 'commit', '-q', '--allow-empty', '-m', 'feat: work'); };
  const parent = await caller(w, async () => undefined);
  const id = '6f1c2a5e-7d43-4b8e-9a10-3c2d1e0f9a8e';
  const turns = w.mini.fake.turns.length;
  await w.laptop.runtime.delegation.startPlanned(parent.id, {
    id, title: 'Installer', brief: 'Check it.', project: w.shopHere, machine: { id: w.mini.id(), name: 'Mac mini' },
    agent: 'claude', picked: { model: '', effort: '', fast: false }, fromBase: true, linked: async () => undefined, validate: async () => undefined,
  });
  await quiet(async () => why.test((await childThere(w.mini, id))?.note ?? ''), 'it says why there');
  expect((await childThere(w.mini, id))!.worktreePath).toBeNull();
  expect(w.mini.fake.turns).toHaveLength(turns);
  expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
});

describe('delegate naming another computer', () => {
  it('wakes the caller for the child\'s report when its agent process went with a restart', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', machine: 'mac mini' }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    w.laptop.runtime.recordOf(parent.id)!.handle = null;
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    await w.laptop.settle();
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(1);
    expect(w.laptop.fake.resumes).toHaveLength(1);
  });

  it.each(['wake', 'record'] as const)('a "%s" report is stored with its session before it counts as delivered, and once however often it is sent', async (completion) => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', machine: 'mac mini', completion }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    const id = (await w.laptop.workspace.elsewhere()).children[0]!.childId;
    const desk = w.laptop.workspace;
    const told = async () => {
      const kept = (await desk.storedDetail(parent.id))!;
      return [...(kept.inbox ?? []), ...(kept.recordedReports ?? [])].filter((n) => JSON.stringify(n).includes('Your delegated session')).length;
    };
    const held = async () => (await w.mini.workspace.elsewhere()).outbox;
    // Starting: nothing wakes, so what is stored is what a stop here would leave.
    w.laptop.runtime.delegation.holdWakes();

    const update = desk.updateElsewhere.bind(desk);
    let refused = 0;
    desk.updateElsewhere = (change, session) => update(change, session && { ...session, detail: () => {
      refused += 1;
      throw new Error('disk full');
    } });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.emit({ type: 'message', id: 'said', text: 'Built.', delta: 'Built.', done: true });
    w.mini.fake.turns[0]!.done();
    await until(() => refused > 0, 'the laptop could not store it');
    await w.mini.runtime.elsewhereReports.settled();
    const report = (await held())[0]!;
    expect(report).toMatchObject({ fromId: id });
    expect((await desk.elsewhere()).delivered).toEqual([]);

    // Kept with its session but not marked delivered (as an earlier version could leave it): sent again, once there.
    await w.laptop.settle();
    expect(await told()).toBe(0);
    desk.updateElsewhere = async (_change, session) => {
      if (session) await desk.setDetail(session.id, {}, undefined, session.detail);
      throw new Error('disk full');
    };
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toHaveLength(1);

    desk.updateElsewhere = update;
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toEqual([]);
    expect(await told()).toBe(1);
    await w.laptop.runtime.delegation.releaseWakes();
    if (completion === 'record') await w.laptop.runtime.reply(parent.id, 'What came back?');
    await w.laptop.settle();
    expect(w.laptop.fake.turns.map((t) => t.text).join('\n').split('Your delegated session')).toHaveLength(2);
    expect(w.laptop.runtime.recordOf(parent.id)!.messages.filter((m) => m.delegationReport)).toHaveLength(1);
  });

  it('a report wakes nobody before the branch and commit it names are stored', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', role: 'build', machine: 'mac mini', worktree: 'own' }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    const child = w.mini.fake.turns[0]!;
    writeFileSync(join(child.options.directory, 'part.txt'), 'built\n');
    git(child.options.directory, 'add', '.');
    git(child.options.directory, 'commit', '-q', '-m', 'feat: the part');
    const head = git(child.options.directory, 'rev-parse', 'HEAD');
    const desk = w.laptop.workspace;
    const part = async () => (await desk.elsewhere()).children[0]!.part as { head?: string } | undefined;
    const partAtWake: string[] = [];
    w.laptop.fake.script = async () => void partAtWake.push(JSON.stringify(await part()));
    const update = desk.updateElsewhere.bind(desk);
    let writing = false;
    let write = () => undefined as void;
    const held = new Promise<void>((resolve) => { write = resolve; });
    desk.updateElsewhere = async (change, session) => {
      if (session) {
        writing = true;
        await held;
      }
      return update(change, session);
    };
    w.mini.fake.hold = false;
    child.done();
    await until(() => writing, 'the report is being written');
    // Whatever else looks at it meanwhile finds nothing to wake it for.
    const turns = w.laptop.fake.turns.length;
    await w.laptop.runtime.delegation.wakeIfIdle(parent.id);
    await w.laptop.runtime.keepFeedback(parent.id, 'other', 'Known for later.', false);
    expect(JSON.stringify(await part())).not.toContain(head);
    expect(w.laptop.fake.turns).toHaveLength(turns);
    // That stored the session's record without it: Kestrel starting now would wake nobody for a branch it does not know.
    const stored = (await desk.storedDetail(parent.id))!;
    expect(stored.recordedReports).toEqual(['Known for later.']);
    expect(stored.inbox).toEqual([]);
    expect(await desk.wakesOwed()).toEqual([]);
    write();
    await until(() => partAtWake.length > 0, 'the caller is woken');
    expect(partAtWake[0]).toContain(head);
  });

  it('commits and pushes the caller\'s work, starts the child there at that commit, and its report comes back with its branch', async () => {
    const w = await world();
    // The child's turn there: it commits its results and says how it went.
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'results.txt'), 'all green\n');
      git(turn.options.directory, 'add', '.');
      git(turn.options.directory, 'commit', '-q', '-m', 'test: record the results');
      turn.emit({ type: 'message', id: 'r1', text: 'All 412 tests pass.', delta: 'All 412 tests pass.', done: true });
    };
    let answer = '';
    const session = await caller(w, async (turn) => {
      // Work the caller has not committed: Kestrel commits it before the push.
      writeFileSync(join(turn.options.directory, 'feature.txt'), 'half done\n');
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the full test suite.', title: 'Run the suite', machine: 'mac mini' }] })).text;
    });
    expect(answer).toMatch(/^Started 1 session; you are their orchestrator\./);
    expect(answer).toMatch(/One runs on another computer \(Mac mini\)/);
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on: string; from: string; started: boolean }[];
    expect(result).toMatchObject({ on: 'Mac mini', started: true, title: 'Run the suite' });

    // The caller's branch is on origin with its changed file, at the commit the child was given.
    const here = (await w.laptop.workspace.state()).sessions.find((s) => s.id === session.id)!;
    const pushed = git(w.r.origin, 'rev-parse', `refs/heads/${here.branch}`);
    expect(result!.from).toBe(`${here.branch} @ ${pushed.slice(0, 7)}`);
    expect(git(w.r.origin, 'show', `${pushed}:feature.txt`)).toBe('half done');
    expect(git(w.r.origin, 'log', '-1', '--format=%s', pushed)).toBe(`chore: work so far, before "Run the suite" runs on Mac mini`);
    // Pushed, never forced, never the base: main is where it was.
    expect(git(w.r.origin, 'rev-parse', 'refs/heads/main')).not.toBe(pushed);

    // There: a session under that id, a child of the caller, its worktree cut from that commit.
    await quiet(async () => (await childThere(w.mini, result!.id)) !== undefined, 'the child starts on the Mac mini');
    await w.mini.settle();
    const child = (await childThere(w.mini, result!.id))!;
    const first = w.mini.fake.turns[0]!;
    expect(first.text).toMatch(new RegExp(`^\\[Kestrel\\] You start from \`${here.branch}\` at ${pushed.slice(0, 7)}, which "${session.title}" on MacBook Pro pushed`));
    expect(first.text).toMatch(/Run the full test suite\.$/);
    expect(readFileSync(join(first.options.directory, 'feature.txt'), 'utf8')).toBe('half done\n');
    const links = (await w.mini.workspace.state()).links;
    expect(links.find((l) => l.childId === child.id)).toMatchObject({ parentId: session.id, kind: 'delegate' });
    expect(first.options.permission).toBe('auto');
    expect(first.options.outsideInherit?.allows()).toBe(true);
    await w.mini.runtime.sandboxAllow.setInherit(false);
    expect(first.options.outsideInherit?.allows()).toBe(false);
    expect(first.options.outsideInherit?.offerable()).toBe(true);

    // Its turn ended: its branch is on origin, and the caller hears it as a local child's report, once.
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    const report = w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text;
    const childHead = git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    expect(git(w.r.origin, 'show', `${childHead}:results.txt`)).toBe('all green');
    expect(report).toContain(`[Kestrel] Your delegated session "${child.title}" (${child.id}) in Shop finished. Its last message: All 412 tests pass.`);
    expect(report).toContain(`Its commits are on \`${child.branch}\` at ${childHead.slice(0, 7)} on \`origin\``);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    const cards = w.laptop.runtime.recordOf(session.id)!.messages.filter((m) => m.delegationReport);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.delegationReport).toEqual({ sessionId: child.id, title: 'Run the suite', markdown: 'All 412 tests pass.' });
    expect(cards[0]?.text).toContain(`Its commits are on \`${child.branch}\` at ${childHead.slice(0, 7)} on \`origin\``);

    // session_status reads it from its head here.
    const status = await w.laptop.runtime.delegation.hostFor(session.id).sessionStatus({});
    expect(JSON.parse(status.text)).toContainEqual(expect.objectContaining({ id: child.id, runsOn: 'Mac mini' }));
  });

  it('a child there starts with the caller\'s tags, and that computer takes them', async () => {
    const w = await world();
    let id = '';
    await caller(w, async (turn) => {
      const [top] = (await w.laptop.workspace.state()).sessions;
      await w.laptop.workspace.tagSession(top!.id, 'PROJ-482');
      const { text } = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'mac mini' }] });
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await quiet(async () => (await childThere(w.mini, id)) !== undefined, 'the child starts on the Mac mini');
    expect((await w.laptop.workspace.view()).sessions.find((s) => s.id === id)?.tags).toEqual(['PROJ-482']);
    for (const desk of [w.laptop.desk, w.mini.desk]) {
      await desk.arrangement!.run();
      await desk.arrangement!.settled();
    }
    expect((await childThere(w.mini, id))?.tags).toEqual(['PROJ-482']);
  });

  it.each([
    { reason: 'the sender disables inheritance', permission: 'auto', inherit: false },
    { reason: 'the caller is in Manual', permission: 'ask', inherit: true },
  ] as const)('omits command inheritance when $reason', async ({ permission, inherit }) => {
    const w = await world();
    const sent = vi.spyOn(w.laptop.runtime.elsewhere!, 'ask');
    await w.laptop.runtime.sandboxAllow.setInherit(inherit);
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'Mac mini' }] });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission });
    if (permission === 'ask') {
      const card = () => w.laptop.runtime.overlay(parent.id)?.messages.find((m) => m.input?.tool === 'delegate')?.input;
      await until(() => !!card(), 'the Manual caller asks to delegate');
      await w.laptop.runtime.answer(parent.id, card()!.id, { optionId: 'allow' });
    }
    await until(() => w.mini.fake.starts.length === 1, 'the child starts on the Mac mini');
    const link = sent.mock.calls.find(([, op]) => op === 'session.start')?.[2].link;
    expect(link).toMatchObject({ parentId: parent.id });
    expect(link).not.toHaveProperty('inheritsCommands');
    const options = w.mini.fake.starts[0]!.options;
    expect(options.permission).toBe(permission);
    expect(options.outsideInherit?.allows()).toBe(false);
  });

  it('honors the preset picked on an Ask me first card on the destination', async () => {
    const w = await world();
    const who: WhoDoesWhat = {
      ...NOBODY,
      presets: [
        { id: 'configured', name: 'Configured', agent: 'claude', model: 'sonnet', effort: '', fast: false },
        { id: 'chosen', name: 'Chosen', agent: 'claude', model: 'haiku', effort: '', fast: false },
      ],
      roles: { ...NOBODY.roles, build: 'configured' },
      modes: { design: 'auto', build: 'ask', review: 'auto' },
    };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    let result: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) result = await turn.options.tools.delegate({
        tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'Mac mini', role: 'build' }],
      });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    const card = () => w.laptop.runtime.overlay(parent.id)?.messages.find((message) => message.input?.tool === 'delegate')?.input;
    await until(() => card() !== undefined, 'the delegation choice');
    expect(w.mini.fake.starts).toHaveLength(0);
    await w.laptop.runtime.answer(parent.id, card()!.id, { optionId: 'model-chosen' });
    await until(() => result !== undefined, 'the delegation result');
    expect(result?.text).toMatch(/^Started 1 session/);
    await until(() => w.mini.fake.starts.length === 1, 'the child uses the selected preset');
    expect(w.mini.fake.starts[0]!.options.model).toBe('haiku');
  });

  it('a role the user added goes there by id and runs on its kind\'s presets; a computer without the role yet refuses with the reason', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'building', name: 'Building', agent: 'claude', model: 'sonnet', effort: '', fast: false }], roles: { ...NOBODY.roles, build: 'building' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    // Added roles apply only with Factories on (Settings → Experimental); each desk is switched on here without the sync.
    await turnFactoriesOn(w.laptop.runtime);
    await turnFactoriesOn(w.mini.runtime);
    // The roles are the account's (agents-sync.ts); both computers hold the same one here without the sync.
    const addRole = (desk: Desk) => desk.workspace.agents.change((b, now) => ({ book: bookWithRole(b, 'r-checkout', { name: 'Checkout fixes', kind: 'build', about: '' }, now), answer: undefined }));
    await addRole(w.laptop);
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', role: 'Checkout fixes', machine: 'mac mini' }] })).text;
    });
    expect(answer).toContain('Mac mini may not have the account\'s roles yet');
    expect(w.mini.fake.starts).toHaveLength(0);

    await addRole(w.mini);
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', role: 'Checkout fixes', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(() => w.mini.fake.starts.length === 1, 'the part starts on the Mac mini');
    expect(w.mini.fake.starts[0]!.options.model).toBe('sonnet');
  });

  it('a Design part there is run by the agent of the account\'s book that fills Design, and records it as ranBy', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'drawing', name: 'Drawing', agent: 'claude', model: 'opus', effort: '', fast: false }], roles: { ...NOBODY.roles, design: 'drawing' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    await turnFactoriesOn(w.laptop.runtime);
    await turnFactoriesOn(w.mini.runtime);
    const { id: factory } = await w.mini.runtime.factories.create({ name: 'Shop', projects: ['example.test/acme/shop'] });
    const { id: agentId } = await w.mini.runtime.agentBook.create({ def: { name: 'Shop Design', role: 'design', scope: 'all', runner: { preset: 'Drawing' }, fallbacks: [], servers: [], done: '', run: null }, text: 'Draw first.' });
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(async () => (await childThere(w.mini, result!.id))?.ranBy?.id === agentId, 'the Mac mini records the agent that ran the part');
    expect((await childThere(w.mini, result!.id))!.ranBy).toEqual({ id: agentId, version: 1, factory });
    expect(w.mini.fake.starts.at(-1)!.options.model).toBe('opus');
  });

  it('a role part that runs on another agent there is reported and listed as that agent, not the caller\'s', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'drawing', name: 'Drawing', agent: 'codex', model: 'x', effort: '', fast: false }], roles: { ...NOBODY.roles, design: 'drawing' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean; agent?: string }[];
    expect(result).toMatchObject({ started: true, agent: 'codex' });
    expect((await childThere(w.mini, result!.id))!.agent).toBe('codex');
    expect((await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)).toMatchObject({ agent: 'codex' });
  });

  it('a Design part there is told how to do Design work, after where it starts and before its brief', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(() => w.mini.fake.turns.length === 1, 'the design part starts on the Mac mini');
    const first = w.mini.fake.turns[0]!.text;
    expect(first).toMatch(/^\[Kestrel\] You start from /);
    expect(first.split(designerText()).length - 1).toBe(1);
    // The caller's first message was not typed by the user ('go', started by the test as Kestrel would): it says so.
    expect(first.endsWith(`\n\n${designerText()}\n\n${USER_SAID_HEADING}\n${NOTHING_TYPED}\n\nRedraw the checkout page.`)).toBe(true);
  });

  it('a large Design pass there (24 screenshots, past one message’s file limit) comes back with every picture on its card', async () => {
    const w = await world();
    const names = Array.from({ length: 12 }, (_, i) => [`screen-${i}-light.png`, `screen-${i}-dark.png`]).flat();
    w.mini.fake.script = async (turn) => {
      for (const name of names) {
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, name.length]));
        await turn.options.tools.sendFile({ path: name });
      }
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw every screen.', title: 'All screens', role: 'design', machine: 'mac mini' }] });
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the caller hears back');
    const card = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).find((c) => c.kind === 'design')!;
    const shots = card.payload.shots as { name: string; kind: string; ref: string }[];
    expect(shots.map((x) => x.name)).toEqual(names);
    expect(shots.every((x) => x.kind === 'attachment' && w.laptop.runtime.attachments.file(session.id, x.ref) !== null)).toBe(true);
    expect(card.payload.shotsLeft).toBeUndefined();
  });

  it('a design card that could not be kept here leaves its report with the sender, which sends it again; the card is raised once', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout.', title: 'Checkout', role: 'design', machine: 'mac mini' }] });
    };
    const designs = w.laptop.runtime.designs;
    const real = designs.received.bind(designs);
    let diskFull = true;
    let refused = false;
    designs.received = async (...args) => {
      if (diskFull) {
        refused = true;
        throw new Error('the disk was full');
      }
      return real(...args);
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => refused, 'a delivery attempt is refused');
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.length === 1, 'the report is still held there');
    expect(texts.some((t) => t.includes('Your delegated session'))).toBe(false);
    diskFull = false;
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the report arrives on the next try');
    expect(suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(0);
  });

  it('a design whose report could not be stored after its card was raised is told whole on the next try, pictures and all', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const desk = w.laptop.workspace;
    const update = desk.updateElsewhere.bind(desk);
    let refused = 0;
    const raised = vi.spyOn(w.laptop.runtime.designs, 'received');
    desk.updateElsewhere = async (change, session) => {
      if (refused === 0 && session) {
        refused += 1;
        throw new Error('disk full');
      }
      return update(change, session);
    };
    const session = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout.', title: 'Checkout', role: 'design', machine: 'mac mini' }] });
    });
    await until(() => refused > 0, 'the report is refused once');
    await w.mini.runtime.elsewhereReports.settled();
    await w.mini.runtime.elsewhereReports.flush();
    await w.laptop.settle();
    const told = w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'));
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('The user is being shown them on a card');
    // Its design was taken once: nothing is raised, or passed further up, a second time.
    expect(raised).toHaveBeenCalledTimes(1);
    expect(suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(1);
  });

  it('a Design part there: its screenshots come back with its report, its card is raised here about it, and the caller looks at its copies', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      for (const name of ['checkout-light.png', 'checkout-dark.png']) {
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, name.length]));
        await turn.options.tools.sendFile({ path: name });
      }
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    let answer = '';
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the caller hears back');
    const [started] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string }[];
    const cards = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design');
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card).toMatchObject({ about: started!.id, state: 'open', payload: expect.objectContaining({ machine: 'Mac mini', starterId: session.id, designerId: started!.id }) });
    // The screenshots were carried here as pictures, into the caller's own attachments: the card shows them by reference.
    const shots = card.payload.shots as { name: string; kind: string; sessionId: string; ref: string }[];
    expect(shots.map((x) => [x.name, x.kind, x.sessionId])).toEqual([['checkout-light.png', 'attachment', session.id], ['checkout-dark.png', 'attachment', session.id]]);
    const light = w.laptop.runtime.attachments.file(session.id, shots[0]!.ref)!;
    expect(readFileSync(light.path)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 'checkout-light.png'.length]));
    // The caller is told to look at those copies, and where the card is.
    const report = texts.find((t) => t.includes('Your delegated session'))!;
    expect(report).toContain(`Look at what it drew before you go on: ${light.path}, `);
    expect(report).toContain(`The user is being shown them on a card in “${(await w.laptop.workspace.state()).sessions.find((x) => x.id === session.id)!.title}”.`);
    // The Mac mini raised none of its own.
    expect(suggestionsIn(w.mini.runtime.overlay(started!.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(0);
    // Its Build part waits for the user here.
    expect(await w.laptop.runtime.designs.refusal(session.id, 'build')).toContain('A design is waiting for the user');

    // Sent back here: the note reaches the designer there verbatim, after Kestrel's sentence, and its new pass comes back as a new card.
    await w.laptop.runtime.suggestions.answer(session.id, card.id, 'return', undefined, undefined, 'Calmer, like a receipt.');
    await until(() => w.mini.fake.turns.length === 2, 'the designer there redraws');
    expect(w.mini.fake.turns[1]!.text).toBe(`${REDRAW_TEXT}\n\nCalmer, like a receipt.`);
    await until(() => suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design').length === 2, 'the second pass’s card');

    const revised = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).find((c) => c.kind === 'design' && c.state === 'open')!;
    await w.laptop.runtime.suggestions.answer(session.id, revised.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    expect(await w.laptop.runtime.designs.refusal(session.id, 'build')).toBeNull();
    await until(() => texts.some((text) => text.includes('answered “Looks right”: build on it.')), 'the starter hears the approval');
    expect(w.mini.fake.turns).toHaveLength(2);
    expect(w.mini.runtime.recordOf(started!.id)!.queue.items).toEqual([]);
  });

  it('wakes the remote orchestrator for Build when its design is approved on the laptop', async () => {
    const w = await world();
    const builds: ToolResult[] = [];
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      } else if (turn.text.endsWith('Draw the checkout')) {
        const name = 'checkout-light.png';
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: name });
      } else if (turn.text.includes('answered “Looks right”: build on it.')) {
        builds.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the checkout', role: 'build' }] }));
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    expect(card()!.payload.starterId).not.toBe(root.id);
    const refused = await w.laptop.runtime.elsewhere!.ask(w.mini.id(), 'design.approved', {
      sessionId: card()!.payload.starterId, designerId: root.id, title: 'Unrelated design', finalPass: false,
    });
    expect(refused).toMatchObject({ ok: false, reason: 'That session did not delegate this design.' });
    expect(w.mini.fake.turns.some((turn) => turn.text.includes('Unrelated design'))).toBe(false);
    // Approved with a comment: it goes with the approval to the orchestrator over there, never to the designer, beside its
    // screen's name (a designer on another computer may be a workflow stage, whose next stage reads it that way).
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'screen', undefined, undefined, JSON.stringify({ approve: 'checkout', comments: ['A bigger total.'] }));
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    await until(() => builds.length === 1, 'the remote orchestrator starts Build');
    expect(w.mini.fake.turns.find((turn) => turn.text.includes('answered “Looks right”: build on it.'))!.text).toContain('They approved it with these comments, in their own words, for the build (the designer was not asked to redraw for them):\n- “checkout”: A bigger total.');
    expect(w.mini.fake.turns.filter((turn) => turn.text.includes('A bigger total.'))).toHaveLength(1);
    expect(builds[0]!.text).toMatch(/^Started 1 session/);
    expect(w.mini.runtime.recordOf(card()!.about!)!.queue.items).toEqual([]);
  });

  it('tells an orchestrator on another computer what the user sent its design back with, and only the session that started it', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      else if (turn.text.endsWith('Draw the checkout')) {
        writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    expect(await w.laptop.runtime.elsewhere!.ask(w.mini.id(), 'session.report', { reportId: 'stranger', fromId: root.id, toId: card()!.payload.starterId as string, as: 'feedback', text: 'Unrelated.' }))
      .toMatchObject({ ok: false, reason: 'That session did not start the session this feedback is about.' });
    const known = async () => (await w.laptop.workspace.view()).sessions.map((x) => x.id);
    await quiet(async () => (await known()).includes(card()!.about!) && (await known()).includes(card()!.payload.starterId as string), 'the laptop reads their heads');
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'return', undefined, undefined, 'Calmer, like a receipt.');
    await until(() => w.mini.fake.turns.some((t) => t.text.includes('It is, as it was sent:\nCalmer, like a receipt.')), 'the orchestrator there hears the note');
    expect(card()!.line).toBe('Sent back with your note: the designer is redrawing it');
  });

  describe('a design sent back to a designer on another computer', () => {
    /** The laptop's design card, drawn on the Mac mini; `ask` stands between the two for the send-back alone. */
    async function drawnThere(ask: (n: number, args: Record<string, unknown>, opts: { timeoutMs?: number } | undefined, real: () => Promise<RemoteAnswer>) => Promise<RemoteAnswer>) {
      const w = await world();
      w.mini.fake.script = async (turn) => {
        if (!turn.text.endsWith('Draw the checkout')) return;
        writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      };
      const root = await caller(w, async (turn) => {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design', machine: 'Mac mini' }] });
      });
      const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design')!;
      await until(() => !!card(), 'the laptop gets the design review');
      const port = w.laptop.runtime.elsewhere!;
      let n = 0;
      w.laptop.runtime.useElsewhere({ ...port, ask: (machine, op, args, opts) => (op === 'session.reply' ? ask(++n, args, opts, () => port.ask(machine, op, args, opts)) : port.ask(machine, op, args, opts)) });
      const sendBack = () => w.laptop.runtime.suggestions.answer(root.id, card().id, 'return', undefined, undefined, 'Calmer, like a receipt.');
      const redraws = () => w.mini.fake.turns.filter((t) => t.text.includes('Calmer, like a receipt.')).length;
      return { card, sendBack, redraws, asked: () => n };
    }
    const LATE: RemoteAnswer = { ok: false, reached: false, late: true, reason: 'That computer did not answer in time.' };

    it('is given longer than a call\'s own wait, and a late answer is asked again without the designer getting it twice', async () => {
      const waits: (number | undefined)[] = [];
      const d = await drawnThere(async (n, _args, opts, real) => {
        waits.push(opts?.timeoutMs);
        const answer = await real();
        return n === 1 ? LATE : answer;
      });
      await d.sendBack();
      expect(d.card()).toMatchObject({ state: 'answered', line: 'Sent back with your note: the designer is redrawing it' });
      expect(waits).toEqual([30_000, 30_000]);
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('never answered: the card stays open and says so, and sending it again reaches the designer once', async () => {
      const d = await drawnThere(async (n, _args, _opts, real) => {
        const answer = await real();
        return n <= 2 ? LATE : answer;
      });
      await expect(d.sendBack()).rejects.toThrow('Mac mini did not answer in time, so the note may or may not have arrived. Send the same note again: if it did arrive, the designer does not get it twice.');
      expect(d.card().state).toBe('open');
      await d.sendBack();
      expect(d.card().state).toBe('answered');
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('a computer that goes away before the second ask is not said to have been sent nothing', async () => {
      const d = await drawnThere(async (n, _args, _opts, real) => {
        if (n === 2) return { ok: false, reached: false, notSent: true, reason: 'That computer is not connected.' };
        const answer = await real();
        return n === 1 ? LATE : answer;
      });
      await expect(d.sendBack()).rejects.toThrow('the note may or may not have arrived. Send the same note again');
      await d.sendBack();
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('a computer that is away is not asked twice, and an older one is asked once without the id', async () => {
      const gone = await drawnThere(async () => ({ ok: false, reached: false, notSent: true, reason: 'That computer is not connected.' }));
      await expect(gone.sendBack()).rejects.toThrow('so nothing was sent.');
      expect(gone.asked()).toBe(1);
      const older = await drawnThere(async (_n, args, _opts, real) => {
        if (args.relayId) return { ok: false, reached: true, reason: 'session.reply takes no relayId.' };
        await real();
        return LATE;
      });
      await expect(older.sendBack()).rejects.toThrow('Look at the designer’s session before you send it again.');
      expect(older.asked()).toBe(2);
    });
  });

  it('an older computer that refuses the approval\'s comments still gets the approval, and the card\'s line says the comments did not go', async () => {
    const w = await world();
    const builds: ToolResult[] = [];
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      } else if (turn.text.endsWith('Draw the checkout')) {
        const name = 'checkout-light.png';
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: name });
      } else if (turn.text.includes('answered “Looks right”: build on it.')) {
        builds.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the checkout', role: 'build' }] }));
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    // The Mac mini runs a Kestrel from before approval comments: its operation list refuses the field, as an older one does.
    const port = w.laptop.runtime.elsewhere!;
    const ask = port.ask.bind(port);
    const sent: Record<string, unknown>[] = [];
    port.ask = (async (machine: string, op: string, args: Record<string, unknown>, opts?: { timeoutMs?: number }) => {
      if (op === 'design.approved') {
        sent.push(args);
        if ('comments' in args) return { ok: false, reached: true, reason: 'design.approved takes no comments.' };
      }
      return ask(machine, op as never, args as never, opts);
    }) as typeof port.ask;
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'screen', undefined, undefined, JSON.stringify({ approve: 'checkout', comments: ['A bigger total.'] }));
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    await until(() => builds.length === 1, 'the remote orchestrator starts Build');
    // Sent once with the comments, refused, then again without them: the approval is not lost for its comments.
    expect(sent.map((a) => 'comments' in a)).toEqual([true, false]);
    expect(w.mini.fake.turns.some((turn) => turn.text.includes('A bigger total.'))).toBe(false);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve' });
    expect(card()!.line).toContain('Your comments did not go with it: Mac mini runs an older Kestrel.');
  });

  it('a Design part there gets the user\'s own words and their picture, a line that looks like a key left out before it went', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const key = 'ghp_' + 'a1B2'.repeat(9);
    const typed = `Make checkout feel like a receipt.\ntoken ${key}\nNothing loud.`;
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] });
    };
    const draft = { draftId: 'said-draft', ids: [w.laptop.runtime.attachments.saveDraft('said-draft', { name: 'receipt.png' }, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])).id] };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: typed, permission: 'auto', byUser: true, draft });
    await w.laptop.settle();
    await until(() => w.mini.fake.turns.length === 1, 'the design part starts on the Mac mini');
    const first = w.mini.fake.turns[0]!;
    expect(first.text).toContain(`${USER_SAID_HEADING}\n`);
    expect(first.text).toContain(`Make checkout feel like a receipt.\n${KEY_LINE_LEFT_OUT}\nNothing loud.`);
    expect(first.text).not.toContain(key);
    expect(first.text.endsWith(`${USER_SAID_END}\n\nRedraw the checkout page.`)).toBe(true);
    // Its picture went along in the sealed frames and is attached to its first message there.
    expect(first.attachments.map((a) => [a.name, a.kind])).toEqual([['receipt.png', 'image']]);
    const childId = (await w.mini.workspace.state()).sessions.find((s) => s.id !== session.id)!.id;
    expect(first.attachments[0]!.file.startsWith(w.mini.runtime.attachments.sessionDir(childId))).toBe(true);
    // Recorded there for a part it starts in turn; on the computer it was typed on, nothing was left out.
    expect(w.mini.runtime.recordOf(childId)!.userSaid!.messages[0]!.images).toHaveLength(1);
    expect(w.laptop.runtime.recordOf(session.id)!.messages[0]!.text).toContain(key);
  });

  it('a child there whose computer has something archived is still its parent\'s child: its head says so and its report comes back', async () => {
    const w = await world();
    // Anything archived on the Mac mini: its state then keeps only the links between sessions it shows.
    const old = await w.mini.runtime.registerProject(makeRepo(), 'Old');
    await w.mini.workspace.setArchived('project', old.id, true);
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'r1', text: 'The simulator would not start.', delta: 'The simulator would not start.', done: true });
    };
    let id = '';
    const session = await caller(w, async (turn) => {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the simulator tests.', title: 'Simulator tests', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(async () => (await childThere(w.mini, id)) !== undefined, 'the child starts on the Mac mini');
    await w.mini.settle();
    expect((await w.mini.workspace.state()).links.find((l) => l.childId === id)).toMatchObject({ parentId: session.id, kind: 'delegate' });
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    expect(w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text).toContain('Its last message: The simulator would not start.');
    // Its published head carries the link, so the laptop draws it under its caller.
    await w.mini.desk.held!.run();
    await until(async () => (await w.laptop.workspace.view()).links.some((l) => l.childId === id && l.parentId === session.id), 'the laptop reads the child\'s link from its head');
  });

  it('lists which computers have each project, and whether they take work', async () => {
    const w = await world();
    let listed: unknown[] = [];
    await caller(w, async (turn) => {
      listed = await turn.options.tools.listProjects();
    });
    expect(listed).toContainEqual(expect.objectContaining({ name: 'Shop', computers: [expect.objectContaining({ computer: 'Mac mini', has: 'yes' })] }));
  });

  it('feedback on a child\'s findings waits for its parent\'s computer, is asked for again until stored there, and is kept once, for an archived parent too', async () => {
    const w = await world();
    w.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `m${turn.n}`, text: 'Checked.', delta: '', done: true });
    let id = '';
    const parent = await caller(w, async (turn) => {
      if (turn.n > 1) return;
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Check it.', title: 'Check', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the parent hears the child finished');
    await w.laptop.settle();
    const finding = { id: 'f1', brief: 'Divides by zero.', priority: 'high' as const, blocking: true, refs: [], question: 'Can it be empty?' };
    w.mini.runtime.showCard(id, { type: 'card', id: 'round', roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings: [finding] } as never });
    const held = async () => (await w.mini.workspace.elsewhere()).outbox.filter((r) => r.as === 'feedback');
    const kept = async () => ((await w.laptop.workspace.storedDetail(parent.id))?.recordedReports ?? []).filter((t) => t.includes('Only on a first visit.'));

    // The parent's computer is asleep: written down here before the answer is done.
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    await w.mini.runtime.findingActions.act(id, 'round', 'f1', 'answer', 'Only on a first visit.');
    expect(await held()).toHaveLength(1);
    const report = (await held())[0]!;
    await w.mini.runtime.elsewhereReports.settled();
    expect(await held()).toHaveLength(1);

    // Awake, but it could not store it: not counted as delivered, so it stays held.
    await w.laptop.workspace.setArchived('session', parent.id, true);
    const update = w.laptop.workspace.updateElsewhere.bind(w.laptop.workspace);
    w.laptop.workspace.updateElsewhere = (change, session) => update(change, session && { ...session, detail: () => { throw new Error('disk full'); } });
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toHaveLength(1);
    expect(await kept()).toEqual([]);

    // Stored: taken off, there for the archived parent, and the same report sent again changes nothing.
    w.laptop.workspace.updateElsewhere = update;
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toEqual([]);
    expect(await kept()).toHaveLength(1);
    const again = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: report.id, fromId: id, toId: parent.id, as: 'feedback', text: report.text, completion: 'record' });
    expect(again).toMatchObject({ ok: true, result: { delivered: false } });
    expect(await kept()).toHaveLength(1);
  });

  it('a report held while the caller\'s computer cannot be reached is delivered once it can, and only once', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    w.mini.fake.script = () => undefined;
    let id = '';
    const session = await caller(w, async (turn) => {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Check it.', title: 'Check', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(async () => (await childThere(w.mini, id))?.state === 'running', 'the child runs there');
    await until(() => w.mini.fake.turns.length === 1, 'the remote agent starts its turn');
    // The laptop cannot be reached: every ask of it comes back unanswered, as Kestrel Connect says when it is asleep.
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    w.mini.fake.turns[0]!.emit({ type: 'message', id: 'held-report', text: '**Checked.**', delta: '**Checked.**', done: true });
    w.mini.fake.turns[0]!.done();
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.length === 1, 'the report is held there');
    expect(w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session'))).toBe(false);
    // Asked again while it is still away: the report stays.
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(1);
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect((await w.laptop.workspace.elsewhere()).delivered).toHaveLength(1);
    expect(w.laptop.runtime.recordOf(session.id)?.messages.flatMap((m) => m.delegationReport ? [m.delegationReport] : [])).toEqual([
      { sessionId: id, title: 'Check', markdown: '**Checked.**' },
    ]);
  });
});

describe('what delegating to another computer refuses', () => {
  const delegateTo = async (w: World, task: Record<string, unknown>) => {
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run it.', title: 'Run it', ...task }] as never });
    });
    return result;
  };

  it('a name no computer of the account has, listing the computers', async () => {
    const w = await world();
    const r = await delegateTo(w, { machine: 'Linux box' });
    expect(r).toMatchObject({ isError: true, text: 'No computer of your account is called "Linux box". Its other computers: Mac mini.' });
  });

  it('a computer whose starts from other devices are off, in its own words, and nothing is left behind', async () => {
    const w = await world();
    await w.mini.runtime.remoteStarts.setAllowed(false);
    const r = await delegateTo(w, { machine: 'Mac mini' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Starting sessions on Mac mini from other devices is off in its Settings.');
    expect((await w.laptop.workspace.elsewhere()).children).toEqual([]);
    expect((await w.mini.workspace.state()).sessions).toEqual([]);
  });

  it('a computer that cannot be reached is named, and nothing runs here instead', async () => {
    const w = await world();
    await w.mini.desk.setEnabled(false);
    const r = await delegateTo(w, { machine: 'Mac mini' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Mac mini cannot be reached/);
    expect((await w.laptop.workspace.state()).sessions).toHaveLength(1);
  });

  it('a project that computer does not have', async () => {
    const w = await world();
    await w.laptop.runtime.registerProject(makeRepo(), 'Notes');
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Notes', brief: 'Tidy.', title: 'Tidy', machine: 'Mac mini' }] });
    });
    expect(result).toMatchObject({ isError: true, text: 'Mac mini does not have Notes. Clone it there first, or pick a project it has.' });
  });

  it('a start whose commit is not on that branch on origin, before anything is made there', async () => {
    const w = await world();
    const asked = await w.laptop.desk.remote.ask(w.mini.id(), 'session.start', {
      text: 'go',
      projectId: w.shopThere.id,
      startId: '3f2b8c1e-7d4a-4c9e-9a1b-2c3d4e5f6a7b',
      link: { parentId: 'p1', parentTitle: 'Caller', computer: 'MacBook Pro', kind: 'delegate', depth: 0 },
      from: { branch: 'main', sha: 'b'.repeat(40) },
    });
    expect(asked).toMatchObject({ ok: false, reached: true, reason: 'bbbbbbb is not on `main` on `origin` as Mac mini fetched it, so nothing was started. Push it there and delegate again.' });
    expect((await w.mini.workspace.state()).sessions).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).parents).toEqual([]);
  });

  it('a report about a child this computer did not start there', async () => {
    const w = await world();
    const asked = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: 'r1', fromId: 'c1', toId: 'p1', as: 'parent', text: 'done' });
    expect(asked).toMatchObject({ ok: false, reached: true, reason: 'No session here started, asked or waits on that session, so there is nobody here to tell.' });
    const waiter = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: 'r2', fromId: 'c1', toId: 'p1', as: 'waiter', text: 'done' });
    expect(waiter).toMatchObject({ ok: false, reached: true, reason: 'No session here started, asked or waits on that session, so there is nobody here to tell.' });
  });
});

/**
 * A lead on the laptop in Shop that split the work: a local child in Docs (so the split makes a workstream) and one on
 * the Mac mini, held running there. Its laptop turns after the first are news; the Mac mini's child's turns run `there`.
 */
async function split(w: World, there: (turn: Turn) => Promise<void> = async () => undefined, completion?: 'record') {
  const docs = await w.laptop.runtime.registerProject(makeRepo(), 'Docs');
  let away = '';
  w.mini.fake.hold = true;
  w.mini.fake.midTurn = 'accept';
  w.mini.fake.script = there;
  w.laptop.fake.script = async (turn) => {
    if (turn.text !== 'split') return;
    const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Docs', brief: 'Write the page.', title: 'Docs page' }, { project: 'Shop', brief: 'Take the screenshots.', title: 'Screenshots', machine: 'Mac mini', completion }], name: 'Release', objective: 'Ship it' })).text;
    away = (JSON.parse(text.slice(text.indexOf('['))) as { id: string; on?: string }[]).find((r) => r.on === 'Mac mini')!.id;
  };
  const lead = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'split', permission: 'auto' });
  await w.laptop.settle();
  await quiet(async () => (await childThere(w.mini, away))?.state === 'running', 'the screenshots run on the Mac mini');
  await w.mini.desk.held!.run();
  await w.laptop.desk.replica!.run();
  await quiet(async () => (await w.laptop.workspace.view()).sessions.find((s) => s.id === away)?.state === 'running', 'the laptop reads its head');
  return { lead, away, docs, tools: () => w.laptop.runtime.delegation.hostFor(lead.id) };
}

const conversation = (desk: Desk, id: string) => desk.runtime.recordOf(id)?.messages ?? [];
const newsFor = (desk: Desk, words: string) => desk.fake.turns.filter((t) => t.text.includes(words));

describe('ask_session, send_note, wait_for and stop_session reach a session on another computer', () => {
  it('the split\'s workstream draws the child on the other computer, and keeps it out of the workstream tables', async () => {
    const w = await world();
    const s = await split(w);
    const state = await w.laptop.workspace.state();
    const ws = state.workstreams.find((x) => x.name === 'Release')!;
    expect(ws.sessionIds).toEqual(expect.arrayContaining([s.lead.id, s.away]));
    expect((await w.laptop.workspace.elsewhere()).children[0]).toMatchObject({ childId: s.away, workstreamId: ws.id });
  });

  // Matt, 2026-12-26: a workstream led from another computer said "0 delegated sessions" for the parts not on that computer.
  it('the split\'s workstream is drawn on the other computer with every part, wherever each one runs', async () => {
    const w = await world();
    const s = await split(w);
    await w.laptop.desk.held!.run();
    await w.mini.desk.replica!.run();
    const view = await w.mini.workspace.view();
    const ws = view.workstreams.find((x) => x.name === 'Release')!;
    const docsPart = view.sessions.find((x) => x.title === 'Docs page')!;
    expect(ws.heldOn).toMatchObject({ id: w.laptop.id() });
    expect(ws.sessionIds[0]).toBe(s.lead.id);
    expect(new Set(ws.sessionIds)).toEqual(new Set([s.lead.id, docsPart.id, s.away]));
    const rows = workstreamRows(ws, view.links, view.sessions);
    expect(new Map(rows.map((r) => [r.session.id, r.depth]))).toEqual(new Map([[s.lead.id, 0], [docsPart.id, 1], [s.away, 1]]));
  });

  // Matt, 2026-12-26: a review of a part on another computer ran where nobody could see it.
  it('what a part on the other computer starts there, its reviewer say, is drawn under it in the workstream on both', async () => {
    const w = await world();
    const s = await split(w);
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow');
    const reviewer = made.children[0]!.id;
    expect(made.workstream).toBeNull();
    await w.mini.desk.held!.run();
    await w.laptop.desk.replica!.run();
    await w.laptop.desk.held!.run();
    await w.mini.desk.replica!.run();
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      const rows = workstreamRows(view.workstreams.find((x) => x.name === 'Release')!, view.links, view.sessions);
      const at = rows.findIndex((r) => r.session.id === reviewer);
      expect(rows[at]?.depth).toBe(2);
      expect(rows[at - 1]?.session.id).toBe(s.away);
    }
  });

  // Matt, 2026-12-26: "Remove from workstream" was refused for a part running on another computer than the lead.
  it('a part on the other computer, and what it started, is taken out of the workstream and put back from either computer', async () => {
    const w = await world();
    const s = await split(w);
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow');
    const reviewer = made.children[0]!.id;
    const sync = async () => {
      for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
      for (const desk of [w.mini, w.laptop]) await desk.desk.replica!.run();
    };
    const members = async (desk: Desk) => (await desk.workspace.view()).workstreams.find((x) => x.name === 'Release')!.sessionIds;
    await sync();
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const path = `/api/workstreams/${id}/sessions`;
    const [here, there] = await Promise.all([laptopWindow(w.laptop, true), laptopWindow(w.mini, true)]);

    // The reviewer, which the lead's computer knows only from the account, taken out from the Mac mini.
    const review = await there.call('DELETE', `${path}/${reviewer}`);
    expect(review).toMatchObject({ status: 200, body: { index: 3 } });
    await sync();
    for (const desk of [w.laptop, w.mini]) {
      expect(await members(desk)).not.toContain(reviewer);
      expect(await members(desk)).toContain(s.away);
    }
    expect(await there.call('POST', path, { sessionId: reviewer, index: 3 })).toMatchObject({ status: 204 });
    await sync();
    for (const desk of [w.laptop, w.mini]) expect(await members(desk)).toContain(reviewer);

    // The part itself, from the lead's computer.
    expect(await here.call('DELETE', `${path}/${s.away}`)).toMatchObject({ status: 200, body: { index: 2 } });
    await sync();
    for (const desk of [w.laptop, w.mini]) expect(await members(desk)).not.toContain(s.away);
    expect((await here.call('DELETE', `${path}/${s.away}`)).body?.error).toBe('That session is not in “Release”.');
    expect(await here.call('POST', path, { sessionId: s.away, index: 2 })).toMatchObject({ status: 204 });
    await sync();
    for (const desk of [w.laptop, w.mini]) expect(await members(desk)).toEqual(expect.arrayContaining([s.away, reviewer]));

    await here.call('DELETE', `${path}/${s.away}`);
    await w.laptop.workspace.deleteWorkstream(id);
    expect((await w.laptop.workspace.elsewhere()).left ?? []).toEqual([]);
  });

  /** Both desks' heads sent and read. */
  const syncBoth = async (w: World) => {
    for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
    for (const desk of [w.mini, w.laptop]) await desk.desk.replica!.run();
  };

  it('is neither completed by its lead nor archived while only the reviewer of its remote part still works', async () => {
    const w = await world();
    const s = await split(w);
    const reviewer = (await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow')).children[0]!.id;
    await w.mini.workspace.setState(s.away, 'done');
    for (const x of (await w.laptop.workspace.state()).sessions) if (x.id !== s.lead.id) await w.laptop.workspace.setState(x.id, 'done');
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    expect(await s.tools().completeWorkstream({})).toMatchObject({ isError: true, text: expect.stringMatching(/^Not marked complete: “Review: Screenshots”/) });
    await expect(w.laptop.workspace.archiveWorkstream(id)).rejects.toThrow(/Review: Screenshots/);
    await w.mini.workspace.setState(reviewer, 'done');
    await syncBoth(w);
    expect(await w.laptop.workspace.archiveWorkstream(id)).toBe(true);
  });

  it('taking a remote part out ends the waits on it and on what left with it, on both computers, and Undo restores only the membership', async () => {
    const w = await world();
    const s = await split(w);
    const reviewer = (await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow')).children[0]!.id;
    await syncBoth(w);
    await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    await s.tools().waitFor({ session: reviewer, reason: 'the review' });
    expect((await w.laptop.workspace.elsewhere()).expects.map((e) => e.targetId).sort()).toEqual([s.away, reviewer].sort());
    expect((await w.laptop.workspace.view()).waits!.map((x) => x.targetId).sort()).toEqual([s.away, reviewer].sort());
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const here = await laptopWindow(w.laptop, true);
    expect(await here.call('DELETE', `/api/workstreams/${id}/sessions/${s.away}`)).toMatchObject({ status: 200, body: { index: 2 } });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    await quiet(async () => (await w.mini.workspace.elsewhere()).listeners.length === 0, 'the Mac mini stops listening for them');
    expect(await here.call('POST', `/api/workstreams/${id}/sessions`, { sessionId: s.away, index: 2 })).toMatchObject({ status: 204 });
    expect((await w.laptop.workspace.state()).workstreams.find((x) => x.id === id)!.sessionIds).toContain(s.away);
    expect((await w.laptop.workspace.view()).waits ?? []).toEqual([]);
  });

  it.each(['the part that waits', 'the session it waits on'])('a wait a remote part declared ends on its own computer when %s is taken out', async (which) => {
    const w = await world();
    const s = await split(w);
    await syncBoth(w);
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    await w.laptop.workspace.setState(docs.id, 'running');
    await syncBoth(w);
    const waited = await w.mini.runtime.delegation.hostFor(s.away).waitFor({ session: docs.id, reason: 'the page' });
    expect(waited.text).toMatch(/^Recorded: you are waiting on “Docs page”/);
    // Declared on the Mac mini in a workstream the laptop holds: shown there.
    expect((await w.mini.workspace.view()).waits).toContainEqual(expect.objectContaining({ waiterId: s.away, targetId: docs.id }));
    expect((await w.laptop.workspace.elsewhere()).listeners).toHaveLength(1);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const taken = which === 'the part that waits' ? s.away : docs.id;
    const { index } = await w.laptop.runtime.delegation.removeFromWorkstream(id, taken);
    await syncBoth(w);
    await quiet(async () => (await w.mini.workspace.elsewhere()).expects.length === 0, 'the Mac mini ends the wait');
    await quiet(async () => (await w.laptop.workspace.elsewhere()).listeners.length === 0, 'the laptop stops listening for it');
    await w.laptop.workspace.addBackToWorkstream(id, taken, index);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      expect(view.workstreams.find((x) => x.id === id)!.sessionIds).toContain(taken);
      expect(view.waits ?? []).toEqual([]);
    }
  });

  it.each(['the part that waits', 'the session it waits on'])('a wait a remote part declared ends when %s is taken out and put back before its computer reads of either', async (which) => {
    const w = await world();
    const s = await split(w);
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    await w.laptop.workspace.setState(docs.id, 'running');
    await syncBoth(w);
    const wait = () => w.mini.runtime.delegation.hostFor(s.away).waitFor({ session: docs.id, reason: 'the page' });
    await wait();
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const taken = which === 'the part that waits' ? s.away : docs.id;
    const { index } = await w.laptop.runtime.delegation.removeFromWorkstream(id, taken);
    // Not told any more, whenever the Mac mini reads of it.
    expect((await w.laptop.workspace.elsewhere()).listeners).toEqual([]);
    await w.laptop.workspace.addBackToWorkstream(id, taken, index);
    await syncBoth(w);
    await quiet(async () => (await w.mini.workspace.elsewhere()).expects.length === 0, 'the Mac mini ends the wait');
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      expect(view.workstreams.find((x) => x.id === id)!.sessionIds).toContain(taken);
      expect(view.waits ?? []).toEqual([]);
    }
    // One declared after that stands, however often the heads are read.
    await wait();
    await syncBoth(w);
    await w.mini.runtime.delegation.endWaitsTakenOut();
    expect((await w.mini.workspace.elsewhere()).expects).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).listeners).toHaveLength(1);
  });

  it('a cancellation that arrives late does not end a new wait between the same two, which still hears when it finishes', async () => {
    const w = await world();
    const s = await split(w);
    // The part on the Mac mini waits on its sibling here: it is not its parent, so only the wait tells it.
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    w.laptop.fake.hold = true;
    await w.laptop.runtime.reply(docs.id, 'One more page.');
    await quiet(() => w.laptop.fake.turns.some((t) => t.text.includes('One more page.')), 'Docs is at work');
    await syncBoth(w);
    const wait = (reason: string) => w.mini.runtime.delegation.hostFor(s.away).waitFor({ session: docs.id, reason });
    const waiting = async () => (await w.laptop.workspace.elsewhere()).listeners.filter((l) => l.as === 'waiter');
    await wait('the old reason');
    const [old] = await waiting();
    // The clear is held on its way to the laptop.
    const attempt = w.mini.runtime.held.attempt.bind(w.mini.runtime.held);
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const cleared: Promise<unknown>[] = [];
    const spy = vi.spyOn(w.mini.runtime.held, 'attempt').mockImplementation((async (op: never, args: { clear?: boolean }, opts: never) => {
      if (op !== 'session.wait' || !args.clear) return attempt(op, args as never, opts);
      const sent = gate.then(() => attempt(op, args as never, opts));
      cleared.push(sent);
      return sent;
    }) as never);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const { index } = await w.laptop.runtime.delegation.removeFromWorkstream(id, s.away);
    await w.laptop.workspace.addBackToWorkstream(id, s.away, index);
    for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
    await w.mini.desk.replica!.run();
    await until(() => cleared.length === 1, 'the Mac mini ends the old wait');
    expect((await wait('the new reason')).text).toMatch(/^Recorded/);
    release();
    expect(await cleared[0]).toMatchObject({ ok: true });
    spy.mockRestore();

    const kept = await waiting();
    expect(kept).toMatchObject([{ whoId: s.away, reason: 'the new reason' }]);
    expect(kept[0]!.waitId).not.toBe(old!.waitId);
    expect((await w.mini.workspace.elsewhere()).expects).toMatchObject([{ waitId: kept[0]!.waitId }]);
    w.laptop.fake.hold = false;
    w.laptop.fake.turns.find((t) => t.text.includes('One more page.'))!.done();
    await until(async () => (await w.mini.workspace.elsewhere()).expects.length === 0, 'the report settles the new wait');
    const heard = () => JSON.stringify([conversation(w.mini, s.away), w.mini.fake.turns.map((t) => [t.text, t.midTurn])]);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => heard().includes('which you were waiting on (the new reason), finished'), 'the part hears that Docs finished');
    expect(heard()).not.toContain('which you were waiting on (the old reason)');
  });

  it('a report held since before its wait was cleared does not settle a newer wait between the same two', async () => {
    const w = await world();
    const s = await split(w);
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    await quiet(async () => (await w.laptop.workspace.elsewhere()).outbox.length === 0, 'nothing is held yet');
    w.laptop.fake.hold = true;
    const work = async (text: string) => {
      await w.laptop.runtime.reply(docs.id, text);
      const turn = () => w.laptop.fake.turns.find((t) => t.text.includes(text));
      await quiet(() => !!turn(), `Docs works on: ${text}`);
      await syncBoth(w);
      return () => turn()!.done();
    };
    const part = w.mini.runtime.delegation.hostFor(s.away);
    const expected = async () => (await w.mini.workspace.elsewhere()).expects.filter((e) => e.as === 'waiter');
    const heldHere = async () => (await w.laptop.workspace.elsewhere()).outbox.filter((r) => r.as === 'waiter');

    // Its first turn ends while the Mac mini cannot be told.
    const first = await work('One more page.');
    await part.waitFor({ session: docs.id, reason: 'the first page' });
    const [old] = await expected();
    const attempt = w.laptop.runtime.held.attempt.bind(w.laptop.runtime.held);
    const spy = vi.spyOn(w.laptop.runtime.held, 'attempt').mockImplementation((async (op: never, args: never, opts: never) =>
      op === 'session.report' ? { ok: false, reached: false, reason: 'asleep' } : attempt(op, args, opts)) as never);
    first();
    await quiet(async () => (await heldHere()).length === 1, 'the report is held');
    expect((await heldHere())[0]!.waitId).toBe(old!.waitId);

    // Cleared, and declared again on its next turn, before the held report arrives.
    await part.waitFor({ session: docs.id, clear: true });
    const second = await work('And the index.');
    await part.waitFor({ session: docs.id, reason: 'the index' });
    const [fresh] = await expected();
    expect(fresh!.waitId).not.toBe(old!.waitId);
    spy.mockRestore();
    await w.laptop.runtime.elsewhereReports.flush();
    expect(await heldHere()).toEqual([]);
    expect(await expected()).toEqual([fresh]);

    second();
    await until(async () => (await expected()).length === 0, 'the second report settles the new wait');
    const heard = () => JSON.stringify([conversation(w.mini, s.away), w.mini.fake.turns.map((t) => [t.text, t.midTurn])]);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => heard().includes('which you were waiting on (the index), finished'), 'the part hears that the index is done');
    expect(heard()).not.toContain('which you were waiting on (the first page)');
  });

  it('a lead that waits on its own part there is told once, as its lead, and waits no more', async () => {
    const w = await world();
    const s = await split(w);
    await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    expect((await w.laptop.workspace.state()).waits).toHaveLength(1);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => newsFor(w.laptop, 'Your delegated session "Screenshots"').length === 1, 'the lead hears');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.laptop.workspace.state()).waits ?? []).toEqual([]);
    expect(newsFor(w.laptop, 'which you were waiting on')).toEqual([]);
  });

  it('a wait on a session of an older Kestrel, which knows no wait ids, is recorded and cleared without one', async () => {
    const w = await world();
    const s = await split(w);
    const port = w.laptop.runtime.elsewhere!;
    const ask = port.ask.bind(port);
    port.ask = (async (machine: string, op: string, args: Record<string, unknown>, opts?: { timeoutMs?: number }) =>
      op === 'session.wait' && 'waitId' in args ? { ok: false, reached: true, reason: 'session.wait takes no waitId.' } : ask(machine, op as never, args as never, opts)) as typeof port.ask;
    expect((await s.tools().waitFor({ session: s.away, reason: 'the screenshots' })).text).toMatch(/^Recorded/);
    expect((await w.laptop.workspace.elsewhere()).expects.find((e) => e.as === 'waiter')).not.toHaveProperty('waitId');
    expect((await w.mini.workspace.elsewhere()).listeners.filter((l) => l.as === 'waiter')).toHaveLength(1);
    await s.tools().waitFor({ session: s.away, clear: true });
    expect((await w.mini.workspace.elsewhere()).listeners.filter((l) => l.as === 'waiter')).toEqual([]);
  });

  it.each([true, false])('a message to a remote part makes its complete workstream active on the computer that holds it (archived too: %s)', async (archived) => {
    const w = await world();
    const s = await split(w);
    for (const desk of [w.laptop, w.mini]) for (const x of (await desk.workspace.state()).sessions) await desk.workspace.setState(x.id, 'done');
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    await w.laptop.workspace.setWorkstreamStatus(id, 'complete');
    if (archived) await w.laptop.workspace.archiveWorkstream(id);
    // That it is put away, or back in the sidebar, travels as the account's arrangement.
    const arranged = async () => {
      for (const desk of [w.laptop, w.mini, w.laptop]) {
        await desk.desk.arrangement!.run();
        desk.desk.arrangement!.flush();
        await desk.desk.arrangement!.settled();
      }
    };
    await arranged();
    await syncBoth(w);
    const said: string[] = [];
    await w.mini.runtime.delegation.resumeWorkstreamOf(s.away, (text) => said.push(text));
    const stored = async () => { const state = await w.laptop.workspace.state(); return [...state.workstreams, ...state.archivedWorkstreams].find((x) => x.id === id)!; };
    await quiet(async () => (await stored()).status === 'active', 'the laptop makes it active');
    if (archived) await quiet(async () => said.length > 0, 'the Mac mini says so');
    expect(said).toEqual(archived ? [RESTORED_NOTICE] : []);
    await arranged();
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) expect((await desk.workspace.view()).workstreams.find((x) => x.id === id)).toMatchObject({ status: 'active', archivedAt: null });
  });

  it('says the workstream is still complete when the computer that holds it cannot be reached', async () => {
    const w = await world();
    const s = await split(w);
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    await w.laptop.workspace.setWorkstreamStatus(id, 'complete');
    await syncBoth(w);
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.elsewhere = null;
    const said: string[] = [];
    await w.mini.runtime.delegation.resumeWorkstreamOf(s.away, (text) => said.push(text));
    await quiet(async () => said.length > 0, 'the Mac mini says so');
    w.mini.runtime.elsewhere = port;
    expect(said).toEqual([expect.stringMatching(/^“Release” is still marked complete\. ./)]);
  });

  it('archiving a workstream keeps a part\'s own inside it on both computers, and a restore or a message to the part brings it back whole', async () => {
    const w = await world();
    const s = await split(w);
    const billing = await w.mini.runtime.registerProject(makeRepo(), 'Billing');
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: billing.id, brief: 'Add the endpoint.', title: 'Billing endpoint' }]);
    for (const desk of [w.laptop, w.mini]) for (const x of (await desk.workspace.state()).sessions) await desk.workspace.setState(x.id, 'done');
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const drawn = async (desk: Desk) => {
      const view = await desk.workspace.view();
      return { active: view.workstreams.map((x) => x.id), archived: view.archivedWorkstreams.map((x) => x.id), members: [...view.workstreams, ...view.archivedWorkstreams][0]!.sessionIds };
    };
    await w.laptop.workspace.archiveWorkstream(id);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) {
      expect(await drawn(desk)).toMatchObject({ active: [], archived: [id] });
      expect((await drawn(desk)).members).toEqual(expect.arrayContaining([s.lead.id, s.away, made.children[0]!.id]));
    }
    await w.laptop.workspace.restoreWorkstream(id);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) expect(await drawn(desk)).toMatchObject({ active: [id], archived: [] });
    await w.laptop.workspace.archiveWorkstream(id);
    await syncBoth(w);
    expect(await w.mini.workspace.resumeWorkstreamOf(s.away)).toBe(true);
    expect(await drawn(w.mini)).toMatchObject({ active: [id], archived: [] });
  });

  it('a remote part that itself splits work across projects stays in the one workstream, the same on both computers', async () => {
    const w = await world();
    const s = await split(w);
    const billing = await w.mini.runtime.registerProject(makeRepo(), 'Billing');
    // Before the Mac mini has read the laptop's workstream, so it makes one of its own.
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: billing.id, brief: 'Add the endpoint.', title: 'Billing endpoint' }]);
    expect(made.created).toBe(true);
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      expect(view.workstreams.map((x) => x.id)).toEqual([id]);
      const rows = workstreamRows(view.workstreams[0]!, view.links, view.sessions);
      expect(rows.find((r) => r.session.id === s.away)?.depth).toBe(1);
      expect(rows.find((r) => r.session.id === made.children[0]!.id)?.depth).toBe(2);
    }
    // Taken out by hand, the part leads its own again.
    await w.laptop.runtime.delegation.removeFromWorkstream(id, s.away);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) {
      const { workstreams } = await desk.workspace.view();
      expect(workstreams.find((x) => x.id === id)!.sessionIds).not.toContain(s.away);
      expect(workstreams.find((x) => x.id === made.workstream!.id)!.sessionIds).toEqual([s.away, made.children[0]!.id]);
    }
  });

  // Matt, 2026-12-20: the lead's complete_workstream counts every member as the account draws it.
  it('complete_workstream is refused while the part on the other computer still works, naming it', async () => {
    const w = await world();
    const s = await split(w);
    expect(await s.tools().completeWorkstream({})).toMatchObject({ isError: true, text: expect.stringMatching(/^Not marked complete: .*Screenshots/) });
  });

  it('a note goes into its running turn there; a wait is recorded on both sides; a stop ends that turn with who and why', async () => {
    const w = await world();
    const s = await split(w);
    const noted = await s.tools().sendNote({ session: s.away, note: 'Use the dark theme.' });
    expect(noted).toMatchObject({ text: expect.stringMatching(/^Delivered/) });
    await quiet(() => w.mini.fake.turns[0]!.midTurn.some((m) => m.text.includes('Use the dark theme.')), 'the note reaches the running turn');

    const waited = await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    expect(waited.text).toMatch(/^Recorded: you are waiting on “Screenshots” \(.+\) on Mac mini for the screenshots\./);
    expect((await w.laptop.workspace.state()).waits).toContainEqual(expect.objectContaining({ waiterId: s.lead.id, targetId: s.away, reason: 'the screenshots' }));
    expect((await w.mini.workspace.elsewhere()).listeners).toContainEqual(expect.objectContaining({ targetId: s.away, whoId: s.lead.id, as: 'waiter' }));

    const stopped = await s.tools().stopSession({ session: s.away, reason: 'the theme changed' });
    expect(stopped.text).toMatch(/^Stopped "Screenshots" \(.+\) on Mac mini: its turn ended/);
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ notice: 'warning', text: `Stopped by the session "${s.lead.title}": the theme changed` }));
    // The stopper knows; its wait ends here, and nothing about the stop is sent back to it.
    await quiet(async () => ((await w.laptop.workspace.state()).waits ?? []).length === 0, 'the wait ends');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect(newsFor(w.laptop, 'was stopped')).toEqual([]);
  });

  it('stop_session says stopped only once the turn there has ended, and keeps expecting its report when it could not be', async () => {
    const w = await world();
    const s = await split(w);
    await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    w.mini.fake.onStop = () => { throw new Error('The agent did not take it.'); };
    const expects = (await w.laptop.workspace.elsewhere()).expects;
    expect(expects).not.toEqual([]);
    const failed = await s.tools().stopSession({ session: s.away, reason: 'the theme changed' });
    expect(failed.text).not.toMatch(/^Stopped/);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual(expects);
    let stopped!: () => void;
    w.mini.fake.onStop = () => new Promise<void>((resolve) => { stopped = resolve; });
    let told = '';
    const asked = s.tools().stopSession({ session: s.away, reason: 'the theme changed' }).then((r) => (told = r.text));
    // Not `quiet`: that waits for the held stop itself, past the agent's grace.
    await vi.waitFor(() => expect(stopped).toBeDefined(), 5_000);
    // Longer than a person's Stop from another device waits (BEGUN_ANSWER_MS).
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(told).toBe('');
    stopped();
    expect(await asked).toMatch(/its turn ended/);
    expect(w.mini.runtime.isRunning(s.away)).toBe(false);
  });

  it('work asked of it there is a turn of its own, and the asker hears when it ends', async () => {
    const w = await world();
    const s = await split(w, async (turn) => {
      if (turn.text.includes('Add the dark ones too.')) turn.emit({ type: 'message', id: 'm2', text: 'Added 4 dark screenshots.', delta: 'Added 4 dark screenshots.', done: true });
    });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its first turn ends there');
    await quiet(() => newsFor(w.laptop, 'Your delegated session').length > 0, 'the lead hears its delegated part finished');
    const asked = await s.tools().askSession({ session: s.away, message: 'Add the dark ones too.' });
    expect(asked.text).toMatch(/^Sent to "Screenshots" \(.+\) on Mac mini\. It makes the change in its own worktree\./);
    await quiet(() => newsFor(w.laptop, 'finished the turn you asked it for').length > 0, 'the asker hears back');
    expect(newsFor(w.laptop, 'finished the turn you asked it for')[0]!.text).toContain('Its last message: Added 4 dark screenshots.');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).listeners).toEqual([]);
    // Asked of the session there as work from an agent, named as the asker.
    expect(w.mini.fake.turns.some((t) => t.text.startsWith(`[Kestrel] The session "${s.lead.title}" (${s.lead.id}) asks you to do this`))).toBe(true);
  });

  it('records remote delegate and ask completions without waking the requester', async () => {
    const w = await world();
    const s = await split(w, undefined, 'record');
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    expect((await w.mini.workspace.elsewhere()).parents).toContainEqual(expect.objectContaining({ childId: s.away, completion: 'record' }));
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'the remote assignment finishes');
    await until(async () => (await w.laptop.workspace.storedDetail(s.lead.id))?.recordedReports?.some((report) => report.includes('Screenshots')) === true, 'the delegate report is recorded');
    expect(newsFor(w.laptop, 'Screenshots')).toEqual([]);
    await s.tools().askSession({ session: s.away, message: 'Push the branch', completion: 'record' });
    await quiet(async () => ((await w.laptop.workspace.storedDetail(s.lead.id))?.recordedReports?.length ?? 0) === 2, 'the remote report is recorded');
    expect(newsFor(w.laptop, 'finished the turn you asked it for')).toEqual([]);
    await w.laptop.runtime.reply(s.lead.id, 'check pipeline');
    await quiet(() => w.laptop.fake.turns.some((t) => /finished the turn you asked it for[\s\S]*check pipeline/.test(t.text)), 'the next turn receives it');
  });

  it('session_status reports a session its child started on the other computer, by the account\'s links, and says an unknown id may not be published yet', async () => {
    const w = await world();
    let grand = '';
    const s = await split(w, async (turn) => {
      if (!turn.text.includes('Take the screenshots.')) return;
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Crop them.', title: 'Crop' }] })).text;
      grand = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await quiet(() => grand !== '', 'the child there starts one of its own');
    await w.mini.desk.held!.run();
    await w.laptop.desk.replica!.run();
    await quiet(async () => (await w.laptop.workspace.view()).sessions.some((x) => x.id === grand), 'the laptop reads the grandchild\'s head');
    const one = await s.tools().sessionStatus({ id: grand });
    expect(one.isError, one.text).toBeFalsy();
    // What only Mac mini knows of it (files changed) is asked of it through the funnel (session.statusHere).
    expect(JSON.parse(one.text)).toEqual([expect.objectContaining({ id: grand, title: 'Crop', runsOn: 'Mac mini', project: 'Shop', filesChanged: expect.any(Number) })]);
    const all = JSON.parse((await s.tools().sessionStatus({})).text) as { id: string }[];
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([s.away, grand]));
    expect(await s.tools().sessionStatus({ id: 'no-such-session' })).toEqual({ isError: true, text: unknownSession('no-such-session') });
    // The child there is not the lead's to ask about the lead: it is known, and not one of its sessions.
    expect(await w.mini.runtime.delegation.hostFor(s.away).sessionStatus({ id: s.lead.id })).toEqual({ isError: true, text: notYourStatus(s.lead.id) });
  });

  it('the child there may not stop the session that started it, nor itself', async () => {
    const w = await world();
    const s = await split(w);
    const notMine = await w.mini.runtime.delegation.hostFor(s.away).stopSession({ session: s.lead.id, reason: 'done here' });
    expect(notMine).toMatchObject({ isError: true });
    expect(notMine.text).toMatch(/is not one of your sessions/);
    const self = await w.mini.runtime.delegation.hostFor(s.away).stopSession({ session: s.away, reason: 'x' });
    expect(self.text).toBe('That is this session. To stop, end your turn.');
  });

  it('the child there may note the session that started it here', async () => {
    const w = await world();
    const s = await split(w);
    const noted = await w.mini.runtime.delegation.hostFor(s.away).sendNote({ session: s.lead.id, note: 'Found 3 broken pages.' });
    expect(noted.text).toMatch(/^".+" \(.+\) is not working now\. It will get the note with its next turn/);
    await w.laptop.runtime.reply(s.lead.id, 'how is it going?');
    await quiet(() => newsFor(w.laptop, 'Found 3 broken pages.').length > 0, 'the note goes with the lead\'s next turn');
  });

  it('a computer that cannot be reached refuses a note, a work request, a wait and a stop, and keeps nothing to send', async () => {
    const w = await world();
    const s = await split(w);
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'Mac mini did not answer.' }) });
    for (const r of [await s.tools().sendNote({ session: s.away, note: 'x' }), await s.tools().askSession({ session: s.away, message: 'y' }), await s.tools().waitFor({ session: s.away, reason: 'z' }), await s.tools().stopSession({ session: s.away, reason: 'w' })]) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^"Screenshots" runs on Mac mini, which did not take (send_note|ask_session|wait_for|stop_session): Mac mini did not answer\. Nothing was sent or kept to send later\./);
    }
    const record = await w.laptop.workspace.elsewhere();
    expect(record.expects).toEqual([]);
    expect(record.outbox).toEqual([]);
    expect((await w.laptop.workspace.state()).waits).toEqual([]);
  });

  it('a stop or wait on a session the other computer says is not running is refused with its reason', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    const r = await s.tools().stopSession({ session: s.away, reason: 'too late' });
    expect(r).toMatchObject({ isError: true, text: 'Mac mini refused it: "Screenshots" is not running a turn, so there is nothing to stop.' });
  });
});

// Matt, 2026-11-29: "The orchestrator is the boss and should be able to rename things / compact / tweak".
describe('rename_session, restore_session, compact_session, session_commands and take_back_messages on another computer', () => {
  it('a rename is the account\'s arrangement: set here with nothing asked of that computer, and taken there', async () => {
    const w = await world();
    const s = await split(w);
    const r = await s.tools().renameSession({ session: s.away, title: 'Dark screenshots' });
    expect(r).toEqual({ text: `Renamed "Screenshots" (${s.away}) on Mac mini to "Dark screenshots".` });
    // A pass already under way when the change was made does not carry it, and one run before the laptop has
    // stamped the change sends nothing: the passes are asked for until the title has arrived, never only once.
    await quiet(async () => {
      await w.laptop.desk.arrangement!.run();
      await w.laptop.desk.arrangement!.settled();
      await w.mini.desk.arrangement!.run();
      await w.mini.desk.arrangement!.settled();
      return (await childThere(w.mini, s.away))?.title === 'Dark screenshots';
    }, 'the Mac mini takes the title');
  });

  it('compact is refused with that computer\'s reason while it works, and done there once its turn ended, with a line naming who', async () => {
    const w = await world();
    const s = await split(w);
    expect(await s.tools().compactSession({ session: s.away })).toEqual({ isError: true, text: 'Mac mini refused it: The agent is working. Compact once this turn ends, or stop it first.' });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    expect((await s.tools().compactSession({ session: s.away })).text).toMatch(/^Compacting "Screenshots" \(.+\) on Mac mini/);
    await quiet(() => w.mini.fake.compactions.length === 1, 'it compacts there');
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ notice: 'info', text: `Compacted at the request of the session "${s.lead.title}".` }));
  });

  it('lists its commands there and stops what it left running in the background, with a line naming who and why', async () => {
    const w = await world();
    const s = await split(w, async (turn) => {
      turn.emit({ type: 'background-tasks', tasks: [{ id: 't9', kind: 'command', description: 'pnpm dev' }] });
    });
    await quiet(() => w.mini.runtime.background.list(s.away).length === 1, 'the work runs there');
    const listed = await s.tools().sessionCommands({ session: s.away, action: 'list' });
    expect(JSON.parse(listed.text)).toEqual([expect.objectContaining({ what: 'pnpm dev', status: 'running', background: true })]);
    const stopped = await s.tools().sessionCommands({ session: s.away, action: 'stop_background', reason: 'port clash' });
    expect(stopped.text).toBe(`Stopped the work "Screenshots" (${s.away}) on Mac mini left running in the background (1).`);
    expect(w.mini.fake.stoppedTasks).toEqual(['t9']);
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ text: `The session "${s.lead.title}" stopped the work left running in the background: port clash` }));
  });

  it('work queued there is taken back, and its report is no longer expected on either side', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.midTurn = 'absent';
    await s.tools().askSession({ session: s.away, message: 'Add the dark ones too.' });
    await quiet(() => (w.mini.runtime.recordOf(s.away)?.queue.items ?? []).length === 1, 'queued there');
    const r = await s.tools().takeBackMessages({ session: s.away });
    expect(r.text).toBe(`Took back the message you had queued for "Screenshots" (${s.away}) on Mac mini; it will not get it. You will not be told about a turn you no longer asked for.`);
    expect(w.mini.runtime.recordOf(s.away)!.queue.items).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).listeners).toEqual([]);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ text: `The session "${s.lead.title}" took back the message it had queued.` }));
  });

  // Archive and restore are the account's (issue 123; Matt, 2026-11-30): set here by the rule checked here, the line in
  // the caller's conversation, and carried out there when it next reads the account.
  it('archive_session and restore_session set the account\'s field for a child there, with the line here; it is carried out there', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    const passes = async () => {
      for (const desk of [w.laptop, w.mini, w.laptop]) {
        await desk.desk.arrangement!.run();
        await desk.desk.arrangement!.settled();
      }
    };
    const archivedThere = async () => (await w.mini.workspace.state()).archived.sessions.some((x) => x.id === s.away);

    const archived = await s.tools().archiveSession({ session: s.away, reason: 'done with it' });
    expect(archived).toEqual({ text: archivedOnAccountTold('Screenshots', s.away, 'Mac mini') });
    expect((await w.laptop.workspace.view()).archived.sessions.some((x) => x.id === s.away)).toBe(true);
    const [line] = suggestionsIn(conversation(w.laptop, s.lead.id)).filter((x) => x.kind === ARCHIVE_SESSION_KIND);
    expect(line).toMatchObject({ state: 'answered', line: archivedLine('Screenshots', false, 'done with it'), undo: { sessionId: s.away } });
    await until(async () => {
      await passes();
      return archivedThere();
    }, 'archived there');
    // Undo on the line is the same field set back: drawn in sight here at once, and restored there at its next read.
    await w.laptop.runtime.suggestions.undo(s.lead.id, line!.id);
    expect((await w.laptop.workspace.arrangement.book())?.[archivedField(s.away)]?.[1]).toBeNull();
    await until(async () => {
      await passes();
      return !(await archivedThere());
    }, 'restored there by the Undo');
    expect((await s.tools().archiveSession({ session: s.away })).text).toBe(archivedOnAccountTold('Screenshots', s.away, 'Mac mini'));
    await until(async () => {
      await passes();
      return archivedThere();
    }, 'archived there again');

    const restored = await s.tools().restoreSession({ session: s.away, reason: 'one more shot' });
    expect(restored).toEqual({ text: restoredOnAccountTold('Screenshots', s.away, 'Mac mini') });
    expect(conversation(w.laptop, s.lead.id)).toContainEqual(expect.objectContaining({ notice: 'info', text: restoredLine('Screenshots', false) }));
    await until(async () => {
      await passes();
      return !(await archivedThere());
    }, 'restored there');
  });

  it('uses one archive approval for local and account sessions together', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'finished on the other computer');
    const caller = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'Collect checks' });
    await w.laptop.settle();
    const local = (await w.laptop.workspace.state()).links.find(l => l.parentId === s.lead.id && l.kind === 'delegate')!.childId;
    const reply = w.laptop.runtime.delegation.hostFor(caller.id).archiveSession({ sessions: [local, s.away] });
    const pending = () => conversation(w.laptop, caller.id).flatMap(m => m.input && !m.input.resolved ? [m.input] : []);
    await until(() => pending().length > 0, 'one archive card');
    expect(pending()).toMatchObject([{ title: 'Archive 2 sessions?', detail: expect.stringContaining('Mac mini') }]);
    expect(pending()[0]!.detail).toContain('Docs page');
    await w.laptop.runtime.answer(caller.id, pending()[0]!.id, { optionId: 'allow' });
    expect((await reply).isError).toBeFalsy();
    const archived = (await w.laptop.workspace.view()).archived.sessions.map(session => session.id);
    expect(archived).toEqual(expect.arrayContaining([local, s.away]));
    expect(pending()).toHaveLength(0);
  });

  it('a session there that is not the caller\'s own is refused restore with no card; one whose archive is not the account\'s is asked of its computer, or refused', async () => {
    const w = await world();
    const s = await split(w);
    // The Docs child on the laptop did not start the screenshots and leads nothing.
    const docsChild = (await w.laptop.workspace.state()).links.find((l) => l.parentId === s.lead.id && l.kind === 'delegate')!.childId;
    const other = w.laptop.runtime.delegation.hostFor(docsChild);
    expect(await other.restoreSession({ session: s.away })).toMatchObject({ isError: true, text: expect.stringMatching(/is not one of your sessions/) });
    expect((await w.laptop.workspace.arrangement.book())?.[archivedField(s.away)]).toBeUndefined();
    // archive_session asks the user on the card the local rule shows, naming it; a no sets nothing.
    const asking = other.archiveSession({ session: s.away, reason: 'a duplicate' });
    const card = () => w.laptop.runtime.overlay(docsChild)?.messages.map((m) => m.input).find((i) => i && !i.resolved);
    await until(() => card() !== undefined, 'the card');
    expect(card()).toMatchObject({ title: 'Archive “Screenshots”?' });
    await w.laptop.runtime.answer(docsChild, card()!.id, { optionId: 'deny' });
    expect((await asking).text).toBe(ARCHIVE_DECLINED);
    expect((await w.laptop.workspace.arrangement.book())?.[archivedField(s.away)]).toBeUndefined();

    // No head here (its project kept off there): archive_session says why; restore_session asks that computer, as before.
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    await w.laptop.workspace.account.apply({ heads: [], gone: [s.away], members: [w.mini.id(), w.laptop.id()], whole: false, mark: null });
    expect(await archivesOnAccount(w.laptop.workspace, s.away)).toBe(false);
    expect(await s.tools().archiveSession({ session: s.away })).toMatchObject({ isError: true, text: expect.stringContaining('kept off Kestrel Connect there') });
    await w.mini.workspace.setArchived('session', s.away, true);
    const r = await s.tools().restoreSession({ session: s.away, reason: 'one more shot' });
    expect(r.text).toMatch(/^Restored "Screenshots" \(.+\) on Mac mini/);
    expect(await childThere(w.mini, s.away)).toBeDefined();
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ text: `Restored by the session "${s.lead.title}": one more shot` }));
  });

  it('the child there may not compact or restore the session that started it', async () => {
    const w = await world();
    const s = await split(w);
    const there = w.mini.runtime.delegation.hostFor(s.away);
    for (const r of [await there.compactSession({ session: s.lead.id }), await there.restoreSession({ session: s.lead.id }), await there.sessionCommands({ session: s.lead.id, action: 'list' })]) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/is not one of your sessions/);
    }
  });

  it('a computer that cannot be reached refuses each, and nothing is kept to send', async () => {
    const w = await world();
    const s = await split(w);
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'Mac mini did not answer.' }) });
    const results = [await s.tools().compactSession({ session: s.away }), await s.tools().sessionCommands({ session: s.away, action: 'list' }), await s.tools().takeBackMessages({ session: s.away })];
    for (const r of results) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^"Screenshots" runs on Mac mini, which did not take (compact_session|session_commands|take_back_messages): Mac mini did not answer\. Nothing was sent or kept to send later\./);
    }
    // A restore is the account's: set here, and that computer carries it out when it can (issue 123).
    expect((await s.tools().restoreSession({ session: s.away })).isError).toBeUndefined();
    expect((await w.laptop.workspace.elsewhere()).outbox).toEqual([]);
  });
});

describe('a part on another computer comes back by merge_part (shared/own-worktree.ts)', () => {
  it('worktree "own" with a machine is refused, with the reason, for a task that is no part', async () => {
    const w = await world();
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Read it.', title: 'Read it', role: 'review', machine: 'Mac mini', worktree: 'own' }] as never });
    });
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/review or verify part reads your work where it is/) });
    expect(w.mini.fake.starts).toHaveLength(0);
  });

  it('records where it branched from, is listed in its Scope of Work with its branch and computer, and merges after its branch is fetched', async () => {
    const w = await world();
    // The part's turn there: it commits its work on its own branch.
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'parser.txt'), 'parsed\n');
      git(turn.options.directory, 'add', '.');
      git(turn.options.directory, 'commit', '-q', '-m', 'feat: the parser');
      turn.emit({ type: 'message', id: 'p1', text: 'Parser built.', delta: 'Parser built.', done: true });
    };
    let answer = '';
    const session = await caller(w, async (turn) => {
      writeFileSync(join(turn.options.directory, 'lead.txt'), 'lead work\n');
      // `worktree: "own"` with a machine is accepted: a part there always has a worktree of its own.
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the parser.', title: 'Parser', role: 'build', machine: 'mac mini', worktree: 'own' }] })).text;
    });
    expect(answer).toMatch(/^Started 1 session/);
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    const lead = (await w.laptop.workspace.state()).sessions.find((s) => s.id === session.id)!;
    const pushed = git(w.r.origin, 'rev-parse', `refs/heads/${lead.branch}`);
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === result!.id)?.part).toEqual({ intoId: session.id, from: { branch: lead.branch, sha: pushed } });

    // Its report names its branch and head as data, and tells the caller how it comes back.
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    const report = w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text;
    expect(report).toContain(partElsewhereReportLine('merge_part'));
    const child = (await childThere(w.mini, result!.id))!;
    const childHead = git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === result!.id)?.part).toMatchObject({ branch: child.branch, head: childHead, pushed: true });

    // Drawn as a part, by the one state rule, with its computer's name; and so listed by the Scope of Work.
    await quiet(async () => (await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)?.part?.state === 'awaiting-merge', 'the part is awaiting merge');
    const view = await w.laptop.workspace.view();
    expect(view.sessions.find((s) => s.id === result!.id)?.part).toMatchObject({ state: 'awaiting-merge', on: 'Mac mini', branch: child.branch, from: { branch: lead.branch, sha: pushed } });
    const scope = scopeView(session.id, undefined, { sessions: view.sessions, links: view.links });
    expect(scope.rows).toEqual([expect.objectContaining({ id: result!.id, role: null, state: 'awaiting-merge', on: 'Mac mini', branch: child.branch, status: 'Awaiting merge', worktree: 'own' })]);
    expect(scopeText(scope)).toContain(`• Parser (${result!.id}) · Awaiting merge · own worktree ${child.branch} · on Mac mini`);

    // merge_part fetches its branch from origin and merges it into the caller's branch, in the caller's worktree.
    const merged = await w.laptop.runtime.delegation.hostFor(session.id).mergePart({ session: result!.id });
    expect(merged.isError, merged.text).not.toBe(true);
    expect(merged.text).toMatch(new RegExp(`^Merged "Parser" \\(\`${child.branch}\` at ${childHead.slice(0, 7)}\\) into \`${lead.branch}\``));
    expect(readFileSync(join(lead.worktreePath!, 'parser.txt'), 'utf8')).toBe('parsed\n');
    expect(git(lead.worktreePath!, 'log', '-1', '--format=%P')).toContain(childHead);
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === result!.id)?.part?.merge).toMatchObject({ status: 'merged', head: childHead });
    await quiet(async () => (await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)?.part?.state === 'merged', 'the part is merged');
  });
});

describe('a part on another computer that is asked for more', () => {
  const commitThere = (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), `${file}\n`);
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-q', '-m', `feat: ${file}`);
  };
  const said = (turn: Turn, id: string, text: string) => turn.emit({ type: 'message', id, text, delta: text, done: true });
  /** A Build part there whose first round is merged here; each `ask` is a round that commits the file it names. */
  async function merged(w: World) {
    w.mini.fake.script = async (turn) => {
      const file = /commit (\S+\.txt)/.exec(turn.text)?.[1];
      if (file) commitThere(turn.options.directory, file);
      said(turn, `m-${file ?? turn.n}`, file ? `Made ${file}.` : 'Read it.');
    };
    let answer = '';
    const lead = await caller(w, async (turn) => {
      // The part that runs here has a first turn too.
      if (turn.text !== 'go') return;
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'commit one.txt', title: 'Parser', role: 'build', machine: 'Mac mini' }, { project: 'Shop', brief: 'Read the page.', title: 'Reader', worktree: 'own', role: 'build' }], name: 'Release', objective: 'Ship it' })).text;
    });
    const ids = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on?: string }[];
    const part = ids.find((r) => r.on === 'Mac mini')!.id;
    const other = ids.find((r) => r.on !== 'Mac mini')!.id;
    const kept = async () => (await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === part)!.part!;
    await quiet(async () => (await kept()).head !== undefined, 'the first round is reported');
    const tools = w.laptop.runtime.delegation.hostFor(lead.id);
    expect((await tools.mergePart({ session: part })).text).toMatch(/^Merged "Parser"/);
    const child = (await childThere(w.mini, part))!;
    const headThere = () => git(child.worktreePath!, 'rev-parse', 'HEAD');
    const onOrigin = () => git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    const heard = () => newsFor(w.laptop, 'finished the turn you asked it for');
    const ask = async (message: string, by = lead.id, completion?: 'record') => {
      const asked = await w.laptop.runtime.delegation.hostFor(by).askSession({ session: part, message, ...(completion ? { completion } : {}) });
      expect(asked.isError, asked.text).not.toBe(true);
    };
    const leadPath = (await w.laptop.workspace.state()).sessions.find((s) => s.id === lead.id)!.worktreePath!;
    return { lead, leadPath, part, other, kept, tools, child, headThere, onOrigin, heard, ask };
  }

  it.each(['wake', 'record'] as const)('pushes the new commit, and merge_part brings it, after a merge (%s)', async (completion) => {
    const w = await world();
    const p = await merged(w);
    const first = p.headThere();
    await p.ask('commit two.txt', p.lead.id, completion === 'record' ? completion : undefined);
    await quiet(async () => (await p.kept()).head !== first, 'the second round is reported');
    expect(p.headThere()).not.toBe(first);
    expect(p.onOrigin()).toBe(p.headThere());
    expect(await p.kept()).toMatchObject({ head: p.headThere(), pushed: true, merge: { status: 'merged', head: first } });
    if (completion === 'wake') expect(p.heard()[0]!.text).toContain(partElsewhereReportLine('merge_part'));
    const again = await p.tools.mergePart({ session: p.part });
    expect(again.text).toMatch(new RegExp(`^Merged "Parser" \\(\`${p.child.branch}\` at ${p.headThere().slice(0, 7)}\\)`));
    expect(readFileSync(join(p.leadPath, 'two.txt'), 'utf8')).toBe('two.txt\n');
  });

  it('says a refused push in the report, and merge_part says the commit is not there instead of that nothing is new', async () => {
    const w = await world();
    const p = await merged(w);
    const first = p.onOrigin();
    const hook = join(w.r.origin, 'hooks', 'pre-receive');
    mkdirSync(join(w.r.origin, 'hooks'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // Asked only to record it: a push that failed is said at once all the same.
    await p.ask('commit two.txt', p.lead.id, 'record');
    await quiet(() => p.heard().length > 0, 'the asker hears of the failed push');
    expect(p.heard()[0]!.text).toMatch(/not on `origin`: Could not push/);
    expect(p.onOrigin()).toBe(first);
    expect(await p.kept()).toMatchObject({ head: p.headThere(), pushed: false });
    const refused = await p.tools.mergePart({ session: p.part });
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(new RegExp(`^${p.headThere().slice(0, 7)} of "Parser" is not on`)) });
    // Pushed after all with the next round, which made no commit of its own.
    rmSync(hook);
    await p.ask('Try again.');
    await quiet(async () => (await p.kept()).pushed === true, 'the next round pushes it');
    expect((await p.tools.mergePart({ session: p.part })).text).toMatch(/^Merged "Parser"/);
  });

  it('pushes nothing of a session folded under one here', async () => {
    const w = await world();
    const p = await merged(w);
    const first = p.onOrigin();
    await w.mini.workspace.updateElsewhere((r) => ({ ...r, parents: r.parents.map((x) => ({ ...x, foldId: 'fold-1' })) }));
    await p.ask('commit two.txt');
    await quiet(() => p.heard().length > 0, 'the asker hears');
    expect(p.headThere()).not.toBe(first);
    expect(p.onOrigin()).toBe(first);
    expect(p.heard()[0]!.text).not.toMatch(/origin/);
  });

  it('keeps the head for the session that started it when another one asked, which gains nothing by it', async () => {
    const w = await world();
    const p = await merged(w);
    await p.ask('commit two.txt', p.other);
    await quiet(() => p.heard().length > 0, 'the other session hears');
    expect(p.heard()[0]!.text).not.toMatch(/merge_part|Its commits are on/);
    expect(await p.kept()).toMatchObject({ intoId: p.lead.id, head: p.headThere(), pushed: true });
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === p.part)!.parentId).toBe(p.lead.id);
    expect(await w.laptop.runtime.delegation.hostFor(p.other).mergePart({ session: p.part })).toMatchObject({ isError: true });
    expect((await p.tools.mergePart({ session: p.part })).text).toMatch(/^Merged "Parser"/);
  });
});

describe('a designer on another computer that is asked for more', () => {
  const shots = (n: number) => [`screen-${n}-light.png`, `screen-${n}-dark.png`];
  const draw = async (turn: Turn, n: number) => {
    for (const name of shots(n)) {
      writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, n]));
      await turn.options.tools.sendFile({ path: name });
    }
    turn.emit({ type: 'message', id: `drawn-${n}`, text: `Drew screen ${n}.`, delta: '', done: true });
  };
  const designCards = (desk: Desk, id: string) => suggestionsIn(desk.runtime.overlay(id)?.messages ?? []).filter((c) => c.kind === 'design');
  const openCard = (desk: Desk, id: string) => designCards(desk, id).filter((c) => c.state === 'open');
  const names = (card: { payload: Record<string, unknown> }) => (card.payload.shots as { name: string }[]).map((s) => s.name);
  const look = 'Look at what it drew before you go on';

  /** A designer there whose first pass is on a card here. Told "screen n", it draws that screen. */
  async function drawn(w: World) {
    w.mini.fake.script = async (turn) => {
      const n = /screen (\d)/.exec(turn.text)?.[1];
      if (n) await draw(turn, Number(n));
    };
    let answer = '';
    const lead = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw screen 1', title: 'Checkout look', role: 'design', machine: 'Mac mini' }, { project: 'Shop', brief: 'Read the page.', title: 'Reader', worktree: 'own', role: 'build' }], name: 'Release', objective: 'Ship it' })).text;
    });
    await quiet(() => openCard(w.laptop, lead.id).length === 1, 'the first pass is on a card');
    const ids = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on?: string }[];
    const designer = ids.find((r) => r.on === 'Mac mini')!.id;
    const other = ids.find((r) => r.on !== 'Mac mini')!.id;
    const ask = async (message: string, by = lead.id, completion?: 'record') => {
      const asked = await w.laptop.runtime.delegation.hostFor(by).askSession({ session: designer, message, ...(completion ? { completion } : {}) });
      expect(asked.isError, asked.text).not.toBe(true);
    };
    const waiting = async () => (await w.mini.workspace.storedDetail(designer))?.designsUp ?? [];
    const warned = () => conversation(w.mini, designer).filter((m) => m.text.includes('not on a design review yet'));
    return { lead, designer, other, ask, waiting, warned };
  }

  it.each(['wake', 'record'] as const)('the pass it was asked for is on the review, and the session that started it is told to look, once (%s)', async (completion) => {
    const w = await world();
    const d = await drawn(w);
    await d.ask('Draw screen 2', d.lead.id, completion === 'record' ? completion : undefined);
    await quiet(() => newsFor(w.laptop, 'finished the turn you asked it for').length > 0, 'the asker hears');
    expect(openCard(w.laptop, d.lead.id)).toHaveLength(1);
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual([...shots(1), ...shots(2)]);
    const told = newsFor(w.laptop, 'finished the turn you asked it for');
    expect(told).toHaveLength(1);
    expect(told[0]!.text.split(look)).toHaveLength(2);
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(2);
    // Nothing is left to carry: a turn that draws nothing brings neither pass back as new.
    expect(await d.waiting()).toEqual([]);
    expect(d.warned()).toEqual([]);
  });

  it('asked by a third session: the card goes to the session that started it, once, and only that one is told to look', async () => {
    const w = await world();
    const d = await drawn(w);
    await d.ask('Draw screen 2', d.other);
    await quiet(() => newsFor(w.laptop, 'finished the turn you asked it for').length > 0 && names(openCard(w.laptop, d.lead.id)[0]!).length === 4, 'both hear');
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(2);
    expect(designCards(w.laptop, d.other)).toHaveLength(0);
    expect(newsFor(w.laptop, 'finished the turn you asked it for').map((t) => t.text.includes(look))).toEqual([false]);
    expect(newsFor(w.laptop, 'Your delegated session').filter((t) => t.text.includes(look))).toHaveLength(2);
  });

  it('a report that could not be held leaves the pass to the next turn, and says so', async () => {
    const w = await world();
    const d = await drawn(w);
    const reports = w.mini.runtime.elsewhereReports;
    const keep = vi.spyOn(reports, 'keep').mockRejectedValueOnce(new Error('disk full'));
    await d.ask('Draw screen 2');
    await quiet(() => d.warned().length === 1, 'the designer’s session says its screenshots wait');
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual(shots(1));
    expect(await d.waiting()).toHaveLength(1);
    keep.mockRestore();
    await d.ask('Draw screen 3');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 6, 'the next turn carries both');
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual([...shots(1), ...shots(2), ...shots(3)]);
    expect(await d.waiting()).toEqual([]);
  });

  it('a pass the user asked for there, which nobody here is told of, waits for the next report and says so', async () => {
    const w = await world();
    const d = await drawn(w);
    await w.mini.runtime.reply(d.designer, 'Draw screen 2');
    await quiet(() => d.warned().length === 1, 'the designer’s session says its screenshots wait');
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(1);
    // The designer's folder moves on while the pass waits: one picture deleted, the other drawn over.
    const folder = (await childThere(w.mini, d.designer))!.worktreePath!;
    rmSync(join(folder, 'screen-2-light.png'));
    writeFileSync(join(folder, 'screen-2-dark.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 99]));
    await d.ask('Anything else?');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 4, 'the next report carries it');
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(2);
    const carried = (openCard(w.laptop, d.lead.id)[0]!.payload.shots as { sessionId: string; ref: string }[]).slice(2);
    for (const s of carried) expect(readFileSync(w.laptop.runtime.attachments.file(s.sessionId, s.ref)!.path)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]));
    expect(await d.waiting()).toEqual([]);
  });

  it('a picture deleted before its turn ended is missing alone: the rest are on the card, which says so', async () => {
    const w = await world();
    const d = await drawn(w);
    const script = w.mini.fake.script!;
    w.mini.fake.script = async (turn) => {
      await script(turn);
      rmSync(join(turn.options.directory, 'screen-2-light.png'));
    };
    await d.ask('Draw screen 2');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 3, 'the rest arrives');
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual([...shots(1), 'screen-2-dark.png']);
    expect(openCard(w.laptop, d.lead.id)[0]!.reason).toContain('1 more could not be brought here.');
  });

  it('a report this computer no longer expects gives its pass back, to go with the next one', async () => {
    const w = await world();
    const d = await drawn(w);
    w.mini.fake.hold = true;
    await d.ask('Draw screen 2');
    await quiet(() => w.mini.fake.turns.some((t) => t.text.includes('screen 2')), 'the designer is at work');
    await w.laptop.workspace.updateElsewhere((r) => ({ ...r, expects: [] }));
    w.mini.fake.hold = false;
    w.mini.fake.turns.at(-1)!.done();
    await quiet(() => d.warned().length === 1, 'the designer’s session says its screenshots wait');
    expect(await d.waiting()).toHaveLength(1);
    await d.ask('Anything else?');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 4, 'the next report carries it');
    expect(await d.waiting()).toEqual([]);
  });
});

describe('load-based routing (worker-nodes.md section 19)', () => {
  const load = (cpu: number) => ({ load: { v: 1 as const, cpu, cores: 8, load1: null, memTotal: 100, memAvailable: 50 }, at: Date.now(), live: true });
  /** Both desks measured, the Mac mini's offers read, and routing on. */
  async function routing(here: number, there: number) {
    const w = await world();
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.elsewhere = { ...port, loadHere: () => load(here), loads: () => new Map([[w.mini.id(), load(there)]]) };
    vi.spyOn(w.laptop.workspace.accountOffers, 'view').mockResolvedValue({ [w.mini.id()]: { machine: { id: w.mini.id(), name: 'Mac mini' }, made: 0, offers: {
      here: 'Mac mini', allowed: true, agents: ['claude'], presets: [], start: { agent: 'claude', model: '', effort: '', fast: false, permission: 'auto' }, providers: [], missing: [], projects: [], can: ['mac', 'xcode'],
    } } });
    await w.laptop.runtime.loadRouting.set(true);
    return w;
  }
  const notices = (w: World, id: string) => JSON.stringify(w.laptop.runtime.recordOf(id)!.messages);

  it('sends a part that names no computer to the less busy one, pushed with no question, and says so afterwards', async () => {
    const w = await routing(0.9, 0.1);
    let result: ToolResult | undefined;
    const parent = await caller(w, async (turn) => {
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    const child = (await w.laptop.workspace.elsewhere()).children[0]!;
    expect(child?.machine.name, result?.text).toBe('Mac mini');
    await quiet(async () => (await childThere(w.mini, child.childId)) !== undefined, 'the child is on the Mac mini');
    const branch = git((await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!, 'branch', '--show-current');
    expect(git(w.r.origin, 'show', `${branch}:new.txt`)).toBe('work');
    expect(w.laptop.runtime.recordOf(parent.id)!.messages.some((m) => m.input?.tool === 'delegate')).toBe(false);
    expect(notices(w, parent.id)).toContain('the least busy computer that can take it (10% CPU, 50% of memory free)');
    expect(notices(w, parent.id)).toContain(`committed the changed files and pushed ${branch} to origin, to send work`);
  });

  it('keeps the part here, and pushes nothing, when this computer is the less busy one or routing is off', async () => {
    const w = await routing(0.1, 0.9);
    const delegate = async (turn: Turn) => void (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] }));
    await caller(w, delegate);
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    expect(git(w.r.origin, 'branch', '--list').split('\n')).toHaveLength(1);
  });

  it.each(['running', 'asking'] as const)('never commits what another session is writing in the worktree, %s: the part stays here, queued behind it', async (how) => {
    const w = await routing(0.9, 0.1);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let result: ToolResult | undefined;
    let named: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.text.includes('part of the task of the session')) {
        writeFileSync(join(turn.options.directory, 'half.txt'), 'half made\n');
        if (how === 'asking') turn.emit({ type: 'needs-input', request: { id: 'may-i', kind: 'approval', title: 'Run npm install?', detail: '', tool: 'Bash', options: [{ id: 'allow', label: 'Allow', role: 'allow' }] } });
        await held;
      } else if (turn.text === 'go') {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Restyle it.', title: 'Restyle', role: 'design', worktree: 'guest' }] });
      } else if (turn.text.endsWith('more')) {
        result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build it.', title: 'Build', role: 'build' }] });
      } else if (turn.text.endsWith('there')) {
        named = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build it.', title: 'Build', role: 'build', machine: 'Mac mini' }] });
      }
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    const tree = async () => (await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath ?? '';
    await until(async () => existsSync(join(await tree(), 'half.txt')), 'the guest has written half its work');
    await until(async () => (await w.laptop.workspace.state()).sessions.find((s) => s.hostId === parent.id)?.state === (how === 'asking' ? 'attention' : 'running'), 'the guest holds the worktree');
    const head = git(await tree(), 'rev-parse', 'HEAD');
    await w.laptop.runtime.reply(parent.id, 'more');
    await until(() => result !== undefined, 'the second delegate answered');
    expect(git(await tree(), 'rev-parse', 'HEAD')).toBe(head);
    expect(git(w.r.origin, 'branch', '--list').split('\n')).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    expect(result!.text).toContain('"Build"');
    expect(result!.text).toContain('waits after "Restyle"');
    expect(notices(w, parent.id)).not.toContain('runs on this computer');
    // One that names the computer is refused with the reason, and commits nothing either.
    await w.laptop.runtime.reply(parent.id, 'there');
    await until(() => named !== undefined, 'the third delegate answered');
    expect(named).toMatchObject({ isError: true, text: expect.stringContaining('"Restyle" is writing in this worktree now') });
    expect(git(await tree(), 'rev-parse', 'HEAD')).toBe(head);
    release();
    await w.laptop.settle();
  });

  it('two parts in worktrees of their own, one here and one there, start from the one commit of the changed files', async () => {
    const w = await routing(0.1, 0.09);
    let result: ToolResult | undefined;
    const parent = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      result = await turn.options.tools.delegate({ tasks: [
        { project: 'Shop', brief: 'Build one.', title: 'One', role: 'build', worktree: 'own' },
        { project: 'Shop', brief: 'Build two.', title: 'Two', role: 'build', worktree: 'own' },
      ] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    expect(result!.text).not.toContain('"started":false');
    const away = (await w.laptop.workspace.elsewhere()).children;
    const here = (await w.laptop.workspace.state()).sessions.filter((s) => s.ownWorktree);
    expect([away.length, here.length]).toEqual([1, 1]);
    const tree = (await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!;
    expect(git(tree, 'rev-list', '--count', 'origin/main..HEAD')).toBe('1');
    expect(here[0]!.ownWorktree!.from.sha).toBe(git(tree, 'rev-parse', 'HEAD'));
    expect(away[0]!.part!.from.sha).toBe(git(tree, 'rev-parse', 'HEAD'));
  });

  it('says the branch was pushed even when the other computer then refuses the start, and counts no start there', async () => {
    const w = await routing(0.9, 0.1);
    vi.spyOn(w.mini.runtime, 'start').mockRejectedValue(new Refused('The Mac mini is full.'));
    const parent = await caller(w, async (turn) => {
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] });
    });
    const branch = git((await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!, 'branch', '--show-current');
    expect(git(w.r.origin, 'show', `${branch}:new.txt`)).toBe('work');
    expect(notices(w, parent.id).split(`pushed ${branch} to origin, to send work`)).toHaveLength(2);
    expect(notices(w, parent.id)).toContain('“Tests” was sent to Mac mini, the least busy computer that can take it, but did not start: ');
    expect(notices(w, parent.id)).toContain('The Mac mini is full.');
    expect(w.laptop.runtime.loadRouting.starting(w.mini.id())).toBe(0);
  });

  it('counts a start only once it is approved and made, and an approval holds while only the CPU changes', async () => {
    const w = await routing(0.9, 0.1);
    const answers: ToolResult[] = [];
    w.laptop.fake.script = async (turn) => {
      if (turn.text === 'go' || turn.text === 'again') answers.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] }));
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'ask' });
    const open = () => w.laptop.runtime.overlay(parent.id)?.messages.map((m) => m.input).find((i) => i?.tool === 'delegate' && !i.resolved);
    await until(() => open() !== undefined, 'the first card');
    const first = open()!;
    await w.laptop.runtime.answer(parent.id, first.id, { optionId: first.options.at(-1)!.id });
    await w.laptop.settle();
    expect(w.laptop.runtime.loadRouting.starting(w.mini.id())).toBe(0);
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.elsewhere = { ...port, loads: () => new Map([[w.mini.id(), load(0.3)]]) };
    await w.laptop.runtime.reply(parent.id, 'again');
    await until(() => open() !== undefined, 'the second card');
    const second = open()!;
    // What a restart compares (`sameCard`): the destination and the branch, and no reading of the moment.
    expect(second.detail).toBe(first.detail);
    expect(second.detail).toContain('on Mac mini (least busy)');
    await w.laptop.runtime.answer(parent.id, second.id, { optionId: 'allow' });
    await until(() => answers.length === 2, 'the second delegate answered');
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(1);
    expect(w.laptop.runtime.loadRouting.starting(w.mini.id())).toBe(1);
  });

  it('sends an unrelated session that only the other computer can run from a base branch, and pushes nothing', async () => {
    const w = await routing(0.1, 0.9);
    vi.spyOn(w.laptop.runtime.loadRouting, 'can').mockResolvedValue(['linux']);
    let result: ToolResult | undefined;
    await caller(w, async (turn) => {
      git(w.r.laptop, 'checkout', '-q', '--detach');
      git(turn.options.directory, 'checkout', '-q', 'main');
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      result = await turn.options.tools.spawn({ project: 'Shop', brief: 'Run the iOS tests.', title: 'iOS', needs: ['xcode'] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    expect(result!.text).toContain('on Mac mini');
    expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
  });

  it.each(['kept off', 'edited', 'edited and kept off'] as const)('starts nothing there, commits nothing and pushes nothing when the project is %s while the card is open', async (what) => {
    const w = await routing(0.1, 0.09);
    let result: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.text !== 'go') return;
      result = await turn.options.tools.delegate({ tasks: [
        { project: 'Shop', brief: 'Build one.', title: 'One', role: 'build', worktree: 'own' },
        { project: 'Shop', brief: 'Build two.', title: 'Two', role: 'build', worktree: 'own' },
      ] });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'ask' });
    const open = () => w.laptop.runtime.overlay(parent.id)?.messages.map((m) => m.input).find((i) => i?.tool === 'delegate' && !i.resolved);
    await until(() => open() !== undefined, 'the card');
    expect(open()!.detail).toContain('on Mac mini');
    expect(open()!.detail).not.toContain('committed first');
    const tree = (await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!;
    const head = git(tree, 'rev-parse', 'HEAD');
    const edited = what !== 'kept off';
    if (edited) writeFileSync(join(tree, 'late.txt'), 'late\n');
    if (what !== 'edited') {
      const port = w.laptop.runtime.elsewhere!;
      w.laptop.runtime.elsewhere = { ...port, keptOff: () => [w.shopHere.id] };
    }
    await w.laptop.runtime.answer(parent.id, open()!.id, { optionId: 'allow' });
    await until(() => result !== undefined, 'the delegate answered');
    expect(result!.text).toContain(edited ? 'Files changed in this worktree after this was asked' : 'Shop is kept off Kestrel Connect');
    expect(git(tree, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    // Changed files refuse the whole call; a project kept off still has its part here.
    expect((await w.laptop.workspace.state()).sessions.filter((s) => s.ownWorktree)).toHaveLength(edited ? 0 : 1);
  });

  it('starts the part here from the commit that was pushed, whatever is edited while the push runs', async () => {
    const w = await routing(0.1, 0.09);
    const push = realPushGit.push;
    vi.spyOn(realPushGit, 'push').mockImplementationOnce(async (worktree, refspec) => {
      const done = await push(worktree, refspec);
      writeFileSync(join(worktree, 'late.txt'), 'late\n');
      return done;
    });
    const parent = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      await turn.options.tools.delegate({ tasks: [
        { project: 'Shop', brief: 'Build one.', title: 'One', role: 'build', worktree: 'own' },
        { project: 'Shop', brief: 'Build two.', title: 'Two', role: 'build', worktree: 'own' },
      ] });
    });
    const sessions = (await w.laptop.workspace.state()).sessions;
    const there = (await w.laptop.workspace.elsewhere()).children[0]!.part!.from.sha;
    expect(sessions.find((s) => s.ownWorktree)!.ownWorktree!.from.sha).toBe(there);
    expect(git(sessions.find((s) => s.id === parent.id)!.worktreePath!, 'status', '--porcelain')).toBe('?? late.txt');
  });
});
