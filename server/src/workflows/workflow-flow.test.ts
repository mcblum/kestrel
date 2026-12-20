// A workflow run end to end, through the real runtime and the scripted test agent (workflows/runner.ts with
// kestrel-host.ts): a lead session starts a run with workflow_start; its Build stage is a delegate child that
// reports with stage_report; a command in the lead's worktree fails, so the work loops back to Build in the same
// session; the gate is a card the user answers; the QA stage's verify_report is its report; the lead hears the end.
// The same workflow with a lower limit is stopped by it, and the lead hears why.
import { writeFileSync } from 'node:fs';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import { SessionRuntime } from '../runtime.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { depthOf, rootOf } from '@kestrel/agent-contract/tree';
import { Workspace } from '../workspace.ts';
import { GATE_KIND } from './gate-kind.ts';
import { ConnectDispatcher } from '../connect/dispatcher.ts';
import { connectLists } from '../connect/lists.ts';
import { CONNECT_OP_NAMES, deskOnly, CONNECT_PROTOCOL_VERSION, type ConnectResponse } from '@kestrel/agent-contract/shared/connect-ops';
import type { StateAnswer } from '../shared/connect-lists.ts';
import { turnFactoriesOn } from '../test-factories.ts';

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

/** Build, then the tests (passing once the second change is there), the gate, then QA; a failing test goes back to Build. */
const definition = (stages: number) => ({
  name: 'Fix it',
  start: 'build',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Fix what the input says.', to: [{ stage: 'tests' }] },
    tests: { does: { command: 'test -f form-2.ts' }, retries: 0, to: [{ stage: 'ship', when: 'pass', on: 'pass' }, { stage: 'build', when: 'fail', on: 'fail' }] },
    ship: { does: { gate: true }, prompt: 'Try it in the browser?', to: [{ stage: 'qa', when: 'Yes, try it' }, { stage: 'end', when: 'No, stop here' }] },
    qa: { does: { agent: 'Kestrel QA' }, prompt: 'Try the form.', retries: 0, to: [{ stage: 'end', when: 'it works', on: 'pass' }, { stage: 'build', when: 'a claim failed', on: 'fail' }] },
  },
  limits: { stages, minutes: 120 },
});

type ToolText = { text: string; isError?: boolean };

async function world(stages: number) {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-factory-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  // Its factory: agents and workflows belong to one (Factories design, section 16).
  const factory = await runtime.factories.create({ name: 'App', projects: ['example.org/team/app'] });
  await runtime.whoDoesWhat.set(who);
  const qa = await runtime.agentBook.addRole({ name: 'QA', kind: 'verify', about: 'Runs it and says what it saw' });
  await runtime.agentBook.create({ def: { name: 'Kestrel QA', role: qa.id, scope: 'all', runner: { agent: 'opencode', model: 'm-1', effort: '' }, fallbacks: [], servers: [], done: 'Every claim has a screenshot.', run: { command: 'pnpm dev', ready: 'it prints ready', url: 'http://localhost:5173' } }, text: 'Click everything.' });
  await runtime.workflows.save(null, definition(stages));
  const gates = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === GATE_KIND ? [m.suggestion] : [])) ?? [];
  const run = async () => (await runtime.workflows.view()).runs[0];
  return { workspace, claude, codex, opencode, runtime, project, factory, gates, run };
}

/** A Build turn: a change in the worktree it works in, then its stage report. */
async function builds(turn: Turn, reports: ToolText[]): Promise<void> {
  writeFileSync(join(turn.options.directory, `form-${turn.n}.ts`), `export const n = ${turn.n};\n`);
  turn.emit({ type: 'tool', id: `edit-${turn.n}`, name: 'Edit', summary: 'Edit form', status: 'finished', paths: [`form-${turn.n}.ts`] });
  reports.push((await turn.options.tools.stageReport({ outcome: 'done', to: 'tests', headline: 'Stage reported', summary: `Change ${turn.n} made.`, evidence: [`form-${turn.n}.ts`] })) as ToolText);
  turn.emit({ type: 'message', id: `b${turn.n}`, text: 'Done.', delta: '', done: true });
}

/** The QA stage: one claim that works, with its screenshot. */
async function tries(turn: Turn): Promise<void> {
  const shot = `seen-${turn.n}.png`;
  writeFileSync(join(turn.options.directory, shot), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
  await turn.options.tools.verifyReport({ claims: [{ claim: 'Saving keeps the draft', result: 'works', shots: [shot] }], summary: 'Tried it.' });
  turn.emit({ type: 'message', id: `v${turn.n}`, text: 'Reported.', delta: '', done: true });
}

describe('a workflow run through the runtime', () => {
  it.each([false, true])('returns a failed workflow to its local orchestrator only on delegated turns (byUser=%s)', async byUser => {
    const w = await world(20);
    w.claude.script = async turn => {
      if (turn.text === 'Coordinate') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Prepare' }] });
      if (turn.text === 'Run diagnostics') await turn.options.tools.workflowStart({ workflow: 'Inspect' });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Coordinate', permission: 'auto' });
    await quiet(async () => (await w.workspace.state()).links.some(l => l.parentId === parent.id), 'worker started');
    const worker = (await w.workspace.state()).links.find(l => l.parentId === parent.id)!.childId;
    await w.runtime.workflows.save(null, {
      name: 'Inspect', start: 'check',
      stages: { check: { does: { command: 'printf "Inspection failed"; exit 1' }, retries: 0, to: [{ stage: 'end', on: 'fail', as: 'failed' }] } },
    });
    await w.runtime.reply(worker, 'Run diagnostics', {}, { fromAgent: !byUser });
    await quiet(async () => (await w.run())?.state === 'ended', 'the workflow ended');
    const run = (await w.run())!;
    expect(w.runtime.recordOf(worker)!.messages.filter(m => m.text.includes(run.id))).toHaveLength(1);
    const reports = w.runtime.recordOf(parent.id)!.messages.filter(m => m.delegationReport?.markdown.includes(run.id));
    expect(reports).toHaveLength(byUser ? 0 : 1);
    if (!byUser) expect(reports[0]!.delegationReport?.markdown).toContain('Inspection failed');
  });

  it('starts workflow stages at the delegation limit without giving them extra delegation levels', async () => {
    const w = await world(20);
    const root = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Coordinate the check' });
    await w.runtime.idle(root.id);
    const task = { projectId: w.project.id, brief: 'Ordinary part' };
    const middle = (await w.workspace.delegate(root.id, [task])).children[0]!;
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Check the form', permission: 'auto', byUser: true });
    await w.claude.settled();
    await w.runtime.idle(lead.id);
    await w.workspace.foldSession(middle.id, lead.id);
    await w.runtime.workflows.save(null, {
      name: 'Check it', start: 'check',
      stages: {
        check: { does: { role: 'build' }, prompt: 'Check the form.', to: [{ stage: 'verify' }] },
        verify: { does: { agent: 'Kestrel QA' }, prompt: 'Verify the form.', to: [{ stage: 'end' }] },
      },
    });
    w.codex.script = async (turn) => {
      await turn.options.tools.stageReport({ outcome: 'done', to: 'verify', headline: 'Stage reported', summary: 'Checked.' });
    };
    w.opencode.script = tries;
    await w.runtime.workflowRunner.start('Check it', lead.id, 'Check the form.');
    await quiet(async () => ['ended', 'stopped'].includes((await w.run())!.state), 'the workflow finished');
    const run = (await w.run())!;
    expect(run).toMatchObject({ state: 'ended' });
    const { links } = await w.workspace.state();
    for (const stage of ['check', 'verify']) {
      const id = run.stages[stage]!.session!;
      expect(rootOf(id, links)).toBe(root.id);
      expect(depthOf(id, links)).toBe(2);
      await expect(w.workspace.delegate(id, [task])).rejects.toThrow('at most 2 levels deep');
    }
  });

  it('allows a workflow review action at the depth limit while a standalone review still counts', async () => {
    const w = await world(20);
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 1, maxLiveSessionsPerTree: 10 });
    await w.runtime.whoDoesWhat.set({ ...who, roles: { ...who.roles, review: 'astra' } });
    w.runtime.watchRequestAttention(new PullRequestStore(() => 0));
    const root = await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'Coordinate' });
    await w.runtime.idle(root.id);
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto' });
    await w.runtime.idle(lead.id);
    await w.workspace.foldSession(root.id, lead.id);
    await expect(w.runtime.startOwnReview(lead.id)).rejects.toThrow('at most 1 level deep');
    await w.runtime.workflows.save(null, {
      name: 'Review it', start: 'review',
      stages: { review: { does: { action: 'review' }, to: [{ stage: 'end' }] } },
    });
    w.codex.script = async turn => {
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Checked.' });
    };
    await w.runtime.workflowRunner.start('Review it', lead.id, 'Check the fix.');
    await quiet(async () => ['ended', 'stopped'].includes((await w.run())!.state), 'review finished');
    expect(await w.run()).toMatchObject({ state: 'ended' });
    const review = w.runtime.delegation.reviewOf(lead.id)!;
    expect(depthOf(review.reviewerId, (await w.workspace.state()).links)).toBe(1);
  });

  it('still counts a workflow stage against the live session limit', async () => {
    const w = await world(20);
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 2, maxLiveSessionsPerTree: 1 });
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Fix it' });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(async () => (await w.run())?.state === 'stopped', 'the live limit stopped the run');
    expect((await w.run())!.reason).toContain('at most 1 live session');
    expect(w.codex.starts).toHaveLength(0);
  });

  it.each(['disconnected', 'stopped'])('keeps a blocked stage report in the %s launcher’s conversation', async (state) => {
    const w = await world(20);
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Check the form', permission: 'auto' });
    await w.runtime.idle(lead.id);
    const rec = w.runtime.recordOf(lead.id)!;
    w.codex.script = async (turn) => {
      rec.handle = null;
      if (state === 'stopped') await w.workspace.setState(lead.id, 'done', 'Stopped', { stopped: true });
      await turn.options.tools.stageReport({ outcome: 'blocked', headline: 'Stage reported', summary: 'Missing the approved operation.' });
    };
    await w.runtime.workflowRunner.start('Fix it', lead.id, 'Check the form.');
    await quiet(async () => (await w.run())?.state === 'stopped', 'the stage reported a blocker');
    const stored = await w.workspace.storedDetail(lead.id);
    expect(stored?.messages.filter(m => m.text.includes('Missing the approved operation.'))).toHaveLength(1);
    expect(w.claude.turns.filter(t => t.text.includes('Missing the approved operation.'))).toHaveLength(state === 'stopped' ? 0 : 1);
    expect(rec.inbox).toHaveLength(state === 'stopped' ? 1 : 0);
  });

  it.each([
    { command: 'printf "Probe passed"', as: undefined, outcome: 'finished', output: 'Probe passed' },
    { command: 'printf "Probe failed"; exit 1', as: 'failed', outcome: 'failed', output: 'Probe failed' },
    { command: 'exit 1', as: undefined, outcome: 'stopped', output: 'exit 1' },
  ])('tells the lead when a command-only workflow $outcome', async ({ command, as, outcome, output }) => {
    const w = await world(20);
    await w.runtime.workflows.save(null, {
      name: 'Connection check',
      start: 'probe',
      stages: {
        probe: {
          does: { command },
          retries: 0,
          to: as ? [{ stage: 'end', on: 'fail', as }] : [{ stage: 'end' }],
        },
      },
    });
    let started: ToolText | undefined;
    w.claude.script = async (turn) => {
      if (turn.n === 1) started = (await turn.options.tools.workflowStart({ workflow: 'Connection check' })) as ToolText;
    };
    await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Check the connection.', permission: 'auto', byUser: true });
    const state = outcome === 'stopped' ? 'stopped' : 'ended';
    await quiet(async () => (await w.run())?.state === state, `the command-only run ${state}`);
    const run = (await w.run())!;
    expect(started?.isError).toBeFalsy();
    expect(Object.values(run.stages).every((stage) => !stage.session)).toBe(true);
    const ending = outcome === 'stopped' ? 'stopped at "' : `${outcome}.`;
    const said = `The run "Connection check" (${run.id}) ${ending}`;
    await quiet(() => w.claude.turns.some((turn) => turn.text.includes(said)), 'the lead told');
    const notices = w.claude.turns.filter((turn) => turn.text.includes(said));
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain(output);
  });

  it('reports a chained command outcome through the parent stage without waking its lead', async () => {
    const w = await world(20);
    await w.runtime.workflows.save(null, {
      name: 'Connection check',
      start: 'probe',
      stages: { probe: { does: { command: 'printf "Probe passed"' }, to: [{ stage: 'end' }] } },
    }, w.factory.id);
    await w.runtime.workflows.save(null, {
      name: 'Parent check',
      start: 'check',
      stages: {
        check: { does: { workflow: 'Connection check' }, to: [{ stage: 'gate' }] },
        gate: { does: { gate: true }, prompt: 'Continue?', to: [{ stage: 'end', when: 'Done' }] },
      },
    }, w.factory.id);
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Parent check' });
    };
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Check the connection.', permission: 'auto', byUser: true });
    await quiet(() => w.gates(lead.id).some((g) => g.state === 'open'), 'the parent has reached its gate');
    const runs = (await w.runtime.workflows.view()).runs;
    const child = runs.find((run) => run.workflow.name === 'Connection check')!;
    const parent = runs.find((run) => run.workflow.name === 'Parent check')!;
    expect(child.state).toBe('ended');
    expect(child.input.chain?.run).toBe(parent.id);
    expect(parent.history.find((step) => step.stage === 'check')?.summary).toContain(`The run "Connection check" (${child.id}) finished.`);
    expect(w.claude.turns).toHaveLength(1);
  });

  it('runs a loop, a command, a gate and a verify stage to its end, and tells the lead', async () => {
    const w = await world(20);
    const lead: string[] = [];
    let started: ToolText | null = null;
    const reports: ToolText[] = [];
    w.claude.script = async (turn) => {
      lead.push(turn.text);
      if (turn.n === 1) started = (await turn.options.tools.workflowStart({ workflow: 'Fix it', text: 'The form loses the draft.' })) as ToolText;
    };
    w.codex.script = (turn) => builds(turn, reports);
    w.opencode.script = (turn) => tries(turn);
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => w.gates(session.id).some((g) => g.state === 'open'), 'the gate');
    expect(started!.text).toContain('Started run');
    // Build ran twice in one session: the command failed after the first change and passed after the second.
    expect(w.codex.starts).toHaveLength(1);
    expect(w.codex.turns).toHaveLength(2);
    expect(w.codex.turns[0]!.text).toContain('The form loses the draft.');
    expect(w.codex.turns[0]!.text).toContain('commit that work on the run’s branch before reporting');
    expect(w.codex.turns[1]!.text).toContain('Exit');
    expect(reports.every((r) => !r.isError)).toBe(true);
    expect((await w.run())).toMatchObject({ state: 'waiting', at: 'ship' });

    const gate = w.gates(session.id).find((g) => g.state === 'open')!;
    expect(gate.buttons.map((b) => b.label)).toEqual(['Yes, try it', 'No, stop here']);
    await w.runtime.suggestions.answer(session.id, gate.id, gate.buttons[0]!.id);
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(run.history.map((h) => `${h.stage}:${h.outcome}:${h.to}`)).toEqual([
      'build:done:tests', 'tests:exited:build', 'build:done:tests', 'tests:passed:ship', 'ship:answered:qa', 'qa:done:end',
    ]);
    // QA's claims were its report, and they are shown on the verify card, settled with where the run went.
    const verifyCards = w.runtime.overlay(session.id)?.messages.flatMap((m) => (m.suggestion?.kind === 'verify' ? [m.suggestion] : [])) ?? [];
    expect(verifyCards.map((c) => ({ state: c.state, line: c.line }))).toEqual([{ state: 'answered', line: 'The run went on to its end' }]);
    await quiet(() => lead.some((t) => t.includes('finished')), 'the lead told');
  });

  it('after a restart, a gate that waits with no card in the conversation gets its card, and one with its card gets no second', async () => {
    const w = await world(20);
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Fix it', text: 'The form loses the draft.' });
    };
    w.codex.script = (turn) => builds(turn, []);
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => w.gates(session.id).some((g) => g.state === 'open'), 'the gate');
    const open = () => w.gates(session.id).filter((g) => g.state === 'open');
    // The card is there: a restart raises no second one.
    await w.runtime.workflowRunner.boot();
    expect(open()).toHaveLength(1);
    // Kestrel stopped after the run began to wait and before its card was raised: there is none.
    const first = open()[0]!;
    w.runtime.suggestions.replace({ ...first, state: 'expired', answeredAt: 1, line: 'Never raised' });
    expect(open()).toEqual([]);
    await w.runtime.workflowRunner.boot();
    await quiet(() => open().length === 1, 'the gate raised again');
    expect(open()[0]!.id).not.toBe(first.id);
    expect(open()[0]!.buttons.map((b) => b.label)).toEqual(['Yes, try it', 'No, stop here']);
    expect(await w.run()).toMatchObject({ state: 'waiting', at: 'ship' });

    // Kestrel stopped after the run moved on to this gate and before the card of the step before was closed: the only
    // open card is the start options', and the gate has none. The gate's card is raised and the stale one closed.
    const second = open()[0]!;
    w.runtime.suggestions.replace({ ...second, payload: { ...second.payload, stage: '', stageName: 'Start options', choices: [], given: {}, options: true } });
    expect(open()).toHaveLength(1);
    await w.runtime.workflowRunner.boot();
    await quiet(() => open().some((g) => g.payload.stage === 'ship'), 'the gate raised over the stale options card');
    expect(open()).toHaveLength(1);
    expect(open()[0]!.payload).toMatchObject({ stage: 'ship' });
    expect(w.gates(session.id).find((g) => g.id === second.id)).toMatchObject({ state: 'expired', line: 'Asked again' });
  });

  it('shows untried claims and takes the failure way even when QA also calls stage_report with done', async () => {
    const w = await world(20);
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Fix it', text: 'The form loses the draft.' });
    };
    w.codex.script = (turn) => builds(turn, []);
    w.opencode.script = async (turn) => {
      await turn.options.tools.verifyReport({ claims: [{ claim: 'Saving keeps the draft', result: 'could not try', note: 'There is no browser backend.' }] });
      await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'It passed.' });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => w.gates(session.id).some((g) => g.state === 'open'), 'the gate');
    const gate = w.gates(session.id).find((g) => g.state === 'open')!;
    await w.runtime.suggestions.answer(session.id, gate.id, gate.buttons[0]!.id);
    await quiet(async () => (await w.run())?.history.some((step) => step.stage === 'qa' && step.outcome === 'failed') === true, 'QA fails');
    const card = w.runtime.overlay(session.id)?.messages.find((m) => m.suggestion?.kind === 'verify')?.suggestion;
    expect(card).toMatchObject({ state: 'answered', line: 'The run went on to "build"' });
    expect(JSON.stringify(card?.payload)).toContain('There is no browser backend');
  });

  it('a phone reads the workflow and its run, answers the gate as it answers every card, and has nothing else to ask', async () => {
    const w = await world(20);
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Fix it', text: 'The form loses the draft.' });
    };
    w.codex.script = (turn) => builds(turn, []);
    w.opencode.script = (turn) => tries(turn);
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(() => w.gates(session.id).some((g) => g.state === 'open'), 'the gate');
    const pushes: unknown[] = [];
    const desk = new ConnectDispatcher({ workspace: w.workspace, runtime: w.runtime, deviceId: 'mac-1', here: 'Studio', send: (frame) => void pushes.push(frame), lists: connectLists(w.runtime.reviewPrefs, null, null), keptOff: () => [], desk: { kindOf: (d) => (d === 'phone-1' ? 'phone' : null) } });
    let n = 0;
    const ask = async (op: string, args: Record<string, unknown> = {}): Promise<ConnectResponse> => (await desk.receive({ v: CONNECT_PROTOCOL_VERSION, from: 'phone-1', to: 'mac-1', kind: 'request', id: `q${++n}`, body: { op, args } }))!.body;
    try {
      const read = await ask('state.read');
      expect(read.ok).toBe(true);
      const { workflows } = (read as { ok: true; result: StateAnswer }).result;
      expect(workflows!.workflows).toMatchObject([{ name: 'Fix it', start: 'build', stages: [{ id: 'build', kind: 'role' }, { id: 'tests', kind: 'command' }, { id: 'ship', kind: 'gate' }, { id: 'qa', kind: 'agent' }], missed: 0 }]);
      expect(workflows!.runs).toMatchObject([{ workflow: { name: 'Fix it' }, state: 'waiting', at: { id: 'ship' }, lead: session.id }]);
      // Never a prompt, what came in, or a hook.
      // The run a session started is an arrival of its making, told by its first line only (shared/phone-workflows.ts).
      expect(workflows!.arrivals).toMatchObject([{ firstLine: 'The form loses the draft.', decision: 'routed' }]);
      expect(JSON.stringify({ ...workflows, arrivals: [] })).not.toContain('The form loses the draft.');
      expect(JSON.stringify(workflows)).not.toContain('Fix what the input says.');

      const gate = w.gates(session.id).find((g) => g.state === 'open')!;
      expect(await ask('suggestion.answer', { sessionId: session.id, suggestionId: gate.id, button: gate.buttons[1]!.id })).toMatchObject({ ok: true });
      await quiet(async () => (await w.run())?.state === 'ended', 'the end');
      expect((await w.run())!.history.at(-1)).toMatchObject({ stage: 'ship', outcome: 'answered', to: 'end' });

      // Nothing about a workflow or a run is an operation a phone may ask: it is refused, with the reason.
      expect(CONNECT_OP_NAMES.filter((op) => /^(factory|factories|workflow|workflows|run)\./.test(op) && !deskOnly(op))).toEqual([]);
      for (const op of ['factory.start', 'workflow.stop', 'workflow.retry']) expect(await ask(op, { runId: 'w' })).toMatchObject({ ok: false, reason: expect.any(String) });
    } finally {
      desk.close();
    }
  });

  it('stops the same workflow at its limit and tells the lead why', async () => {
    const w = await world(2);
    const lead: string[] = [];
    w.claude.script = async (turn) => {
      lead.push(turn.text);
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Fix it', text: 'The form loses the draft.' });
    };
    w.codex.script = (turn) => builds(turn, []);
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Fix the form', permission: 'auto', byUser: true });
    await quiet(async () => (await w.run())?.state === 'stopped', 'stopped');
    expect((await w.run())!.reason).toContain('limit of 2 stages');
    expect(w.codex.turns).toHaveLength(1);
    await quiet(() => lead.some((t) => t.includes('stopped')), 'the lead told');
    expect(w.gates(session.id)).toEqual([]);
  });
});
