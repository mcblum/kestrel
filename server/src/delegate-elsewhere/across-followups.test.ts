// A followup’s plan and its workflows run with another computer of the account, between two real desks.
import { Refused } from '@kestrel/agent-contract/core';
import { addFolder, setDefaultFolder } from '../project-store.ts';
import { FollowupsService, PLAN_HAS_ITEM } from '../followups/service.ts';
import { askOfPlan } from '../followups/held-ops.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import { FollowupRuns } from '../followups/runs.ts';
import { COMPLETE_ITEM } from '../followups/words.ts';
import { ask, reviewed, rowOf, runFromBeforePlans, saved, type PlanDesk } from '../followups/plan-test-support.ts';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ConnectDispatcher } from '../connect/dispatcher.ts';
import { laptopWindow, type Desk } from '../connect/link/two-desks.ts';
import { until } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import { acrossDesks, git, world, caller, childThere, quiet } from './across-test-support.ts';

acrossDesks();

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
