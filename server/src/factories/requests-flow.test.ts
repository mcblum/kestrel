// A request to another factory through the real runtime and the scripted test agent (Factories design, section 15, "A
// request to another factory"): factory_request is refused outside a stage; a Build stage asks the Infrastructure
// factory and waits; with no foreman that can run, the arrival waits on the user and the stage's session is told so;
// the user declines; the session's next turn starts with the outcome and the run takes up again. A stage session that
// delegates into the other factory's project is told once that a request exists, and the delegate is not refused.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import type { WhoDoesWhat } from '../shared/who-does-what.ts';
import { FakeAgents, type Quiescent, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { notAStageRefusal } from '../shared/factory-requests.ts';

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

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  quiets.push(workspace, claude, codex);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-request-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const app = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  await runtime.registerProject(makeRepoWithOrigin('config'), 'config');
  const products = await runtime.factories.create({ name: 'Products', projects: ['example.org/team/app'] });
  await runtime.factories.create({ name: 'Infrastructure', projects: ['example.org/team/config'] });
  await runtime.whoDoesWhat.set(who);
  await runtime.workflows.save(null, { name: 'Ship it', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build what the input says.', to: [{ stage: 'end' }] } } }, products.id);
  const run = async () => (await runtime.workflows.view()).runs[0];
  return { workspace, claude, codex, runtime, app, run };
}

describe('a request to another factory through the runtime', () => {
  it('is refused outside a stage, waits on the user when nobody can route it, and comes back once as the next turn', async () => {
    const w = await world();
    let refused: ToolText | null = null;
    w.claude.script = async (turn) => {
      if (turn.n !== 1) return;
      refused = (await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'A DNS entry.' })) as ToolText;
      await turn.options.tools.workflowStart({ workflow: 'Ship it', text: 'Ship the new service.' });
    };
    const asked: ToolText[] = [];
    w.codex.script = async (turn) => {
      if (turn.n === 1) asked.push((await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'A DNS entry for the new service.', wait: true })) as ToolText);
      turn.emit({ type: 'message', id: `b${turn.n}`, text: turn.n === 1 ? 'Asked.' : 'Taken up again.', delta: '', done: true });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Ship it', permission: 'auto', byUser: true });
    await quiet(async () => (await w.run())?.state === 'waiting', 'the run waiting on the request');
    expect(refused!).toEqual({ isError: true, text: notAStageRefusal });
    expect(asked[0]!.isError).toBeFalsy();
    expect(asked[0]!.text).toContain('End your turn');
    const run = (await w.run())!;
    expect(run.wait?.session).toBeTruthy();
    expect(run.ask).toBeFalsy();
    // Nobody can run Infrastructure's foreman here: the arrival waits on the user.
    const arrival = (await w.workspace.arrivals.list()).find((a) => a.source.kind === 'factory')!;
    await quiet(async () => (await w.workspace.arrivals.get(arrival.id))?.decision === 'asked', 'the arrival waiting on the user');
    expect(arrival.data).toMatchObject({ fromRun: run.id, waits: true, depth: 1 });
    // The user declines; the stage's session hears it once, as a turn, and the run is running again.
    await w.runtime.foreman.answerFor(arrival.id, { decline: 'We do not do DNS this week.' });
    await quiet(() => w.codex.turns.length >= 2, 'the stage told');
    expect(w.codex.turns[1]!.text).toContain('declined your request');
    expect(w.codex.turns[1]!.text).toContain('We do not do DNS this week.');
    await quiet(async () => (await w.run())?.state !== 'waiting', 'the run taken up');
    expect(w.codex.turns.filter((t) => t.text.includes('declined your request'))).toHaveLength(1);
  });

  it('tells a stage session that delegates into another factory\'s project, once, without refusing it', async () => {
    const w = await world();
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Ship it', text: 'Ship the new service.' });
    };
    const answers: ToolText[] = [];
    w.codex.script = async (turn) => {
      if (turn.n === 1 && turn.text.includes('You are the stage')) {
        answers.push((await turn.options.tools.spawn({ project: 'config', brief: 'Add a DNS entry.', title: 'DNS entry' })) as ToolText);
        answers.push((await turn.options.tools.spawn({ project: 'config', brief: 'Add another DNS entry.', title: 'Another DNS entry' })) as ToolText);
      }
      turn.emit({ type: 'message', id: `b${turn.n}`, text: 'Done.', delta: '', done: true });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Ship it', permission: 'auto', byUser: true });
    await quiet(() => answers.length === 2, 'both spawns answered');
    expect(answers.every((a) => !a.isError)).toBe(true);
    expect(answers[0]!.text).toContain('looked after by the factory "Infrastructure"');
    expect(answers[1]!.text).not.toContain('looked after by the factory');
    // The stage's opening carries the one sentence about asking another factory.
    expect(w.codex.turns.find((t) => t.text.includes('You are the stage'))!.text).toContain('ask that factory with factory_request');
  });
});
