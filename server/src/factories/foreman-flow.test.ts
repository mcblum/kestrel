// A factory's foreman end to end, through the real runtime and the scripted test agents (factories/foreman.ts): what
// arrives is routed by the foreman to the right project and workflow and run to its end; the foreman asks and the user
// chooses on the card, or answers it back; it declines; a request spanning two projects is grouped as a workstream; a
// route outside the factory is refused; a foreman that never calls the tool, and none that can run, leave it to the user;
// a run is moved; a workflow is started by hand; an arrival waiting on the user outlives a restart; and one foreman
// session takes three arrivals in turn.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { choiceButton, ANSWER_BUTTON } from '@kestrel/factories';
import { FakeAgents } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { foremanTests, quiets, quiet, DESKTOP, IOS, oneStage, type ToolText, world, route } from './foreman-test-support.ts';

foremanTests();

describe("a factory's foreman", () => {
  it('routes what came in at one of two addresses to the right project and workflow, and the run goes to its end', async () => {
    const w = await world();
    w.foreman((turn) => (turn.text.includes('phone') ? route(turn, [{ project: 'iOS', workflow: 'iOS release' }]) : route(turn, [{ project: 'Desktop', workflow: 'Feature' }])));
    const id = await w.arrive('Ship the phone build with the new icon.', 'Releases');
    await w.arrive('Nothing yet', 'Errors').then(() => undefined);
    await quiet(async () => (await w.runs()).length === 2 && (await w.runs()).every((r) => r.state === 'ended'), 'both runs ended');
    const a = await w.arrival(id);
    expect(a).toMatchObject({ decision: 'routed', by: 'foreman', routes: [{ workflow: w.release.id, project: IOS }] });
    const run = (await w.runs()).find((r) => r.id === a.runs[0])!;
    expect(run).toMatchObject({ project: w.ios.id, state: 'ended', input: { arrival: id } });
    // Its session is the factory's foreman, read-only, and the run is led by it; it was told its factory's list.
    const [foreman] = await w.foremen();
    expect(foreman).toMatchObject({ purpose: 'foreman', foremanOf: w.factory });
    // Routed by it; led by a workspace lead of the run's own, so its stages share one branch (not the read-only foreman).
    expect(a.by).toBe('foreman');
    expect(run.lead).not.toBe(foreman!.id);
    const started = w.claude.starts[0]!.options;
    expect(started.instruction).toContain('You are the foreman of the factory "Kestrel"');
    expect(started.instruction).toContain('Phone things go to iOS.');
    expect(started.instruction).toContain(`iOS release (id ${w.release.id}, only ${IOS})`);
    expect(started.permission).toBe('readonly');
    expect(started.sessionTools).toContain('foreman_route');
    expect(w.said.texts[0]).toContain('Ship the phone build');
    expect(w.said.tool.every((t) => !t.isError)).toBe(true);
  });

  it('gives a routed run its own workspace lead before its first session stage, so what that stage commits is on the branch later stages check', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      name: 'Change', project: 'all', start: 'build',
      stages: {
        build: { does: { role: 'build' }, prompt: 'Make the change.', to: [{ stage: 'check' }] },
        check: { does: { command: 'git rev-parse --abbrev-ref HEAD' }, to: [{ stage: 'end', when: 'Checked', on: 'pass' }, { stage: 'end', when: 'Not checked', on: 'fail', as: 'failed' }] },
      },
      limits: { stages: 5, minutes: 60 },
    }, w.factory);
    w.codex.script = async (turn) => {
      await turn.options.tools.stageReport({ outcome: 'done', to: 'check', headline: 'Changed', summary: 'Changed.' });
    };
    w.foreman((turn) => route(turn, [{ project: 'Desktop', workflow: 'Change' }]));
    const arrival = await w.arrive('Raise the runner concurrency to 2.');
    await quiet(async () => (await w.runs()).some((r) => r.workflow.id === id && r.state === 'ended'), 'the run ended');
    const run = (await w.runs()).find((r) => r.workflow.id === id)!;
    expect((await w.arrival(arrival)).runs).toEqual([run.id]);
    const [foreman] = await w.foremen();
    expect(run.lead).not.toBe(foreman!.id);
    const sessions = (await w.workspace.state()).sessions;
    const lead = sessions.find((s) => s.id === run.lead)!;
    const build = sessions.find((s) => s.id === run.stages.build!.session)!;
    // The build stage worked in the run's lead's worktree, as its guest: not a worktree of its own.
    expect(lead.worktreePath).toEqual(expect.any(String));
    expect(build.worktreePath).toBeNull();
    expect(w.runtime.recordOf(build.id)?.guest?.hostId ?? build.hostId).toBe(lead.id);
    // The command after it ran on that same branch.
    expect(run.history.find((h) => h.stage === 'check')).toMatchObject({ outcome: 'passed' });
    expect(run.history.find((h) => h.stage === 'check')!.summary).toContain(lead.branch!);
  });

  it('offers only workflows that run here to the foreman and the user, names the others to the foreman, and rechecks manual answers', async () => {
    const w = await world();
    w.runtime.workflows.machine = () => 'desktop-id';
    w.runtime.workflowRunner.computerNames = () => ['Studio'];
    const remote = await w.runtime.workflows.save(null, { ...oneStage('Worker build'), on: ['Worker'] }, w.factory);
    const local = await w.runtime.workflows.save(null, { ...oneStage('Studio build'), on: ['studio'] }, w.factory);
    await w.runtime.workflows.save(w.release.id, { ...oneStage('iOS release', IOS), on: ['desktop-id'] }, w.factory);
    w.foreman(async turn => {
      w.said.tool.push(await route(turn, [{ project: DESKTOP, workflow: remote.id }]) as ToolText);
      return turn.options.tools.foremanRoute({ action: 'ask', question: 'Which build?' });
    });
    const id = await w.arrive('Build the new app');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked');
    const [foreman] = await w.foremen();
    const [card] = await w.cards(foreman!.id);
    // Named, so that the foreman asks the user instead of declining, but without the id it would be started by.
    const { instruction } = w.claude.starts[0]!.options;
    expect(instruction).toContain('- Worker build: runs on Worker');
    expect(instruction).not.toContain(remote.id);
    expect(w.said.tool[0]).toMatchObject({ isError: true, text: expect.stringContaining('runs on Worker') });
    const choices = card!.payload.choices as { workflow: string }[];
    expect(new Set(choices.map(c => c.workflow))).toEqual(new Set([w.feature.id, w.release.id, local.id]));
    await expect(w.runtime.foreman.answerFor(id, { project: DESKTOP, workflow: remote.id })).rejects.toThrow('runs on Worker');
    // A saved button may refer to a workflow that has since moved to another computer.
    const button = choiceButton(choices.findIndex(c => c.workflow === w.feature.id));
    await w.runtime.workflows.save(w.feature.id, { ...oneStage('Feature'), on: ['Worker'] }, w.factory);
    await expect(w.runtime.suggestions.answer(foreman!.id, card!.id, button)).rejects.toThrow('runs on Worker');
    expect((await w.arrival(id)).decision).toBe('asked');
    expect(await w.runs()).toEqual([]);
    await w.runtime.foreman.answerFor(id, { project: DESKTOP, workflow: local.id });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'local run ended');
    expect(await w.arrival(id)).toMatchObject({ decision: 'routed', routes: [{ workflow: local.id }] });
  });

  it('asks the user, who chooses on the card; the session waits on them meanwhile', async () => {
    const w = await world();
    w.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which app should take this?' }));
    const id = await w.arrive('Add search to the archive');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked');
    const [foreman] = await w.foremen();
    await quiet(async () => (await w.workspace.state()).sessions.find((s) => s.id === foreman!.id)?.state === 'attention', 'waits on the user');
    const [card] = await w.cards(foreman!.id);
    expect(card).toMatchObject({ state: 'open', title: 'Which app should take this?' });
    const pair = (card!.payload.choices as { project: string; workflow: string }[]).findIndex((c) => c.project === DESKTOP && c.workflow === w.feature.id);
    await w.runtime.suggestions.answer(foreman!.id, card!.id, choiceButton(pair));
    await quiet(async () => (await w.runs()).some((r) => r.state === 'ended'), 'the run ended');
    expect(await w.arrival(id)).toMatchObject({ decision: 'routed', by: 'you', routes: [{ project: DESKTOP, workflow: w.feature.id }] });
    expect((await w.cards(foreman!.id))[0]!.state).toBe('answered');
  });

  it("takes the user's typed answer back to the foreman as its next turn", async () => {
    const w = await world();
    w.foreman((turn) => (turn.text.includes('The phone one')
      ? route(turn, [{ project: IOS, workflow: 'Feature' }])
      : turn.options.tools.foremanRoute({ action: 'ask', question: 'Which app?' })));
    const id = await w.arrive('Add search to the archive');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked');
    const [foreman] = await w.foremen();
    const [card] = await w.cards(foreman!.id);
    await w.runtime.suggestions.answer(foreman!.id, card!.id, ANSWER_BUTTON, undefined, undefined, 'The phone one');
    await quiet(async () => (await w.arrival(id)).decision === 'routed', 'routed after the answer');
    expect(await w.arrival(id)).toMatchObject({ by: 'foreman', routes: [{ project: IOS }] });
    expect(w.claude.starts).toHaveLength(1);
  });

  it('declines with a reason; the red × on its question declines for the user', async () => {
    const w = await world();
    w.foreman((turn) => (turn.text.includes('spam')
      ? turn.options.tools.foremanRoute({ action: 'decline', reason: 'This is spam.' })
      : turn.options.tools.foremanRoute({ action: 'ask', question: 'Is this ours?' })));
    const spam = await w.arrive('Buy cheap spam now');
    await quiet(async () => (await w.arrival(spam)).decision === 'declined', 'declined');
    expect(await w.arrival(spam)).toMatchObject({ by: 'foreman', reason: 'This is spam.' });
    const other = await w.arrive('Something odd');
    await quiet(async () => (await w.arrival(other)).decision === 'asked', 'asked');
    const [foreman] = await w.foremen();
    const [card] = await w.cards(foreman!.id);
    await w.runtime.suggestions.dismiss(foreman!.id, card!.id);
    expect(await w.arrival(other)).toMatchObject({ decision: 'declined', by: 'you' });
    expect(await w.runs()).toEqual([]);
  });

  it('starts one run per project for a request spanning two, led by its session and grouped as a workstream', async () => {
    const w = await world();
    w.foreman((turn) => route(turn, [{ project: 'Desktop', workflow: 'Feature' }, { project: 'iOS', workflow: 'Feature' }]));
    const id = await w.arrive('Sync drafts between the desktop and the phone');
    await quiet(async () => (await w.runs()).length === 2 && (await w.runs()).every((r) => r.state === 'ended'), 'both ended');
    const a = await w.arrival(id);
    expect(a.runs).toHaveLength(2);
    expect(new Set((await w.runs()).map((r) => r.project))).toEqual(new Set([w.desktop.id, w.ios.id]));
    const [foreman] = await w.foremen();
    const state = await w.workspace.state();
    const workstream = state.workstreams.find((s) => s.sessionIds.includes(foreman!.id));
    expect(workstream).toBeDefined();
  });

  it('refuses a route outside the factory, naming what is allowed, and a second decision', async () => {
    const w = await world();
    w.foreman(async (turn) => {
      const outside = (await route(turn, [{ project: 'example.org/team/server', workflow: 'Feature' }])) as ToolText;
      w.said.tool.push(outside);
      const nest = (await route(turn, [{ project: 'Desktop', workflow: 'Pull request' }])) as ToolText;
      w.said.tool.push(nest);
      const ok = (await route(turn, [{ project: 'Desktop', workflow: 'Feature' }])) as ToolText;
      w.said.tool.push(ok);
      return turn.options.tools.foremanRoute({ action: 'decline', reason: 'Changed my mind.' });
    });
    const id = await w.arrive('Make it faster');
    await quiet(async () => (await w.arrival(id)).decision === 'routed', 'routed');
    const [outside, nest, ok, again] = w.said.tool;
    expect(outside).toMatchObject({ isError: true, text: expect.stringContaining('is not a project of Kestrel') });
    expect(outside!.text).toContain(`"Desktop" (${DESKTOP})`);
    expect(nest).toMatchObject({ isError: true, text: expect.stringContaining('is not a workflow of Kestrel') });
    expect(ok!.isError).toBeFalsy();
    expect(again).toMatchObject({ isError: true, text: expect.stringContaining('once per arrival') });
  });

  it('refuses foreman_route in any other session', async () => {
    const w = await world();
    let answer: ToolText | null = null;
    w.claude.script = async (turn) => {
      answer = (await turn.options.tools.foremanRoute({ action: 'decline', reason: 'x' })) as ToolText;
    };
    await w.runtime.start({ agent: 'claude', projectId: w.desktop.id, prompt: 'hello', permission: 'auto', byUser: true });
    await quiet(() => answer !== null, 'answered');
    expect(answer).toMatchObject({ isError: true, text: expect.stringContaining('only for a factory') });
  });

  it('reports a blocked routing call without repeating it or carrying the error into the next arrival', async () => {
    const w = await world();
    w.foreman(turn => {
      turn.emit({ type: 'tool', id: 'blocked', name: 'mcp__kestrel__foreman_route', status: 'failed',
        summary: 'Route request', detail: 'MCP tool call requires approval, but approval policy is never' });
    });
    const id = await w.arrive('Check the build');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'routing blocked');
    expect(w.said.texts).toHaveLength(1);
    expect((await w.arrival(id)).reason).toContain('approval');
    const [foreman] = await w.foremen();
    const [card] = await w.cards(foreman!.id);
    expect(card!.payload.question).toEqual((await w.arrival(id)).reason);
    expect(await w.runs()).toEqual([]);
    w.foreman(turn => route(turn, [{ project: 'Desktop', workflow: 'Feature' }]));
    const next = await w.arrive('A new request');
    await quiet(async () => (await w.arrival(next)).decision === 'routed', 'next request routed');
    expect(await w.runs()).toHaveLength(1);
  });

  it('is asked once more when it never calls the tool, then leaves the arrival to the user', async () => {
    const w = await world();
    w.foreman(() => undefined);
    const id = await w.arrive('Hmm');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked');
    expect(w.said.texts).toHaveLength(2);
    expect(w.said.texts[1]).toContain('ended without');
    expect((await w.arrival(id)).reason).toContain('no routing decision after two attempts');
    const [foreman] = await w.foremen();
    expect(await w.cards(foreman!.id)).toHaveLength(1);
  });

  it('goes to the next runner when one cannot run, and to the user when none can', async () => {
    const w = await world();
    w.claude.script = async () => {
      throw new Error('usage limit reached');
    };
    w.opencode.script = async () => {
      throw new Error('not signed in');
    };
    const id = await w.arrive('Anything');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked');
    expect(w.claude.starts).toHaveLength(1);
    expect(w.opencode.starts).toHaveLength(1);
    expect((await w.arrival(id)).reason).toContain('can run now (Boss, Backup)');
    const sessions = await w.foremen();
    const open = (await Promise.all(sessions.map((s) => w.cards(s.id)))).flat();
    expect(open).toHaveLength(1);
  });

  it.each([false, true])('moves a misplaced run (already stopped: %s)', async (stopped) => {
    const w = await world();
    // A workflow that waits at a gate before anything is built.
    await w.runtime.workflows.save(null, { name: 'Ask first', project: 'all', start: 'ask', stages: { ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } }, limits: { stages: 5, minutes: 60 } }, w.factory);
    w.foreman((turn) => route(turn, [{ project: 'Desktop', workflow: 'Ask first' }]));
    const id = await w.arrive('The phone crashes on launch');
    await quiet(async () => (await w.runs()).length === 1, 'started');
    const [first] = await w.runs();
    if (stopped) await w.runtime.workflowRunner.control(first!.id, { type: 'stop', reason: 'Stopped before moving.' });
    const moved = await w.runtime.foreman.move(first!.id, { project: 'iOS', workflow: 'iOS release' });
    await quiet(async () => (await w.runs()).find((r) => r.id === first!.id)?.state === 'stopped', 'the first stopped');
    await quiet(async () => (await w.runs()).find((r) => r.id === moved.id)?.state === 'ended', 'the moved run ended');
    const old = (await w.runs()).find((r) => r.id === first!.id)!;
    expect(old.reason).toContain(stopped ? 'Stopped before moving.' : 'Moved by you to iOS → iOS release.');
    expect(moved).toMatchObject({ project: w.ios.id, input: { arrival: id, movedFrom: first!.id } });
    expect(await w.arrival(id)).toMatchObject({ decision: 'routed', by: 'you', runs: [first!.id, moved.id], reason: expect.stringContaining('Moved by you') });
  });

  it('starts a workflow by hand, and takes a typed request to the foreman', async () => {
    const w = await world();
    w.foreman((turn) => route(turn, [{ project: 'iOS', workflow: 'Feature' }]));
    const byHand = await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Feature', text: 'Tidy the settings page' });
    expect(byHand).toMatchObject({ source: { kind: 'you' }, decision: 'routed', by: 'you', routes: [{ project: DESKTOP }] });
    expect(await w.runtime.foreman.said(w.factory)).toMatchObject({ session: null });
    const typed = await w.runtime.foreman.fromYou(w.factory, { text: 'Make the phone app faster' });
    expect(typed).toMatchObject({ source: { kind: 'you' }, decision: 'pending' });
    await quiet(async () => (await w.arrival(typed.id)).decision === 'routed', 'the foreman routed it');
    expect(await w.arrival(typed.id)).toMatchObject({ by: 'foreman', routes: [{ project: IOS }] });
    await expect(w.runtime.foreman.fromYou(w.factory, { project: 'example.org/team/server', workflow: 'Feature' })).rejects.toThrow('is not a project of Kestrel');
  });

  it('with "asks before every start" on, a start is a card first', async () => {
    const w = await world(memoryPersistence(), { foremanAsks: 'always' });
    w.foreman((turn) => route(turn, [{ project: 'iOS', workflow: 'Feature' }]));
    const id = await w.arrive('Dark mode on the phone');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked first');
    expect(await w.runs()).toEqual([]);
    const [foreman] = await w.foremen();
    const [card] = await w.cards(foreman!.id);
    expect(card!.buttons[0]).toMatchObject({ id: 'start', primary: true });
    await w.runtime.suggestions.answer(foreman!.id, card!.id, 'start');
    await quiet(async () => (await w.arrival(id)).decision === 'routed', 'started');
    expect(await w.arrival(id)).toMatchObject({ by: 'foreman', routes: [{ project: IOS }] });
  });

  it('an arrival waiting on the user is still there after a restart, and answered for the foreman by a route', async () => {
    const persistence = memoryPersistence();
    const first = await world(persistence);
    first.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which one?' }));
    const id = await first.arrive('Fix the crash');
    await quiet(async () => (await first.arrival(id)).decision === 'asked', 'asked');
    // A second runtime on the same store: nothing is asked again, the arrival still waits on the user.
    const again = new Workspace(persistence);
    const claude = new FakeAgents();
    const codex = new FakeAgents();
    quiets.push(again, claude, codex);
    codex.script = async (turn) => void (await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Built.' }));
    const runtime = new SessionRuntime(again, { claude: claude.adapter(), codex: codex.adapter(), opencode: new FakeAgents().adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-foreman-'))), { titleWait: () => Promise.resolve() });
    await turnFactoriesOn(runtime);
    await quiet(async () => (await again.arrivals.get(id))?.decision === 'asked', 'still asked');
    expect(claude.starts).toHaveLength(0);
    const answered = await runtime.foreman.answerFor(id, { project: 'Desktop', workflow: 'Feature' });
    expect(answered).toMatchObject({ decision: 'routed', by: 'you' });
  });

  it('takes three arrivals in turn in one foreman session', async () => {
    const w = await world();
    w.foreman((turn) => route(turn, [{ project: 'Desktop', workflow: 'Feature' }]));
    const ids = [await w.arrive('One'), await w.arrive('Two'), await w.arrive('Three')];
    await quiet(async () => (await Promise.all(ids.map(w.arrival))).every((a) => a.decision === 'routed'), 'all routed');
    expect(await w.foremen()).toHaveLength(1);
    expect(w.claude.starts).toHaveLength(1);
    expect(w.said.texts.filter((t) => !t.includes('(compaction)'))).toEqual([expect.stringContaining('One'), expect.stringContaining('Two'), expect.stringContaining('Three')]);
  });

  it('a request reaching a reused foreman whose worktree was removed checks it out again and is routed, never waiting on the user', async () => {
    const w = await world();
    w.foreman((turn) => turn.options.tools.foremanRoute({ action: 'decline', reason: 'Not now.' }));
    const first = await w.arrive('One');
    await quiet(async () => (await w.arrival(first)).decision === 'declined', 'first declined');
    const [foreman] = await w.foremen();
    const worktree = foreman!.worktreePath!;
    expect(existsSync(worktree)).toBe(true);
    // Everything on its branch pushed, as on a worker: its being a foreman is the only reason left to keep it.
    // (The test's origin is only an address, so the remote-tracking ref is set as a push would set it.)
    execFileSync('git', ['update-ref', `refs/remotes/origin/${foreman!.branch!}`, 'HEAD'], { cwd: worktree, stdio: 'ignore' });
    // The automatic clean-up keeps it now, idle and pushed, even forced and on a low disk.
    const pass = await w.runtime.autoCleanup.now({ ignoreIdle: true, force: true, untilFree: false });
    expect(pass.kept.map((k) => [k.sessionId, k.why])).toEqual([[foreman!.id, 'Kept: it is a factory’s foreman, which waits in it for requests.']]);
    expect(pass.removed).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    // A computer still holding one removed by an older Kestrel (restorable, as the clean-up removed it).
    await (w.runtime as unknown as { checkouts: { discardWorktree(id: string, deleteBranch: boolean, restorable: boolean): Promise<void> } }).checkouts.discardWorktree(foreman!.id, false, true);
    expect(existsSync(worktree)).toBe(false);
    const second = await w.arrive('Two');
    await quiet(async () => (await w.arrival(second)).decision !== 'pending', 'second decided');
    expect(await w.arrival(second)).toMatchObject({ decision: 'declined', by: 'foreman' });
    expect(await w.foremen()).toHaveLength(1);
    expect(existsSync(worktree)).toBe(true);
    expect(w.said.texts.filter((t) => !t.includes('(compaction)'))).toEqual([expect.stringContaining('One'), expect.stringContaining('Two')]);
  });

  it('starts a new foreman session for each arrival when the factory switches reuse off', async () => {
    const w = await world(memoryPersistence(), { foremanReuses: false });
    w.foreman((turn) => turn.options.tools.foremanRoute({ action: 'decline', reason: 'Not now.' }));
    const ids = [await w.arrive('One'), await w.arrive('Two')];
    await quiet(async () => (await Promise.all(ids.map(w.arrival))).every((a) => a.decision === 'declined'), 'both declined');
    expect(await w.foremen()).toHaveLength(2);
  });

  it('records a run a session started with workflow_start as an arrival of its making', async () => {
    const w = await world();
    let started: ToolText | null = null;
    w.claude.script = async (turn) => {
      if (turn.n === 1) started = (await turn.options.tools.workflowStart({ workflow: 'Feature', text: 'Tidy up' })) as ToolText;
    };
    await w.runtime.start({ agent: 'claude', projectId: w.desktop.id, prompt: 'Tidy up', permission: 'auto', byUser: true });
    await quiet(() => started !== null, 'started');
    expect(started!.isError).toBeFalsy();
    const arrivals = await w.workspace.arrivals.list();
    expect(arrivals).toEqual([expect.objectContaining({ factory: w.factory, source: expect.objectContaining({ kind: 'session' }), decision: 'routed', by: 'session' })]);
  });
});

describe("a factory's foreman with a workflow that has options", () => {
  const withOptions = {
    name: 'Triage',
    options: [{ id: 'urgency', label: 'Urgency', kind: 'choice', values: ['low', 'high'], default: 'low' }],
    start: 'build',
    stages: { build: { does: { role: 'build' }, prompt: 'Look at what came in.', to: [{ stage: 'end' }] } },
    limits: { stages: 5, minutes: 60 },
  };

  it('asks for workflow options when a manual routing choice provided none', async () => {
    const w = await world();
    await w.runtime.workflows.save(null, withOptions, w.factory);
    w.foreman(turn => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which workflow?' }));
    const id = await w.arrive('Inspect this request');
    await quiet(async () => (await w.arrival(id)).decision === 'asked');
    await w.runtime.foreman.answerFor(id, { project: 'Desktop', workflow: 'Triage' });
    const [run] = await w.runs();
    expect(run).toMatchObject({ state: 'waiting', startWait: { given: { urgency: 'low' } } });
    expect(w.codex.starts).toHaveLength(0);
    await w.runtime.workflowRunner.control(run!.id, { type: 'options', answers: { urgency: 'high' } });
    await quiet(async () => (await w.runs())[0]?.state === 'ended');
    expect(w.codex.turns[0]!.text).toContain('- Urgency: high');
  });

  it('is told the options, answers them in its start, and the run keeps them; a wrong answer is refused naming the option', async () => {
    const w = await world();
    await w.runtime.workflows.save(null, withOptions, w.factory);
    w.foreman(async (turn) => {
      const wrong = (await turn.options.tools.foremanRoute({ action: 'start', starts: [{ project: 'Desktop', workflow: 'Triage', options: { urgency: 'now' } }] })) as ToolText;
      expect(wrong).toMatchObject({ isError: true, text: expect.stringContaining('"Urgency" (urgency): one of "low", "high".') });
      return turn.options.tools.foremanRoute({ action: 'start', starts: [{ project: 'Desktop', workflow: 'Triage', options: { urgency: 'high' } }] });
    });
    const id = await w.arrive('The archive is down for everyone.');
    await quiet(async () => (await w.runs()).some((r) => r.state === 'ended'), 'the run ended');
    const run = (await w.runs()).find((r) => r.input.arrival === id)!;
    expect(run.options).toEqual({ urgency: 'high' });
    expect(w.claude.starts[0]!.options.instruction).toContain('Options: urgency (Urgency, choice: low | high, default "low")');
    expect(w.codex.turns[0]!.text).toContain('- Urgency: high');
  });

  it('with "asks before every start", the foreman\'s start waits on the person for its options once they let it go', async () => {
    const w = await world(memoryPersistence(), { foremanAsks: 'always' });
    await w.runtime.workflows.save(null, withOptions, w.factory);
    w.foreman((turn) => turn.options.tools.foremanRoute({ action: 'start', starts: [{ project: 'Desktop', workflow: 'Triage', options: { urgency: 'high' } }] }));
    const id = await w.arrive('The archive is slow.');
    await quiet(async () => (await w.arrival(id)).decision === 'asked', 'asked first');
    const [foreman] = await w.foremen();
    const [card] = await w.cards(foreman!.id);
    await w.runtime.suggestions.answer(foreman!.id, card!.id, (card!.buttons.find((b) => b.primary) ?? card!.buttons[0]!).id);
    await quiet(async () => (await w.arrival(id)).decision !== 'asked', 'decided');
    await quiet(async () => (await w.runs()).some((r) => r.input.arrival === id), 'the run');
    const run = (await w.runs()).find((r) => r.input.arrival === id)!;
    expect(run).toMatchObject({ state: 'waiting', at: null, startWait: { given: { urgency: 'high' } } });
  });
});
