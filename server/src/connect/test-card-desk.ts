// The desk the tests of file.read and design.shotRead ask (dispatcher-card-files*.test.ts): a real runtime with fake
// agents, sessions working in Kestrel's scratch folder, and a phone asking through the dispatcher. Not imported by the app.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect } from 'vitest';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { SELECTABLE_AGENTS, type Agent, type ChatMessage } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { createProject } from '../project-store.ts';
import { SessionRuntime } from '../runtime.ts';
import { CONNECT_PROTOCOL_VERSION, type ConnectResponse } from '@kestrel/agent-contract/shared/connect-ops';
import { DESIGN_KIND } from '@kestrel/agent-contract/shared/design-review';
import { FakeAgents } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { ConnectDispatcher } from './dispatcher.ts';

const MAC = 'mac-1';
const PHONE = 'phone-1';
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let open: ConnectDispatcher[] = [];
let fakes: FakeAgents[] = [];
afterEach(async () => {
  for (const d of open) d.close();
  for (const f of fakes) await f.settled();
  open = [];
  fakes = [];
});

/** A desktop whose sessions work in Kestrel's scratch folder, and a phone asking it. */
export async function desk(keptOff: () => boolean = () => false) {
  const db = memoryPersistence();
  const workspace = new Workspace(db);
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-card-files-')));
  const scratch = join(data, 'scratch');
  mkdirSync(scratch, { recursive: true });
  const adapters = Object.fromEntries(
    SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => {
      const fake = new FakeAgents();
      fakes.push(fake);
      return [a, { ...fake.adapter(), agent: a }];
    }),
  );
  const runtime = new SessionRuntime(workspace, adapters, data);
  const project = await createProject(workspace, { name: 'Shop' });
  const dispatcher = new ConnectDispatcher({ workspace, runtime, deviceId: MAC, here: 'your Mac', send: () => undefined, keptOff: () => [], projectKeptOff: (id) => id === project.id && keptOff() });
  open.push(dispatcher);
  let n = 0;
  const ask = async (op: string, args: Record<string, unknown>): Promise<ConnectResponse> =>
    (await dispatcher.receive({ v: CONNECT_PROTOCOL_VERSION, from: PHONE, to: MAC, kind: 'request', id: `q${++n}`, body: { op, args } }))!.body as ConnectResponse;
  const start = async (agent: Agent = 'claude') => {
    const session = await runtime.start({ agent, projectId: project.id, prompt: 'go' });
    for (const f of fakes) await f.settled();
    await runtime.idle(session.id);
    return session;
  };
  /** The agent puts a file in front of the user; the message that holds its card. */
  const sendFile = async (sessionId: string, path: string): Promise<ChatMessage> => {
    const result = await runtime.display.hostFor(sessionId).sendFile({ path });
    expect(result.isError).toBeFalsy();
    const detail = await workspace.detail(sessionId);
    const messages = runtime.overlay(sessionId)?.messages ?? detail!.messages;
    return messages.filter((m) => m.file).at(-1)!;
  };
  return { db, workspace, runtime, data, scratch, project, ask, start, sendFile };
}

export const refused = (reason: string) => ({ ok: false, reason });

export type CardDesk = Awaited<ReturnType<typeof desk>>;

/** A design card in a session (its own designer unless one is given), as Kestrel raises one when a Design part ends. */
export async function designCard(d: CardDesk, shots: { name: string; kind: 'raw' | 'attachment'; ref: string; sessionId: string }[], given?: { id: string }) {
  const host = given ?? (await d.start('claude'));
  const card = (await d.runtime.suggestions.raise(host.id, host.id, { kind: DESIGN_KIND, designerId: host.id, title: 'Draw the checkout', agent: 'codex', designer: 'Astra', model: 'gpt', starterId: host.id, shots, live: null, spend: null }))!;
  return { host, card };
}
