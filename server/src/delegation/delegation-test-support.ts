// Two projects and a fake agent in a real runtime: what the tests of handing off, delegating and spawning share. They are
// several files because Vitest runs a file's tests one after another. Not imported by the app.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import type { DetectDeps } from '../commit-signing/detect.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, vi } from 'vitest';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import type { InputRequest } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, type Quiescent, whenQuiet, type Turn } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { Workspace } from '../workspace.ts';

/** Every server and agent of the test: what `quiet` waits out. */
export let quiets: Quiescent[] = [];
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
export const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

/** git and gpgconf as a fake: the repository signs with GnuPG, or (`signs: false`) does not. Nothing real is asked. */
export const signingMachine = (signs: boolean): DetectDeps => ({
  home: '/Users/me',
  exists: () => true,
  run: async (file, args) => (file === 'gpgconf' ? 'homedir:/Users/me/.gnupg\nagent-socket:/Users/me/.gnupg/S.gpg-agent\n' : args.at(-1) === 'commit.gpgsign' && signs ? 'true\n' : null),
});

export async function world(signs = false) {
  const db = memoryPersistence();
  const workspace = new Workspace(db);
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-del-')));
  const agents = new FakeAgents();
  quiets.push(workspace, agents);
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, data, { commitSigning: { detect: signingMachine(signs) } });
  const a = await runtime.registerProject(makeRepo(), 'repoA');
  const b = await runtime.registerProject(makeRepo(), 'repoB');
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await agents.settled();
      for (const s of (await workspace.state()).sessions) await runtime.idle(s.id);
    }
  };
  const session = async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id)!;
  const card = (id: string): InputRequest | undefined => runtime.overlay(id)?.messages.find((m) => m.input && !m.input.resolved)?.input as InputRequest | undefined;
  const answer = (id: string, optionId: 'allow' | 'deny') => runtime.answer(id, card(id)!.id, { optionId });
  const children = async (parentId: string) => {
    const s = await workspace.state();
    return s.links.filter((l) => l.parentId === parentId).map((l) => ({ link: l, session: s.sessions.find((x) => x.id === l.childId)! }));
  };
  const toolText = new Map<string, string>();
  const call = (turn: Turn, key: string, run: () => Promise<{ text: string; isError?: boolean }>) => run().then((r) => (toolText.set(key, r.text), r));
  return { db, workspace, data, agents, runtime, a, b, settle, session, card, answer, children, toolText, call };
}

export const writeFile = (turn: Turn, name = 'change.txt') => {
  writeFileSync(join(turn.options.directory, name), 'x\n');
  turn.emit({ type: 'files-changed', paths: [] });
};

/** Called once at the top of each test file. */
export function delegationTests() {
  beforeEach(() => {
    quiets = [];
  });
  // Every test here makes real repositories and worktrees and starts sessions in them. Alone each
  // takes about a second, but the whole suite runs many files at once and they have gone past the
  // default 5 seconds under that load, failing for no reason of their own.
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
}
