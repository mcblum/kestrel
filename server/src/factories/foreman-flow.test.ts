import { createKestrelServer } from '../http.ts';
import { execFileSync } from 'node:child_process';
import type { Run as WorkflowRun } from '@kestrel/agent-contract/workflows';
import { publishStoreLaunch, storeBin } from './store-launch.ts';
import { newLaunchToken } from '../security.ts';
// A factory's foreman end to end, through the real runtime and the scripted test agents (factories/foreman.ts): what
// arrives is routed by the foreman to the right project and workflow and run to its end; the foreman asks and the user
// chooses on the card, or answers it back; it declines; a request spanning two projects is grouped as a workstream; a
// route outside the factory is refused; a foreman that never calls the tool, and none that can run, leave it to the user;
// a run is moved; a workflow is started by hand; an arrival waiting on the user outlives a restart; and one foreman
// session takes three arrivals in turn.
import { existsSync, mkdirSync, unlinkSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPIRED_RELEASE_RETRY_MS, RETRY_WORKSPACE_GONE } from '../workflows/runner.ts';
import { addFolder, setDefaultFolder } from '../project-store.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { Intake } from '../workflows/inputs/intake.ts';
import { SessionRuntime } from '../runtime.ts';
import { arrivalId, type ArrivalRecord } from '@kestrel/agent-contract/sessions';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { FOREMAN_KIND, choiceButton, ANSWER_BUTTON } from '@kestrel/factories';
import { linkComputers } from './test-link.ts';
import { KEPT_FOR_RETRY } from '@kestrel/agent-contract/delegation';
import { sessionTickets } from '../tickets/session.ts';
import { fakeTicketSource } from '../tickets/sources/fake.ts';
import { TicketStore } from '../tickets/store.ts';
import { syncTickets } from '../tickets/sync.ts';
import { FAILED_RUN_DAYS_DEFAULT, type Run } from '@kestrel/agent-contract/workflows';
import { factoriesRoute } from './routes.ts';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import type { Persistence } from '../persistence/types.ts';
import { turnFactoriesOn } from '../test-factories.ts';

/** The default time a failed scheduled run keeps its worktree. */
const RETRY_WORKSPACE_KEEP_MS = FAILED_RUN_DAYS_DEFAULT * 24 * 60 * 60 * 1000;

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const DESKTOP = 'example.org/team/desktop';
const IOS = 'example.org/team/ios';

const who: WhoDoesWhat = {
  presets: [
    { id: 'boss', name: 'Boss', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', fast: false },
    { id: 'backup', name: 'Backup', agent: 'opencode', model: 'm-1', effort: '', fast: false },
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
  ],
  roles: { design: null, build: 'astra', review: null },
  orchestrate: 'boss',
  orchestrators: ['boss', 'backup'],
  instruction: '',
};

const oneStage = (name: string, project = 'all') => ({ name, project, start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build what came in.', to: [{ stage: 'end' }] } }, limits: { stages: 5, minutes: 60 } });

type ToolText = { text: string; isError?: boolean };
type Route = (turn: Turn) => Promise<unknown> | unknown;

async function world(persistence: Persistence = memoryPersistence(), settings: { foremanAsks?: 'always' | 'unsure'; foremanReuses?: boolean } = {}) {
  const workspace = new Workspace(persistence);
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-foreman-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, { titleWait: () => Promise.resolve() });
  await turnFactoriesOn(runtime);
  const desktop = await runtime.registerProject(makeRepoWithOrigin('desktop'), 'Desktop');
  const ios = await runtime.registerProject(makeRepoWithOrigin('ios'), 'iOS');
  await runtime.whoDoesWhat.set(who);
  const { id: factory } = await runtime.factories.create({ name: 'Kestrel', purpose: 'Everything Kestrel', projects: [DESKTOP, IOS], foreman: { instructions: 'Phone things go to iOS.' }, ...(Object.keys(settings).length ? { settings } : {}) });
  const feature = await runtime.workflows.save(null, oneStage('Feature'), factory);
  const release = await runtime.workflows.save(null, oneStage('iOS release', IOS), factory);
  // Every Build stage reports and ends its run.
  codex.script = async (turn) => {
    await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Built.' });
  };
  const said: { tool: ToolText[]; texts: string[] } = { tool: [], texts: [] };
  /** The foreman's turns: each answers with what `route` does, its tool's answers kept. */
  const foreman = (route: Route) => {
    claude.script = async (turn) => {
      said.texts.push(turn.text);
      if (turn.text.includes('(compaction)')) return;
      const answer = await route(turn);
      if (answer) said.tool.push(answer as ToolText);
    };
  };

  let n = 0;
  /** Something arrives at one of the factory's addresses, recorded as the intake records it. */
  const arrive = async (text: string, address = 'Inbox'): Promise<string> => {
    const key = `k${++n}`;
    const a: ArrivalRecord = { id: arrivalId(factory, key), factory, key, source: { kind: 'hook', name: address, input: `in-${address}`, label: `the address ${address}` }, text, data: {}, repository: null, at: Date.now() + n, updatedAt: Date.now() + n, machine: runtime.workflows.machine(), decision: 'pending', by: null, reason: null, routes: [], runs: [] };
    await workspace.arrivals.change(a.id, () => ({ write: a, answer: undefined }));
    return a.id;
  };
  const arrival = async (id: string) => (await workspace.arrivals.get(id))!;
  const foremen = async () => (await workspace.state()).sessions.filter((s) => s.purpose === 'foreman');
  const cards = async (sessionId: string) => (await runtime.suggestions.cardsIn(sessionId)).filter((c) => c.kind === FOREMAN_KIND);
  const runs = async () => (await runtime.workflows.view()).runs;
  return { workspace, runtime, dataDir, claude, codex, opencode, desktop, ios, factory, feature, release, foreman, arrive, arrival, foremen, cards, runs, said };
}

const route = (turn: Turn, starts: { project: string; workflow: string }[]) => turn.options.tools.foremanRoute({ action: 'start', starts });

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

  it('offers only workflows that run here to the foreman and the user, and rechecks manual answers', async () => {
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
    expect(w.claude.starts[0]!.options.instruction).not.toContain('Worker build');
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

  // Matt, 2026-12-20: no operation is only for the computer that holds the item. An answer on an arrival another
  // computer took, a move of its run and a workflow started by hand that runs only elsewhere go through the funnel
  // (`arrival.answer`, `run.move`, `run.start`) to that computer, which refuses what it does not hold.
  describe('from another computer of the account', () => {
    async function pair() {
      const desk = await world();
      const other = await world();
      const link = linkComputers({ runtime: desk.runtime, id: 'desk-a', name: 'Desk A' }, { runtime: other.runtime, id: 'desk-b', name: 'Desk B' });
      /** An arrival record as it reaches the other computer. */
      const travel = async (id: string) => {
        const a = await desk.arrival(id);
        await other.workspace.arrivals.change(a.id, () => ({ write: a, answer: undefined }));
      };
      const asked = () => link.asked.map(({ to, op, args }) => ({ to, op, args }));
      /** The account's factories and workflows as they reach the other computer: the same ids, kept in its own books. */
      const sync = async () => {
        for (const book of ['factories', 'workflows', 'agents'] as const) await other.workspace[book].saveBook(await desk.workspace[book].book(), await other.workspace[book].book());
      };
      return { desk, other, link, travel, asked, sync };
    }
    /** What the page sends: the route's own body, through the factories route as the window calls it. */
    const answer = (w: Awaited<ReturnType<typeof world>>, id: string, body: Record<string, unknown>) =>
      factoriesRoute(['api', 'factories', w.factory, 'arrivals', id, 'answer'], 'POST', async () => body, w.runtime.factories, undefined,
        { fromYou: (f, b) => w.runtime.foreman.fromYou(f, b), startByHand: (f, b) => w.runtime.foreman.startByHand(f, b), perform: (op, args, opts) => w.runtime.held.perform(op, args, opts) });

    it('answers an arrival the other computer took, done there', async () => {
      const { desk, other, travel, asked } = await pair();
      desk.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which project?' }));
      const id = await desk.arrive('Build the new app');
      await quiet(async () => (await desk.arrival(id)).decision === 'asked', 'asked');
      await travel(id);
      await answer(other, id, { project: 'Desktop', workflow: 'Feature' });
      expect(asked()).toEqual([{ to: 'desk-a', op: 'arrival.answer', args: { arrival: id, project: 'Desktop', workflow: 'Feature' } }]);
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended on the computer that took it');
      expect(await desk.arrival(id)).toMatchObject({ decision: 'routed', by: 'you' });
      expect(await other.runs()).toEqual([]);
      // The computer asked never passes it on again.
      await expect(other.runtime.held.receive('arrival.answer', { arrival: id, decline: true }, 'desk-a')).rejects.toThrow('not on this computer');
    });

    it('declines an arrival the other computer took, done there', async () => {
      const { desk, other, travel } = await pair();
      desk.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which project?' }));
      const id = await desk.arrive('Something unclear');
      await quiet(async () => (await desk.arrival(id)).decision === 'asked', 'asked');
      await travel(id);
      await answer(other, id, { decline: 'Not for us.' });
      expect(await desk.arrival(id)).toMatchObject({ decision: 'declined', by: 'you', reason: 'Not for us.' });
    });

    it('moves a run of the other computer, done there', async () => {
      const { desk, other, travel, asked } = await pair();
      await desk.runtime.workflows.save(null, { name: 'Ask first', project: 'all', start: 'ask', stages: { ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } }, limits: { stages: 5, minutes: 60 } }, desk.factory);
      desk.foreman((turn) => route(turn, [{ project: 'Desktop', workflow: 'Ask first' }]));
      const id = await desk.arrive('The phone crashes on launch');
      await quiet(async () => (await desk.runs()).length === 1, 'started');
      const [first] = await desk.runs();
      await travel(id);
      await other.workspace.runs.put(first!);
      const moved = await other.runtime.held.perform('run.move', { run: first!.id, project: 'iOS', workflow: 'iOS release' }) as Run;
      expect(asked()).toEqual([{ to: 'desk-a', op: 'run.move', args: { run: first!.id, project: 'iOS', workflow: 'iOS release' } }]);
      expect(moved).toMatchObject({ project: desk.ios.id, input: { arrival: id, movedFrom: first!.id } });
      await quiet(async () => (await desk.runs()).find((r) => r.id === moved.id)?.state === 'ended', 'the moved run ended');
    });

    it('starts by hand a workflow that runs only on the other computer, there', async () => {
      const { desk, other, asked, sync } = await pair();
      await desk.runtime.workflows.save(null, { ...oneStage('Desk build'), on: ['Desk A'] }, desk.factory);
      await sync();
      const a = await other.runtime.foreman.startByHand(desk.factory, { project: 'Desktop', workflow: 'Desk build', text: 'Build it' });
      expect(asked()).toEqual([{ to: 'desk-a', op: 'run.start', args: { factory: desk.factory, workflow: 'Desk build', project: 'Desktop', text: 'Build it' } }]);
      expect(a).toMatchObject({ decision: 'routed', by: 'you', machine: 'desk-a' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended where the workflow runs');
      expect(await other.runs()).toEqual([]);
      // The computer asked refuses a workflow that does not run there.
      await expect(other.runtime.held.receive('run.start', { factory: desk.factory, workflow: 'Desk build', project: 'Desktop' }, 'desk-a')).rejects.toThrow('That workflow does not run on this computer.');
    });

    /**
     * A session on the other computer that starts `workflow` with workflow_start on its first turn: what the tool
     * answered, and the texts of its later turns (what it is told, which wakes it as a local lead is woken).
     */
    async function leadOn(w: Awaited<ReturnType<typeof world>>, agent: 'claude' | 'codex' | 'opencode', workflow: string) {
      const told: string[] = [];
      let started: ToolText | null = null;
      w[agent].script = async (turn) => {
        if (!started) started = (await turn.options.tools.workflowStart({ workflow, text: 'Build it' })) as ToolText;
        else told.push(turn.text);
      };
      const session = await w.runtime.start({ agent, projectId: w.desktop.id, prompt: 'Build it', permission: 'auto', byUser: true });
      await quiet(() => started !== null, 'started');
      return { session, told, started: () => started! };
    }
    const deskGate = { name: 'Desk gate', project: 'all', start: 'ask', on: ['Desk A'], limits: { stages: 5, minutes: 60 },
      stages: { ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'build', when: 'Yes' }] }, build: { does: { role: 'build' }, prompt: 'Build what came in.', to: [{ stage: 'end' }] } } };
    const gateCards = async (w: Awaited<ReturnType<typeof world>>, session: string, run: string) =>
      (await w.runtime.suggestions.cardsIn(session)).filter((c) => c.kind === 'factory-gate' && c.payload.runId === run);

    // Matt, 2026-12-20: the session that asked leads the run on the other computer exactly as one started here.
    it('starts with workflow_start a workflow that runs only on the other computer, which reports its end to the session, for all three agents', async () => {
      for (const agent of ['claude', 'codex', 'opencode'] as const) {
        const { desk, other, asked, sync } = await pair();
        await desk.runtime.workflows.save(null, { ...oneStage('Desk build'), on: ['Desk A'] }, desk.factory);
        await sync();
        // The other computer's Build stage would be codex: only its first turn starts the run.
        const lead = await leadOn(other, agent, 'Desk build');
        expect(lead.started().text).toMatch(/^Started run .+ of "Desk build" \(version 1\) on Desk A, a computer it runs on\. You lead it as a run started here/);
        await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended where the workflow runs');
        const [run] = await desk.runs();
        expect(run!.input).toMatchObject({ kind: 'session', session: lead.session.id, leadOn: 'desk-b' });
        expect(asked()[0]).toEqual({ to: 'desk-a', op: 'run.start', args: { factory: desk.factory, workflow: 'Desk build', project: DESKTOP, text: 'Build it', lead: { session: lead.session.id, title: expect.any(String) } } });
        await quiet(() => lead.told.length > 0, 'the lead was told');
        expect(lead.told[0]).toContain(`The run "Desk build" (${run!.id}) finished.`);
        // As a local lead's: the run's cards taken down at its end, then the report.
        expect(asked().filter((a) => a.op === 'run.lead').map(({ to, args }) => [to, args.session, args.run, args.event])).toEqual([['desk-b', lead.session.id, run!.id, 'close'], ['desk-b', lead.session.id, run!.id, 'tell']]);
        expect(await other.runs()).toEqual([]);
        expect((await desk.workspace.elsewhere()).leadOutbox ?? []).toEqual([]);
      }
    });

    it('shows the run\'s gate in the lead\'s conversation on the other computer, takes its answer there, and reports the end', async () => {
      const { desk, other, sync } = await pair();
      await desk.runtime.workflows.save(null, deskGate, desk.factory);
      await sync();
      const lead = await leadOn(other, 'claude', 'Desk gate');
      await quiet(async () => (await desk.runs())[0]?.state === 'waiting', 'waiting at the gate');
      const [run] = await desk.runs();
      await quiet(async () => (await gateCards(other, lead.session.id, run!.id)).length === 1, 'the gate card shown to the lead');
      expect((await gateCards(other, lead.session.id, run!.id))[0]).toMatchObject({ state: 'open', payload: { stage: 'ask', question: 'Go on?' } });
      // The account's runs as they reach the lead's computer, which answers through run.control.
      await other.workspace.runs.saveBook(await desk.workspace.runs.book(), await other.workspace.runs.book());
      await other.runtime.controlRun(run!.id, { type: 'answer', stage: 'ask', to: 'build' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended');
      await quiet(() => lead.told.length > 0, 'the lead was told');
      expect(lead.told[0]).toContain(`The run "Desk gate" (${run!.id}) finished.`);
      expect((await gateCards(other, lead.session.id, run!.id)).every((c) => c.state !== 'open')).toBe(true);
    });

    // A ticket step's card, on a run led from another computer: shown in the lead's conversation there, answered there
    // (the tracker changed from there, as a local lead's card does), the run moving on here, the card taken down after.
    it('shows a ticket step\'s card in the lead\'s conversation on the other computer, takes its answer there, and the run moves on', async () => {
      const { desk, other, asked, sync } = await pair();
      // The lead's computer has a Jira tracker (the sample tracker under Jira's name).
      const store = new TicketStore({ settings: { on: true, off: [], show: 'page' as const } });
      const jira = { ...fakeTicketSource(() => Date.now()), kind: 'jira', name: 'Jira' };
      const tickets = syncTickets(async () => [jira], store, () => true, () => Date.now(), false);
      other.runtime.useTickets(sessionTickets({ store, sync: { read: tickets.read, sourceOf: tickets.sourceOf, sourcesOn: tickets.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set((await other.workspace.state()).sessions.map((x) => x.id)), tag: async () => undefined, untag: async () => undefined }));
      await desk.runtime.workflows.save(null, { name: 'Desk ticket', project: 'all', start: 'make', on: ['Desk A'], limits: { stages: 5, minutes: 60 },
        stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'What was found.', to: [{ stage: 'ask' }] }, ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } } }, desk.factory);
      await sync();
      const lead = await leadOn(other, 'claude', 'Desk ticket');
      const ticketCards = async () => (await other.runtime.suggestions.cardsIn(lead.session.id)).filter((c) => c.kind === 'ticket');
      await quiet(async () => (await ticketCards()).length === 1, 'the ticket card shown to the lead');
      const [run] = await desk.runs();
      const [card] = await ticketCards();
      expect(card).toMatchObject({ state: 'open', title: 'Create a ticket in PLAT?', payload: { run: run!.id, stage: 'make', runOn: 'desk-a' } });
      expect((await desk.runs())[0]).toMatchObject({ state: 'waiting', at: 'make' });
      // Nothing of the card is in the run computer's own conversations.
      expect(asked().some((a) => a.op === 'run.lead' && a.args.kind === 'ticket')).toBe(true);
      // The account's runs as they reach the lead's computer; Allow there creates the ticket and answers the run.
      await other.workspace.runs.saveBook(await desk.workspace.runs.book(), await other.workspace.runs.book());
      expect(await other.runtime.suggestions.answer(lead.session.id, card!.id, 'allow')).toMatchObject({ state: 'answered', line: 'Created PLAT-900' });
      await quiet(async () => (await desk.runs())[0]?.at === 'ask', 'the run moved on to its gate');
      expect(asked().filter((a) => a.op === 'run.ticket')).toEqual([{ to: 'desk-a', op: 'run.ticket', args: expect.objectContaining({ run: run!.id, attempt: card!.payload.attempt, state: 'answered', line: 'Created PLAT-900' }) }]);
      expect((await desk.runs())[0]!.history.find((h) => h.stage === 'make')).toMatchObject({ outcome: 'passed', summary: expect.stringContaining('Created PLAT-900') });
      await desk.runtime.workflowRunner.control(run!.id, { type: 'answer', stage: 'ask', to: 'end' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended');
      await quiet(() => lead.told.length > 0, 'the lead was told');
      expect((await ticketCards())[0]).toMatchObject({ state: 'answered' });
      expect((await desk.workspace.elsewhere()).leadOutbox ?? []).toEqual([]);
      expect((await other.workspace.elsewhere()).ticketOutbox ?? []).toEqual([]);
    });

    it('takes down the lead\'s ticket card on the other computer when the run is skipped past the step', async () => {
      const { desk, other, sync } = await pair();
      const store = new TicketStore({ settings: { on: true, off: [], show: 'page' as const } });
      const jira = { ...fakeTicketSource(() => Date.now()), kind: 'jira', name: 'Jira' };
      const tickets = syncTickets(async () => [jira], store, () => true, () => Date.now(), false);
      other.runtime.useTickets(sessionTickets({ store, sync: { read: tickets.read, sourceOf: tickets.sourceOf, sourcesOn: tickets.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set((await other.workspace.state()).sessions.map((x) => x.id)), tag: async () => undefined, untag: async () => undefined }));
      await desk.runtime.workflows.save(null, { name: 'Desk ticket', project: 'all', start: 'make', on: ['Desk A'], limits: { stages: 5, minutes: 60 },
        stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'What was found.', to: [{ stage: 'ask' }] }, ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } } }, desk.factory);
      await sync();
      const lead = await leadOn(other, 'codex', 'Desk ticket');
      const ticketCards = async () => (await other.runtime.suggestions.cardsIn(lead.session.id)).filter((c) => c.kind === 'ticket');
      await quiet(async () => (await ticketCards()).length === 1, 'the ticket card shown to the lead');
      const [run] = await desk.runs();
      await desk.runtime.workflowRunner.control(run!.id, { type: 'skip' });
      await quiet(async () => (await ticketCards())[0]?.state === 'expired', 'the card taken down');
      expect(store.ticket('fake:PLAT-900')).toBeUndefined();
    });

    it('keeps the end report for a lead whose computer is offline, and gives it once when that computer is back', async () => {
      const { desk, other, link, sync } = await pair();
      await desk.runtime.workflows.save(null, deskGate, desk.factory);
      await sync();
      const lead = await leadOn(other, 'opencode', 'Desk gate');
      await quiet(async () => (await desk.runs())[0]?.state === 'waiting', 'waiting at the gate');
      const [run] = await desk.runs();
      await quiet(async () => (await gateCards(other, lead.session.id, run!.id)).length === 1, 'the gate card shown to the lead');
      link.offline.add('desk-b');
      await desk.runtime.workflowRunner.control(run!.id, { type: 'answer', stage: 'ask', to: 'build' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended');
      await desk.runtime.runLeads.settled();
      // Held, in order: the gate's card taken down, then the end report. Nothing reached the lead.
      const held = (await desk.workspace.elsewhere()).leadOutbox ?? [];
      expect(held.map((e) => [e.machine, e.args.event])).toEqual(expect.arrayContaining([['desk-b', 'tell']]));
      expect(held.at(-1)!.args).toMatchObject({ event: 'tell', session: lead.session.id, run: run!.id });
      expect(await desk.runtime.runLeads.heldFor('desk-b')).toBe(true);
      expect(lead.told).toEqual([]);
      // Back: what was held goes, under the same keys, and is carried out once even when sent again.
      link.offline.delete('desk-b');
      await desk.runtime.runLeads.flush();
      await quiet(() => lead.told.length > 0, 'the lead was told');
      expect(lead.told[0]).toContain(`The run "Desk gate" (${run!.id}) finished.`);
      expect((await desk.workspace.elsewhere()).leadOutbox ?? []).toEqual([]);
      expect((await gateCards(other, lead.session.id, run!.id)).every((c) => c.state !== 'open')).toBe(true);
      expect(await other.runtime.held.receive('run.lead', held.at(-1)!.args, 'desk-a')).toEqual({ done: true, already: true });
      await quiet(async () => true, 'settled');
      expect(lead.told).toHaveLength(1);
    });

    it('says so when the other computer cannot be reached, and nothing changes', async () => {
      const { desk, other, link, travel } = await pair();
      desk.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which project?' }));
      const id = await desk.arrive('Build the new app');
      await quiet(async () => (await desk.arrival(id)).decision === 'asked', 'asked');
      await travel(id);
      link.offline.add('desk-a');
      await expect(answer(other, id, { decline: true })).rejects.toThrow('Desk A is offline.');
      expect((await desk.arrival(id)).decision).toBe('asked');
    });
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

  it.each(process.platform === 'win32' ? ['windows'] : ['login', 'non-login'])('runs kestrel store from a real %s command stage ahead of an older installation', async (mode) => {
    const w = await world();
    const token = newLaunchToken();
    const server = createKestrelServer(w.workspace, { token, allowedOrigins: [], port: 0 }, w.runtime);
    await server.listen();
    w.runtime.factoryStoreBin = storeBin(w.dataDir, {});
    const unpublish = publishStoreLaunch(w.dataDir, server.port(), token);
    const older = join(w.dataDir, 'older');
    mkdirSync(older);
    const shell = process.env.SHELL;
    const path = process.env.PATH;
    const profile = join(w.dataDir, 'profile');
    if (mode === 'windows') {
      writeFileSync(join(older, 'kestrel.cmd'), '@echo old kestrel\r\n@exit /b 2\r\n');
      process.env.PATH = `${older};${path ?? ''}`;
    } else {
      writeFileSync(join(older, 'kestrel'), '#!/bin/sh\necho old kestrel\nexit 2\n', { mode: 0o700 });
      writeFileSync(profile, `export PATH="${older}:$PATH"
`);
      const shim = join(w.dataDir, 'shell');
      writeFileSync(shim, `#!/bin/sh
[ "$1" != -l ] || shift
${mode === 'login' ? `. "${profile}"
` : ''}exec /bin/sh "$@"
`, { mode: 0o700 });
      process.env.SHELL = shim;
      if (mode === 'non-login') process.env.PATH = `${older}:${path ?? ''}`;
    }
    const executable = mode === 'windows' ? '"%KESTREL_COMMAND%"' : '"$KESTREL_COMMAND"';
    try {
      await w.runtime.workflows.save(null, {
        ...oneStage('Write store'),
        stages: { build: {
          does: { command: `kestrel store put tickets CASE-1 seen=false && ${executable} store get tickets CASE-1` },
          to: [{ stage: 'end', on: 'pass' }],
        } },
      }, w.factory);
      await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Write store' });
      await quiet(async () => (await w.runs())[0]?.state === 'ended', 'command wrote and read the store');
      const [run] = await w.runs();
      expect(run!.history[0]?.summary).toContain('"seen":false');
      const reply = await fetch(`http://127.0.0.1:${server.port()}/api/factories/${w.factory}/store/tickets/CASE-1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(reply.status).toBe(200);
      expect(await reply.json()).toMatchObject({ record: { fields: { seen: false }, writer: `Run ${run!.id} command build`, sync: { state: 'local' } } });
      expect([...w.claude.turns, ...w.codex.turns, ...w.opencode.turns]).toEqual([]);
    } finally {
      if (shell === undefined) delete process.env.SHELL;
      else process.env.SHELL = shell;
      if (path === undefined) delete process.env.PATH;
      else process.env.PATH = path;
      unpublish();
      await server.close();
    }
  });

  it.each(['claude', 'codex', 'opencode'] as const)('lets a %s project session write its factory store and refuses a foreign factory', async (agent) => {
    const w = await world();
    let result: ToolText[] | undefined;
    w[agent].script = async (turn) => {
      const store = turn.options.tools.factoryStore!;
      result = await Promise.all([
        store({ op: 'put', collection: 'tickets', id: 'CASE-1', fields: { state: 'open' } }),
        store({ op: 'list', factory: 'The Nest' }),
      ]);
    };
    await w.runtime.start({ agent, projectId: w.desktop.id, prompt: 'Check the store.', permission: 'auto', byUser: true });
    await quiet(() => result !== undefined, 'store tools answered');
    expect(result![0]).not.toHaveProperty('isError', true);
    expect(result![1]).toMatchObject({ isError: true, text: expect.stringContaining('no access') });
    expect(await w.workspace.factoryStore.get(w.factory, 'tickets', 'CASE-1')).toMatchObject({ fields: { state: 'open' } });
  });

  it('lets a stage and the foreman write, and gives the drafting session read access only', async () => {
    const w = await world();
    let foremanStore: ToolText | undefined;
    let stageStore: ToolText | undefined;
    let draftStore: ToolText[] | undefined;
    w.foreman(async (turn) => {
      foremanStore = await turn.options.tools.factoryStore!({ op: 'put', collection: 'tickets', id: 'CASE-1', fields: { seen: false } });
      return route(turn, [{ project: 'Desktop', workflow: 'Feature' }]);
    });
    w.codex.script = async (turn) => {
      stageStore = await turn.options.tools.factoryStore!({ op: 'put', collection: 'tickets', id: 'CASE-1', fields: { seen: true } });
      await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Built.' });
    };
    await w.arrive('Check the factory store.');
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'stage reported');
    expect(foremanStore).not.toHaveProperty('isError', true);
    expect(stageStore).not.toHaveProperty('isError', true);
    const [run] = await w.runs();
    expect(await w.workspace.factoryStore.get(w.factory, 'tickets', 'CASE-1')).toMatchObject({
      fields: { seen: true }, writer: `Run ${run!.id} stage build`,
    });

    w.claude.script = async (turn) => {
      const store = turn.options.tools.factoryStore!;
      draftStore = await Promise.all([
        store({ op: 'get', collection: 'tickets', id: 'CASE-1' }),
        store({ op: 'delete', collection: 'tickets', id: 'CASE-1' }),
      ]);
    };
    await w.runtime.factoryDrafts.start('Revise the factory.', w.factory);
    await quiet(() => draftStore !== undefined, 'draft store tools answered');
    expect(draftStore![0]).not.toHaveProperty('isError', true);
    expect(draftStore![1]).toMatchObject({ isError: true, text: 'A drafting session can only read the factory store.' });
  });

  it('runs a pinned ticket through commands on its lead branch without an agent or foreman turn', async () => {
    const w = await world();
    const script = 'cat "$KESTREL_ARRIVAL_FILE"; git branch --show-current; exit 3';
    const saved = await w.runtime.workflows.save(null, {
      ...oneStage('Commands'),
      start: 'check',
      stages: {
        check: { does: { command: script }, prompt: 'Check the ticket.', to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'fallback', when: 'Failed', on: 'fail' }] },
        fallback: { does: { command: 'cat "$KESTREL_ARRIVAL_TEXT_FILE"' }, prompt: 'Report input.', to: [{ stage: 'end', on: 'pass' }] },
      },
    }, w.factory);
    const intake = new Intake({
      factory: async () => ({
        factory: { id: w.factory, name: 'Kestrel', projects: [DESKTOP] },
        inputs: [{ id: 'tickets', factory: w.factory, name: 'Tickets', on: true, pin: { workflow: saved.id, project: DESKTOP }, spec: { kind: 'ticket', source: null, assigned: true, label: null }, at: 1 }],
      }),
      workflows: { view: () => w.runtime.workflows.view(), workflow: (id) => w.runtime.workflows.workflow(id), switches: async () => ({ schedule: true, hook: true, ticket: true, 'pull-request': true }) },
      arrivals: w.workspace.arrivals, runner: w.runtime.workflowRunner,
      machine: () => ({ id: w.runtime.workflows.machine(), account: false, names: [] }),
      claims: () => null, keptOff: async () => [], takesWork: () => true, now: Date.now,
    });
    const taken = await intake.take({ factory: w.factory, input: 'tickets', key: 'ticket-1', text: 'Fix the toolbar', data: { priority: 2 }, from: { kind: 'ticket', label: 'Tickets', repository: DESKTOP } });
    expect(taken).toMatchObject({ taken: 'started', run: expect.any(String) });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'both commands finished');
    const [run] = await w.runs();
    const lead = (await w.workspace.state()).sessions.find((s) => s.id === run!.lead);
    expect(lead).toMatchObject({ state: 'done', worktreePath: expect.any(String), branch: expect.any(String) });
    expect(run!.history).toEqual([
      expect.objectContaining({ stage: 'check', to: 'fallback', summary: expect.stringContaining('Exit 3.') }),
      expect.objectContaining({ stage: 'fallback', to: 'end', summary: expect.stringContaining('Fix the toolbar') }),
    ]);
    expect(run!.history[0]!.summary).toMatch(/"priority":\s*2/);
    expect(run!.history[0]!.summary).toContain(lead!.branch);
    expect([...w.claude.turns, ...w.codex.turns, ...w.opencode.turns]).toEqual([]);
  });

  it.each([false, true])('deletes a scheduled workspace and keeps the run, with findings only for explicit failure (%s)', async failed => {
    const w = await world(failed ? sqlitePersistence(':memory:') : memoryPersistence());
    const saved = await w.runtime.workflows.save(null, {
      ...oneStage('Scheduled probe'), quiet: true,
      stages: { build: { does: { command: failed ? 'echo Finding > "$KESTREL_REPORT_FILE"; echo private-output; exit 1' : 'exit 1' },
        to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'end', when: 'Handled', on: 'fail', ...(failed ? { as: 'failed' } : {}) }] } },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: saved.id, project: DESKTOP }, null);
    const lead = (await w.workspace.state()).sessions.find(s => s.id === run.lead)!;
    const prepared = w.runtime.recordOf(lead.id)!;
    expect(lead.filing.status).toBe('hidden');
    expect(lead.worktreePath).toBeTruthy();
    if (failed) {
      // Ended as failed at its stage: kept for Retry stage until its time is up, then released by the next sweep.
      await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
      await w.runtime.workflowRunner.boot();
      expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
      // Its findings are published when it fails, not held back with the workspace.
      expect((await w.runtime.workflowArtifacts.ofRun((await w.runs())[0]!)).made).toHaveLength(1);
      const [kept] = await w.runs();
      await w.workspace.runs.put({ ...kept!, endedAt: kept!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
      await w.runtime.workflowRunner.boot();
    }
    await quiet(async () => !(await w.workspace.storedDetail(lead.id)), 'scheduled workspace deleted');
    expect(prepared.persistTimer).toBeNull();
    expect(existsSync(lead.worktreePath!)).toBe(false);
    const state = await w.workspace.state();
    expect([...state.sessions, ...state.archived.sessions].some(s => s.id === lead.id)).toBe(false);
    const [ended] = await w.runs();
    expect(ended!.state).toBe('ended');
    expect((await w.runtime.workflowArtifacts.ofRun(ended!)).made).toHaveLength(failed ? 1 : 0);
    if (failed) {
      const [record] = await w.runtime.artifacts.list();
      const text = (await w.runtime.artifacts.read(record!, record!.versions[0]!)).toString();
      expect(text).toContain('Finding');
      expect(text).not.toContain('private-output');
    }
  });

  it('reclaims a legacy scheduled checkout on boot only after all runs finish and the checkout is clean', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), stages: { build: { does: { command: 'echo ok' }, to: [{ stage: 'end' }] } },
    }, w.factory);
    // Older versions used the same prepareOnly lead as a hand-started command. No new purpose marker.
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Probe', key: 'probe', from: 'you', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended');
    const lead = (await w.workspace.state()).sessions.find(s => s.id === run.lead)!;
    const [ended] = await w.runs();
    await w.runtime.workflowRunner.boot();
    expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
    const scheduled = { ...ended!, input: { ...ended!.input, kind: 'schedule' as const } };
    await w.workspace.runs.put(scheduled);
    const child = { ...scheduled, id: 'child' };
    await w.workspace.runs.put({ ...child, state: 'paused' });
    await w.runtime.workflowRunner.boot();
    expect(existsSync(lead.worktreePath!)).toBe(true);
    await w.workspace.runs.put(child);
    const file = join(lead.worktreePath!, 'keep.txt');
    writeFileSync(file, 'local work');
    await w.runtime.workflowRunner.boot();
    expect(existsSync(file)).toBe(true);
    expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
    unlinkSync(file);
    await w.runtime.workflowRunner.boot();
    expect(existsSync(lead.worktreePath!)).toBe(false);
    expect(await w.workspace.storedDetail(lead.id)).toBeNull();
    expect(await w.runs()).toHaveLength(2);
  });

  it('urgent clean-up between preparing a run\'s own lead and storing it leaves the new checkout alone', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Check the workspace'),
      stages: { build: { does: { command: 'test -d src || git rev-parse --show-toplevel' }, to: [{ stage: 'end', when: 'There', on: 'pass' }, { stage: 'end', when: 'Gone', on: 'fail', as: 'failed' }] } },
    }, w.factory);
    // Everything the new branch starts from is on origin: nothing but this protection keeps its checkout.
    execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.desktop.folders[0]!.path, stdio: 'pipe' });
    const host = (w.runtime.workflowRunner as unknown as { host: { prepareLead: (run: WorkflowRun) => Promise<{ lead: string; release?: () => void }> } }).host;
    const prepare = host.prepareLead;
    const between: { lead: string; worktree: string | null; removed: string[] }[] = [];
    host.prepareLead = async (run) => {
      const prepared = await prepare(run);
      const worktree = (await w.workspace.state()).sessions.find((s) => s.id === prepared.lead)?.worktreePath ?? null;
      // Published and idle, not yet the run's lead: what the disk-low pass looks at.
      const outcome = await w.runtime.autoCleanup.now({ ignoreIdle: true, force: true, untilFree: false });
      between.push({ lead: prepared.lead, worktree, removed: outcome.removed });
      return prepared;
    };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Probe', key: 'probe', from: 'you', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs()).find((r) => r.id === run.id)?.state === 'ended', 'the command ran');
    expect(between).toEqual([{ lead: run.lead, worktree: expect.any(String), removed: [] }]);
    expect(existsSync(between[0]!.worktree!)).toBe(true);
    expect((await w.runs()).find((r) => r.id === run.id)?.history.at(-1)).toMatchObject({ stage: 'build', outcome: 'passed', to: 'end' });
  });

  it('archives a successful command-only workflow’s own prepared session when requested', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('File the workspace'), archiveOnSuccess: true,
      stages: { build: { does: { command: 'echo ready' }, to: [{ stage: 'end', on: 'pass' }] } },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Probe', key: 'probe', from: 'you', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.workspace.state()).archived.sessions.some(s => s.id === run.lead), 'prepared session archived');
    expect((await w.workspace.storedDetail(run.lead!))?.workflowLead).toBe(true);
  });

  it.each([true, false])('archives only an opted-in workflow’s own successful stage, including an input lead (%s)', async fromSession => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('File checks'), archiveOnSuccess: true, quiet: fromSession,
    }, w.factory);
    const caller = fromSession ? await w.runtime.start({ agent: 'claude', projectId: w.desktop.id, prompt: 'Order checks' }) : null;
    if (caller) await w.runtime.idle(caller.id);
    const run = caller
      ? await w.runtime.workflowRunner.start(id, caller.id, 'Check')
      : await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Check', key: 'check', from: 'schedule', data: {}, id: 'check' },
          { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.workspace.state()).archived.sessions.length === 1, 'stage archived without approval');
    const ended = await w.workspace.runs.get(run.id);
    expect(ended?.state).toBe('ended');
    const stage = ended!.stages.build!.session!;
    const state = await w.workspace.state();
    expect(state.archived.sessions.map(s => s.id)).toEqual([stage]);
    if (caller) expect(state.sessions.some(s => s.id === caller.id)).toBe(true);
    else expect(ended?.lead).toBe(stage);
    await w.workspace.setArchived('session', stage, false);
    await w.runtime.workflowRunner.boot();
    expect((await w.workspace.state()).sessions.some(s => s.id === stage)).toBe(true);
  });

  it('keeps the workspace of a scheduled run that ended as failed and can retry, and Retry stage runs again in it, on its branch', async () => {
    const w = await world();
    const saved = await w.runtime.workflows.save(null, {
      ...oneStage('Scheduled probe'), quiet: true,
      stages: { build: { does: { command: 'git rev-parse --abbrev-ref HEAD; exit 1' },
        to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'end', when: 'Handled', on: 'fail', as: 'failed' }] } },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: saved.id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    await w.runtime.workflowRunner.boot();
    const lead = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!;
    // Kept, as a stopped run's is: its branch and anything on it are there for the retry.
    expect(await w.workspace.storedDetail(lead.id)).toBeTruthy();
    expect(existsSync(lead.worktreePath!)).toBe(true);
    expect(await w.runtime.workflowRunner.control(run.id, { type: 'retry' })).toMatchObject({ state: 'running', at: 'build', lead: lead.id });
    await quiet(async () => (await w.runs())[0]!.state === 'ended', 'the retry ended');
    const [after] = await w.runs();
    expect(after!.history.filter((h) => h.stage === 'build').map((h) => h.summary)).toEqual([expect.stringContaining(lead.branch!), expect.stringContaining(lead.branch!)]);
  });

  it('keeps a scheduled run\'s workspace and its investigating session for Retry stage, which takes that session up again', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    let reports = 0;
    w.codex.script = async (turn) => {
      reports += 1;
      await turn.options.tools.stageReport(reports === 1 ? { outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' } : { outcome: 'done', to: 'end', headline: 'Found', summary: 'Found it.' });
    };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    await w.runtime.workflowRunner.boot();
    const [ended] = await w.runs();
    expect(ended).toMatchObject({ endedAs: 'failed' });
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    const investigator = ended!.stages.investigate!.session!;
    await w.runtime.workflowRunner.control(run.id, { type: 'retry' });
    await quiet(async () => (await w.runs())[0]!.state === 'ended', 'the retry ended');
    const [after] = await w.runs();
    expect(after).toMatchObject({ endedAs: 'done', lead: run.lead });
    expect(after!.stages.investigate!.session).toBe(investigator);
    // Done now: the workspace is released as any finished scheduled run's is.
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released after success');
  });

  it('refuses Retry stage on a failed scheduled run once its keep time is up, changing nothing, and releases its workspace with no other run ending', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' }); };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const turns = w.codex.turns.length;
    // Its week is up while this server kept running: no boot, and no other scheduled run ends.
    const aged = { ...ended!, endedAt: ended!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 };
    await w.workspace.runs.put(aged);
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
    expect((await w.runs())[0]).toEqual(aged);
    expect(w.codex.turns.length).toBe(turns);
    void (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released when its time was up');
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
  });

  const failing = (more: Record<string, unknown> = {}) => ({
    ...oneStage('Probe'), quiet: true, ...more,
    stages: { build: { does: { command: 'echo Finding > "$KESTREL_REPORT_FILE"; exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'end', on: 'fail', when: 'Failed', as: 'failed' }] } },
  });
  const probe = (w: Awaited<ReturnType<typeof world>>, workflow: string) => w.runtime.workflowRunner.startArrival(
    { factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' }, { workflow, project: DESKTOP }, null);

  it('keeps no worktree of a failed scheduled run whose workflow keeps none, once its report is saved, and refuses Retry stage', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing({ keepFailedRunDays: 0 }), w.factory);
    const run = await probe(w, id);
    const lead = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!;
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'the worktree went with the run');
    expect(existsSync(lead.worktreePath!)).toBe(false);
    const [ended] = await w.runs();
    expect(ended).toMatchObject({ state: 'ended', endedAs: 'failed' });
    const [record] = await w.runtime.artifacts.list();
    expect((await w.runtime.artifacts.read(record!, record!.versions[0]!)).toString()).toContain('Finding');
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
    expect((await w.runs())[0]).toEqual(ended);
  });

  it('keeps the worktree when the report of a workflow that keeps none could not be saved', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing({ keepFailedRunDays: 0 }), w.factory);
    const save = vi.spyOn(w.runtime.artifacts, 'save').mockRejectedValue(new Error('disk full'));
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended' && save.mock.calls.length > 1, 'both saves failed');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    save.mockRestore();
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + EXPIRED_RELEASE_RETRY_MS + 1000);
    try {
      w.runtime.workflowRunner.keepTimeChanged();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'released once the report was saved');
    } finally {
      spy.mockRestore();
    }
    expect(await w.runtime.artifacts.list()).toHaveLength(1);
  });

  it('follows the account’s time where the workflow does not say, as soon as it changes, and the workflow’s own before it', async () => {
    const w = await world();
    const follows = await w.runtime.workflows.save(null, failing(), w.factory);
    const run = await probe(w, follows.id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    const own = await w.runtime.workflows.save(null, { ...failing({ keepFailedRunDays: 3 }), name: 'Kept' }, w.factory);
    const kept = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'kept', from: 'schedule', data: {}, id: 'kept' }, { workflow: own.id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs()).every((r) => r.state === 'ended'), 'both ended');
    // Switched off, it is kept however old it is; switched on again, the days count.
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: false });
    const first = (await w.runs()).find((r) => r.id === run.id)!;
    await w.workspace.runs.put({ ...first, endedAt: first.endedAt! - 400 * 24 * 60 * 60 * 1000 });
    await (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: true, failedRunDays: 0 });
    w.runtime.workflowRunner.keepTimeChanged();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'the account keeps none');
    expect(await w.workspace.storedDetail(kept.lead!)).toBeTruthy();
  });

  /** A run whose only stage is a session, which so leads it. */
  const agentFirst = (more: Record<string, unknown> = {}) => ({
    ...oneStage('Agent probe'), quiet: true, ...more,
    stages: { build: { does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'end', when: 'Failed', on: 'fail', as: 'failed' }] } },
  });
  type Pass = { runner: { run(): Promise<void> }; expiredRetryAt: Map<string, number> };
  const inside = (w: Awaited<ReturnType<typeof world>>) => w.runtime.workflowRunner as unknown as Pass;
  const later = async (ms: number, work: () => Promise<void>) => {
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + ms);
    try { await work(); } finally { spy.mockRestore(); }
  };
  /** Origin has what the repository's branches are cut from, so a checkout with nothing new in it is safe to remove. */
  const pushed = (w: Awaited<ReturnType<typeof world>>) => execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.desktop.folders[0]!.path });
  /** The clean-up reads the runtime's own clock. */
  const idleFor = (w: Awaited<ReturnType<typeof world>>, ms: number) => { (w.runtime as unknown as { now: () => number }).now = () => Date.now() + ms; };

  it('removes only the clean worktree of a session that led a failed scheduled run keeping none, with idle removal off', async () => {
    const w = await world();
    pushed(w);
    await w.runtime.cleanupPrefs.setAuto({ idle: false });
    const { id } = await w.runtime.workflows.save(null, agentFirst({ keepFailedRunDays: 0 }), w.factory);
    // Held back at first: the agent left a file that is not committed.
    let path = '';
    w.codex.script = async (turn) => {
      path = turn.options.directory;
      writeFileSync(join(path, 'left.txt'), 'x');
      await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Broken', summary: 'It is broken.' });
    };
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const sent = ended!.lead;
    expect(ended).toMatchObject({ endedAs: 'failed', stages: { build: { session: sent } } });
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect(existsSync(path)).toBe(true);
    // Once that is gone, the next look removes the folder and nothing else.
    unlinkSync(join(path, 'left.txt'));
    await later(2 * EXPIRED_RELEASE_RETRY_MS + 5000, () => inside(w).runner.run());
    expect(existsSync(path)).toBe(false);
    const after = (await w.workspace.state()).sessions.find((s) => s.id === sent)!;
    expect(after.worktreeRemoved).toBe(path);
    expect((await w.workspace.storedDetail(sent!))?.messages.length).toBeGreaterThan(0);
    await expect(w.runtime.workflowRunner.control(run.id, { type: 'retry' })).rejects.toThrow(RETRY_WORKSPACE_GONE);
  });

  it('releases the worktree of a failed agent-led run that called a workflow which succeeded', async () => {
    const w = await world();
    pushed(w);
    await w.runtime.cleanupPrefs.setAuto({ idle: false });
    const child = await w.runtime.workflows.save(null, { ...oneStage('Child'), quiet: true, stages: { build: { does: { command: 'true' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const parent = await w.runtime.workflows.save(null, {
      ...agentFirst({ keepFailedRunDays: 0 }), stages: {
        build: { does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'call', when: 'Next' }] },
        call: { does: { workflow: child.id }, to: [{ stage: 'last', on: 'pass', when: 'OK' }] },
        last: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'end', on: 'fail', when: 'Failed', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'done', to: 'call', headline: 'Built', summary: 'Built.' }); };
    await probe(w, parent.id);
    await quiet(async () => (await w.runs()).length === 2 && (await w.runs()).every((r) => r.state === 'ended'), 'both runs ended');
    const [a, b] = await w.runs();
    expect(a!.lead).toBe(b!.lead);
    expect([a!.endedAs, b!.endedAs].sort()).toEqual(['done', 'failed']);
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect((await w.workspace.state()).sessions.find((s) => s.id === a!.lead)?.worktreeRemoved).toBeTruthy();
  });

  it('arms a retry when a successful child finishes after the failed agent-led run it shares a worktree with', async () => {
    const w = await world();
    pushed(w);
    await w.runtime.cleanupPrefs.setAuto({ idle: false });
    const go = join(w.dataDir, 'go');
    const child = await w.runtime.workflows.save(null, { ...oneStage('Child'), quiet: true, stages: { build: { does: { command: `while [ ! -f '${go}' ]; do sleep 0.05; done` }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const parent = await w.runtime.workflows.save(null, {
      ...agentFirst({ keepFailedRunDays: 0 }), stages: {
        build: { does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'call', when: 'Next' }] },
        call: { does: { workflow: child.id, waits: false }, to: [{ stage: 'last', on: 'pass', when: 'OK' }] },
        last: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'end', on: 'fail', when: 'Failed', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'done', to: 'call', headline: 'Built', summary: 'Built.' }); };
    const run = await probe(w, parent.id);
    const stateOf = async (own: boolean) => (await w.runs()).find((r) => (r.id === run.id) === own)?.state;
    await vi.waitFor(async () => expect([await stateOf(true), await stateOf(false)]).toEqual(['ended', 'running']), 10_000);
    const lead = (await w.runs())[0]!.lead!;
    const armed = vi.spyOn(inside(w).runner as unknown as { later(ms: number, ...rest: unknown[]): void }, 'later');
    writeFileSync(go, '');
    await quiet(async () => (await stateOf(false)) === 'ended', 'the child ended last');
    // Nothing else starts a pass: the runner's own timer comes back for it.
    expect(inside(w).expiredRetryAt.has(lead)).toBe(true);
    const wait = armed.mock.calls.at(-1)![0];
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(EXPIRED_RELEASE_RETRY_MS);
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect((await w.workspace.state()).sessions.find((s) => s.id === lead)?.worktreeRemoved).toBeTruthy();
  });

  it('releases a workspace two failed runs share when the later one’s time is up, with no other run ending', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing({ keepFailedRunDays: 1 }), w.factory);
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [first] = await w.runs();
    await w.workspace.runs.put({ ...first!, id: 'shares-the-lead', def: { ...first!.def, keepFailedRunDays: 7 } });
    const day = 24 * 60 * 60 * 1000;
    await later(2 * day, () => inside(w).runner.run());
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    await later(8 * day, async () => {
      await inside(w).runner.run();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'released when the last one was over');
    });
  });

  it('leaves the worktree of a session that led a failed scheduled run once a person has taken it up', async () => {
    const w = await world();
    pushed(w);
    const { id } = await w.runtime.workflows.save(null, agentFirst(), w.factory);
    w.codex.script = async (turn) => { if (!turn.text.includes('Thanks')) await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Broken', summary: 'It is broken.' }); };
    await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const lead = (await w.runs())[0]!.lead!;
    await w.runtime.reply(lead, 'Thanks, I will look.');
    await quiet(async () => (await w.workspace.state()).sessions.find((s) => s.id === lead)?.state === 'done', 'the reply ended');
    await w.runtime.cleanupPrefs.setAuto({ failedRunDays: 0 });
    await inside(w).runner.run();
    expect(existsSync((await w.workspace.state()).sessions.find((s) => s.id === lead)!.worktreePath!)).toBe(true);
  });

  it('keeps the worktree of a stopped scheduled run past the idle days and on a low disk, and retries in it', async () => {
    const w = await world();
    pushed(w);
    const { id } = await w.runtime.workflows.save(null, { ...oneStage('Stops'), quiet: true, stages: { build: { does: { command: 'test -f go' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'stopped', 'the run stopped');
    const path = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!.worktreePath!;
    idleFor(w, 8 * 24 * 60 * 60 * 1000);
    for (const ignoreIdle of [false, true]) {
      const outcome = await w.runtime.autoCleanup.now({ ignoreIdle, force: ignoreIdle, untilFree: false });
      expect(outcome.removed).not.toContain(run.lead);
      expect(outcome.kept.find((k) => k.sessionId === run.lead)?.why).toBe(KEPT_FOR_RETRY);
    }
    expect(existsSync(path)).toBe(true);
    writeFileSync(join(path, 'go'), '');
    await w.runtime.workflowRunner.control(run.id, { type: 'retry' });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the retry finished it');
    expect((await w.runs())[0]).toMatchObject({ endedAs: 'done' });
  });

  it('checks a removed worktree out again when a stopped run started by hand is retried', async () => {
    const w = await world();
    pushed(w);
    const { id } = await w.runtime.workflows.save(null, { ...oneStage('Stops'), stages: { build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }] } } }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'you', text: 'Go', key: 'go', from: 'you', data: {}, id: 'go' }, { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'stopped', 'the run stopped');
    const path = (await w.workspace.state()).sessions.find((s) => s.id === run.lead)!.worktreePath!;
    idleFor(w, 8 * 24 * 60 * 60 * 1000);
    await w.runtime.autoCleanup.now({ ignoreIdle: false, force: false, untilFree: false });
    expect(existsSync(path)).toBe(false);
    await w.runtime.workflowRunner.control(run.id, { type: 'retry' });
    await quiet(async () => (await w.runs())[0]?.state === 'stopped' && (await w.runs())[0]!.history.length > 1, 'the stage ran again');
    expect(existsSync(path)).toBe(true);
    expect((await w.runs())[0]!.reason).not.toMatch(/no working folder/);
  });

  it('forgets a pending release once the worktree is kept again, so the runner does not wake for it', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, failing(), w.factory);
    const run = await probe(w, id);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const save = vi.spyOn(w.runtime.artifacts, 'named').mockRejectedValue(new Error('disk full'));
    await w.runtime.cleanupPrefs.setAuto({ failedRunDays: 0 });
    await inside(w).runner.run();
    expect([...inside(w).expiredRetryAt.keys()]).toEqual([run.lead]);
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: false });
    await later(EXPIRED_RELEASE_RETRY_MS + 1000, () => inside(w).runner.run());
    expect(inside(w).expiredRetryAt.size).toBe(0);
    save.mockRestore();
    // Expired again later, it is released.
    await w.runtime.cleanupPrefs.setAuto({ failedRuns: true });
    await inside(w).runner.run();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'released once its time counts again');
  });

  it('tries again to release an expired workspace a working guest held, once the guest is idle, with no other run ending', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' }); };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const guest = ended!.stages.investigate!.session!;
    expect((await w.workspace.state()).sessions.find((s) => s.id === guest)?.hostId).toBe(run.lead);
    // At expiry the investigating guest is working again: the workspace stays.
    await w.workspace.setState(guest, 'running');
    await w.workspace.runs.put({ ...ended!, endedAt: ended!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
    const kick = () => void (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    kick();
    await quiet(async () => true, 'the expiry pass');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    // The guest goes idle; the next pass after the retry delay releases it, though no scheduled run ends.
    await w.workspace.setState(guest, 'done');
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + EXPIRED_RELEASE_RETRY_MS + 1000);
    try {
      kick();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released once the guest was idle');
    } finally {
      spy.mockRestore();
    }
  });

  it('tries again to release an expired workspace whose guest had a reply being admitted at expiry, before it looked busy', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', when: 'Found it', on: 'pass' }, { stage: 'end', when: 'Could not', on: 'fail', as: 'failed' }] },
      },
    }, w.factory);
    w.codex.script = async (turn) => { await turn.options.tools.stageReport({ outcome: 'failed', headline: 'Not found', summary: 'Could not reproduce.' }); };
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [ended] = await w.runs();
    const guest = ended!.stages.investigate!.session!;
    // The guest is idle ("done"), but a reply to it is being admitted, through the real admission boundary.
    let admitted!: () => void;
    const admission = w.runtime.asides.admit(guest, () => new Promise<void>((resolve) => { admitted = resolve; }));
    expect((await w.workspace.state()).sessions.find((s) => s.id === guest)?.state).toBe('done');
    await w.workspace.runs.put({ ...ended!, endedAt: ended!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
    const kick = () => void (w.runtime.workflowRunner as unknown as { runner: { run(): Promise<void> } }).runner.run();
    kick();
    await quiet(async () => true, 'the expiry pass');
    expect(await w.workspace.storedDetail(run.lead!)).toBeTruthy();
    // The reply was only admitted and left nothing: the next pass after the retry delay releases the workspace.
    admitted();
    await admission;
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + EXPIRED_RELEASE_RETRY_MS + 1000);
    try {
      kick();
      await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'workspace released after the admission');
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the agent investigation and saves its findings before deleting the scheduled lead', async () => {
    const w = await world();
    const { id } = await w.runtime.workflows.save(null, {
      ...oneStage('Probe'), quiet: true, archiveOnSuccess: true, stages: {
        build: { does: { command: 'exit 1' }, to: [{ stage: 'end', on: 'pass', when: 'OK' }, { stage: 'investigate', on: 'fail', when: 'Investigate' }] },
        investigate: { does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'end', as: 'failed' }] },
      },
    }, w.factory);
    const run = await w.runtime.workflowRunner.startArrival({ factory: w.factory, kind: 'schedule', text: 'Probe', key: 'probe', from: 'schedule', data: {}, id: 'probe' },
      { workflow: id, project: DESKTOP }, null);
    // Ended as failed at its stage, so kept for Retry stage until its time is up.
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the run ended as failed');
    const [kept] = await w.runs();
    await w.workspace.runs.put({ ...kept!, endedAt: kept!.endedAt! - RETRY_WORKSPACE_KEEP_MS - 1000 });
    await w.runtime.workflowRunner.boot();
    await quiet(async () => !(await w.workspace.storedDetail(run.lead!)), 'investigation workspace released');
    const [ended] = await w.runs();
    const [record] = await w.runtime.artifacts.list();
    expect((await w.runtime.artifacts.read(record!, record!.versions[0]!)).toString()).toContain('Built.');
    expect((await w.workspace.state()).sessions.some(s => s.id === ended!.stages.investigate!.session)).toBe(true);
  });

  it('runs a hand-started command in a default plain folder without a turn', async () => {
    const w = await world();
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-workflow-')));
    const project = await addFolder(w.workspace, w.desktop.id, folder);
    await setDefaultFolder(w.workspace, project.id, project.folders.find((f) => f.path === folder)!.id);
    await w.runtime.workflows.save(null, {
      ...oneStage('Plain command'),
      stages: { build: { does: { command: 'pwd' }, prompt: 'Show working directory.', to: [{ stage: 'end', on: 'pass' }] } },
    }, w.factory);
    await w.runtime.foreman.fromYou(w.factory, { project: DESKTOP, workflow: 'Plain command' });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the command finished');
    expect((await w.runs())[0]?.history[0]?.summary).toContain(folder);
    expect([...w.claude.turns, ...w.codex.turns, ...w.opencode.turns]).toEqual([]);
  });

  it('started by hand with its first stage left out, a gate waits on the run\'s page and its answer goes on', async () => {
    const w = await world();
    const gated = {
      name: 'Gated', project: 'all',
      options: [{ id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }], required: true }],
      start: 'draft',
      stages: {
        draft: { does: { role: 'build' }, prompt: 'Open a draft.', only: { field: 'order', equals: 'draft' }, to: [{ stage: 'brief' }] },
        brief: { does: { gate: true }, prompt: 'Brief the review.', form: [{ id: 'focus', label: 'Focus', kind: 'text', required: true }], to: [{ stage: 'build', when: 'Go.' }] },
        build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] },
      },
      limits: { stages: 6, minutes: 60 },
    };
    await w.runtime.workflows.save(null, gated, w.factory);
    await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Gated', options: { order: 'review' } });
    await quiet(async () => (await w.runs())[0]?.state === 'waiting', 'waiting at the gate');
    const [run] = await w.runs();
    expect(run).toMatchObject({ lead: expect.any(String), at: 'brief', state: 'waiting' });
    expect(run!.history[0]).toMatchObject({ stage: 'draft', outcome: 'left out' });
    await w.runtime.workflowRunner.control(run!.id, { type: 'answer', stage: 'brief', answers: { focus: 'The settings page' } });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the end');
    const ended = (await w.runs())[0]!;
    expect(ended.reason ?? '').not.toContain('could not be shown');
    expect(ended.history.map((h) => h.stage)).toEqual(['draft', 'brief', 'build']);
  });

  it('started by hand with a design stage first, the stage is a Design part and raises its card', async () => {
    const w = await world();
    await w.runtime.whoDoesWhat.set({ ...who, roles: { ...who.roles, design: 'astra' } });
    const designFirst = { name: 'Design first', project: 'all', start: 'design', stages: {
      design: { does: { role: 'design' }, prompt: 'Draw it.', retries: 0, to: [{ stage: 'end', when: 'Approved.' }] },
    }, limits: { stages: 4, minutes: 60 } };
    await w.runtime.workflows.save(null, designFirst, w.factory);
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'drawing.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'drawing.png', caption: 'Drawing' });
    };
    await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Design first' });
    await quiet(async () => (await w.runs())[0]?.state === 'waiting', 'waiting on the design');
    const [run] = await w.runs();
    expect(run!.ask).toMatchObject({ kind: 'design' });
    const cards = await w.runtime.suggestions.cardsIn(run!.lead!);
    expect(cards.find((c) => c.kind === DESIGN_KIND && c.state === 'open')).toBeTruthy();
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
