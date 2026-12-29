// A factory with a foreman in a real runtime, with scripted test agents of each provider: what the tests of a factory's
// foreman and of the runs it starts share. They are several files because Vitest runs a file's tests one after another.
// Not imported by the app.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { arrivalId, type ArrivalRecord } from '@kestrel/agent-contract/sessions';
import { FOREMAN_KIND } from '@kestrel/factories';
import { FAILED_RUN_DAYS_DEFAULT } from '@kestrel/agent-contract/workflows';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import type { Persistence } from '../persistence/types.ts';
import { turnFactoriesOn } from '../test-factories.ts';

/** The default time a failed scheduled run keeps its worktree. */
export const RETRY_WORKSPACE_KEEP_MS = FAILED_RUN_DAYS_DEFAULT * 24 * 60 * 60 * 1000;

export let quiets: Quiescent[] = [];
export const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

export const DESKTOP = 'example.org/team/desktop';
export const IOS = 'example.org/team/ios';

export const who: WhoDoesWhat = {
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

export const oneStage = (name: string, project = 'all') => ({ name, project, start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build what came in.', to: [{ stage: 'end' }] } }, limits: { stages: 5, minutes: 60 } });

export type ToolText = { text: string; isError?: boolean };
export type Route = (turn: Turn) => Promise<unknown> | unknown;

export async function world(persistence: Persistence = memoryPersistence(), settings: { foremanAsks?: 'always' | 'unsure'; foremanReuses?: boolean } = {}) {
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

export const route = (turn: Turn, starts: { project: string; workflow: string }[]) => turn.options.tools.foremanRoute({ action: 'start', starts });

/** Called once at the top of each test file. */
export function foremanTests() {
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
  beforeEach(() => {
    quiets = [];
  });
}
