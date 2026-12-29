// A session with a Design part and one that builds, with a fake agent of each provider: what the tests beside this share. They
// are several files because Vitest runs a file's tests one after another. Not imported by the app.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

/** Every server and agent of the test: what `quiet` waits out. */
export let quiets: Quiescent[] = [];
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
export const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

/** Called once at the top of each test file: the time a test with real git may take, and nothing left to wait out from the last. */
export function designSessions() {
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
  beforeEach(() => {
    quiets = [];
  });
}

export const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'deep', name: 'Deep', agent: 'opencode', model: 'm-1', effort: '', fast: false },
  ],
  roles: { design: 'astra', build: 'deep', review: null },
  instruction: '',
};

export type ToolText = { text: string; isError?: boolean };

/** The designer's pass: two screenshots handed over with send_file (or none), a message, and the tokens it used. */
export async function draws(turn: Turn, shots = true): Promise<void> {
  if (shots) {
    for (const name of [`checkout-${turn.n}-light.png`, `checkout-${turn.n}-dark.png`]) {
      writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: name });
    }
  }
  turn.emit({ type: 'message', id: `d${turn.n}`, text: `Drew pass ${turn.n}.`, delta: '', done: true });
  turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000 * turn.n, output: 234 } });
}

export async function world(opts: { who?: WhoDoesWhat; window?: { kind: 'node'; name: string } } = {}) {
  const db = memoryPersistence();
  const workspace = new Workspace(db);
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-design-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, opts.window ? { window: opts.window } : {});
  const project = await runtime.registerProject(makeRepo(), 'app');
  await runtime.whoDoesWhat.set(opts.who ?? who);
  const cards = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === DESIGN_KIND ? [m.suggestion] : [])) ?? [];
  const sessions = async () => (await workspace.state()).sessions;
  return { db, dataDir, workspace, claude, codex, opencode, runtime, project, cards, sessions };
}
export type World = Awaited<ReturnType<typeof world>>;

/**
 * The host asks for a Design guest on its first turn; each later turn of it tries to start a Build part and records what
 * the delegate tool said, with the text the turn was given, until one starts.
 */
export async function withDesign(w: World, shots = true) {
  const host: { texts: string[]; build: ToolText[] } = { texts: [], build: [] };
  w.codex.script = (turn) => draws(turn, shots);
  w.opencode.script = (turn) => turn.emit({ type: 'message', id: `b${turn.n}`, text: 'Built.', delta: '', done: true });
  w.claude.script = async (turn) => {
    host.texts.push(turn.text);
    if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the checkout', role: 'design' }] });
    // Once a Build part has started, the host only listens (its hand-back would otherwise start another).
    else if (!host.build.some((b) => !b.isError)) host.build.push((await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Wire the checkout in', role: 'build' }] })) as ToolText);
  };
  const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Make the checkout', permission: 'auto', byUser: true });
  await quiet(() => w.cards(session.id).length === 1 && host.build.length === 1, 'the card and the hand-back');
  const designer = (await w.sessions()).find((s) => s.agent === 'codex')!;
  return { host, hostId: session.id, designer, card: () => w.cards(session.id).at(-1)! };
}
