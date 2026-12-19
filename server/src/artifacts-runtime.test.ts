// Kestrel Artifacts through a session's own tool host (the one Claude gets in-process and Codex and OpenCode reach over
// MCP): the card, the receipt, the read into the session's attachments folder, and the standing instruction's line.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentEvent, StartOptions } from '@kestrel/agent-contract';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { Workspace } from './workspace.ts';
import { detailsSources } from './details-api.ts';
import { sessionRoutes } from './session-routes.ts';

type Turn = (options: StartOptions, emit: (e: AgentEvent) => void) => Promise<void>;

async function setup(turn: Turn) {
  const workspace = new Workspace(memoryPersistence());
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-artifacts-rt-')));
  let finished: Promise<void> = Promise.resolve();
  let options: StartOptions | null = null;
  const adapter: AgentAdapter = {
    agent: 'claude',
    models: async () => ({ models: [], fromSdk: false }),
    start: (o, _prompt, emit) => {
      options = o;
      emit({ type: 'started', agentSessionId: 'agent-1', model: 'fake', kestrelTools: 'connected' });
      let busy = true;
      finished = turn(o, emit).then(() => {
        busy = false;
      });
      return { agentSessionId: () => 'agent-1', busy: () => busy, send: () => undefined, answer: () => undefined, stop: async () => undefined };
    },
    resume: () => {
      throw new Error('not resumed in these tests');
    },
  };
  const runtime = new SessionRuntime(workspace, { claude: adapter }, data);
  const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'go' });
  await finished;
  await runtime.idle(session.id);
  return { runtime, workspace, data, session, options: () => options!, messages: () => runtime.overlay(session.id)!.messages };
}

describe('artifacts in a session', () => {
  it('saves to the account from a session with no project, refreshes its card and leaves one receipt', async () => {
    const answers: string[] = [];
    let read = '';
    const { messages, runtime, data, session } = await setup(async (o) => {
      const file = join(o.directory, 'release.md');
      writeFileSync(file, '# Release checks\n\nAll 48 checks passed.\n');
      answers.push((await o.tools.artifactSave!({ path: file, name: 'reports/release.md' })).text);
      writeFileSync(file, '# Release checks\n\nAll 48 checks passed on the second run.\n');
      answers.push((await o.tools.artifactSave!({ path: file, name: 'reports/release.md' })).text);
      read = (await o.tools.artifactRead!({ name: 'reports/release.md', version: 1 })).text;
    });
    expect(answers).toEqual(['Kept reports/release.md as a new artifact in Account, and showed it to the user.', 'Kept reports/release.md as version 2 in Account, and showed it to the user.']);
    const cards = messages().filter((m) => m.artifact);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.artifact).toMatchObject({ name: 'reports/release.md', version: 2, kind: 'markdown', scope: 'Account' });
    expect(messages().filter((m) => m.artifactReceipt).map((m) => m.artifactReceipt)).toEqual([expect.objectContaining({ version: 2 })]);
    // The receipt comes after the card, where the second save happened.
    expect(messages().findIndex((m) => m.artifactReceipt)).toBeGreaterThan(messages().findIndex((m) => m.artifact));
    const path = join(runtime.attachments.sessionDir(session.id), 'artifacts', 'version-1', 'reports', 'release.md');
    expect(read).toContain(path);
    expect(readFileSync(path, 'utf8')).toContain('All 48 checks passed.');
    // The bytes are sealed under the data folder, never in the clear.
    expect(await runtime.artifacts.list()).toHaveLength(1);
    const sealed = readdirSync(join(data, 'artifacts'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(sealed.length).toBeGreaterThan(0);
    for (const e of sealed) expect(readFileSync(join(e.parentPath, e.name)).includes(Buffer.from('48 checks'))).toBe(false);
  });

  it('tells every session of the tools in one line that names no artifact', async () => {
    const { options } = await setup(async () => undefined);
    const instruction = options().instruction ?? '';
    const lines = instruction.split('\n').filter((l) => l.includes('artifact_save'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('artifact_remove');
  });

  it('opens an artifact for its tab: what is said about it, and a version\'s bytes, with HTML never served as a page', async () => {
    const { runtime, workspace, session } = await setup(async (o) => {
      writeFileSync(join(o.directory, 'page.html'), '<h1>Hello</h1>');
      await o.tools.artifactSave!({ path: join(o.directory, 'page.html') });
    });
    const { route } = sessionRoutes({ workspace, runtime, details: { sources: detailsSources(false), sample: false } });
    const [record] = await runtime.artifacts.list();
    const ask = (...rest: string[]) => {
      const parts = ['api', 'sessions', session.id, 'artifacts', ...rest];
      return route(parts, 'GET', new URL(`http://localhost/${parts.join('/')}`), async () => ({}));
    };
    const view = (await ask(record!.id)) as { status: number; body: { name: string; scope: string; current: string; versions: { id: string; version: number; kind: string; session?: string }[] } };
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ name: 'page.html', scope: 'Account', versions: [{ version: 1, kind: 'html', session: session.id }] });
    const bytes = await ask(record!.id, view.body.current);
    expect(bytes).toEqual({ status: 200, type: 'text/plain; charset=utf-8', bytes: Buffer.from('<h1>Hello</h1>') });
    expect(await ask('missing')).toMatchObject({ status: 404 });
    expect(await ask(record!.id, 'gone')).toMatchObject({ status: 404 });
  });
});
