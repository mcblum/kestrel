// The agents' book over HTTP (shared/account-agents.ts, agent-book/service.ts), in the style of the jobs' routes, and its
// own push channel: every window holds the view once, in the store's `agents` slice, filled from `{ type: 'agents', view }`.
//
// Under /api/agent-book: /api/agents is the coding agents' own (their models, capabilities, sign-in).
//
//   GET    /api/agent-book                       the view: agents and roles
//   POST   /api/agent-book                       { def, text } → { id }
//   GET    /api/agent-book/scopes                every project an agent may be scoped to: its id, name and repository keys
//   GET    /api/agent-book/:id                   one agent, whole
//   PATCH  /api/agent-book/:id                   { def }: its definition
//   PUT    /api/agent-book/:id/instructions      { text }: the next version
//   POST   /api/agent-book/:id/restore           { version }: an earlier version made the next
//   DELETE /api/agent-book/:id
//   PUT    /api/agent-book/learning              { mode }: the account's learning mode
//   PUT    /api/agent-book/try-first             { on }: "Try it before it is called done"
//   PUT    /api/agent-book/factories             { on }: "Enable factories" (Settings → Experimental); off is refused
//                                                while runs of the account's workflows are under way
//
// The switch gates factory-owned agents and the global try-first setting. Project agents and roles can be edited either way.
//   PUT    /api/agent-book/:id/learning          { mode }: the agent's own, or null for the account's
//   PATCH  /api/agent-book/:id/lessons/:key      { keep?, seen?, text? }
//   POST   /api/agent-book/:id/lessons/remove    { keys } → { removed }: the lessons as they were, for Undo
//   POST   /api/agent-book/:id/lessons/restore   { lessons }: Undo of a removal
//   POST   /api/agent-roles                  { name, kind, about } → the role
//   DELETE /api/agent-roles/:id
import type { WebSocket, WebSocketServer } from 'ws';
import type { AgentScope } from './scope.ts';
import { localAgentProject } from '@kestrel/agent-contract/shared/account-agents';
import { Refused } from '@kestrel/agent-contract/refused';
import type { AgentsService } from './service.ts';

type Answer = { status: number; body: unknown } | null;


export async function agentsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: AgentsService, scopes: () => Promise<AgentScope[]> = async () => [], running: () => Promise<string | null> = async () => null): Promise<Answer> {
  if (parts[1] === 'agent-book' && parts.length === 3 && parts[2] === 'factories' && method === 'PUT') return { status: 200, body: await service.setFactories((await body()).on, running) };
  if (parts[1] === 'agent-book' && parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts[1] === 'agent-roles') {
    if (parts.length === 2 && method === 'POST') return { status: 201, body: await service.addRole(await body()) };
    if (parts.length === 3 && method === 'DELETE') return { status: 200, body: await service.removeRole(parts[2]!) };
    return null;
  }
  if (parts[1] !== 'agent-book') return null;
  const id = parts[2];
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts.length === 2 && method === 'POST') {
    const raw = await body();
    const def = raw.def as { factory?: unknown; scope?: unknown } | undefined;
    if (def?.factory !== null) service.switch.require();
    else if (!(await scopes()).some((project) => project.keys.length ? project.keys.includes(def.scope as string) : localAgentProject(project.projectId) === def.scope)) {
      throw new Refused('Choose a registered project to own this agent.');
    }
    return { status: 201, body: await service.create(raw) };
  }
  if (!id) return null;
  if (parts.length === 3 && id === 'scopes' && method === 'GET') return { status: 200, body: { projects: await scopes() } };
  if (parts.length === 3 && id === 'try-first' && method === 'PUT') {
    service.switch.require();
    return { status: 200, body: await service.setTryFirst((await body()).on) };
  }
  // The account's channels are not a factory's (shared/notify-channels.ts): saved whether or not Factories is on.
  // Settings → Notifications uses /api/notify-channels (notify-channels/routes.ts), which also keeps the secret in Vault.
  if (parts.length === 4 && id === 'channels' && (method === 'PUT' || method === 'DELETE')) {
    const name = decodeURIComponent(parts[3]!);
    return { status: 200, body: await service.setChannel(name, method === 'DELETE' ? null : (await body()).channel) };
  }
  if (parts.length === 3 && id === 'learning' && method === 'PUT') return { status: 200, body: await service.setLearning((await body()).mode) };
  if (!service.switch.on && (await service.agent(id)).def.factory !== null) service.switch.require();
  if (parts.length === 4 && parts[3] === 'learning' && method === 'PUT') return { status: 200, body: await service.setAgentLearning(id, (await body()).mode ?? null) };
  if (parts.length === 5 && parts[3] === 'lessons' && parts[4] === 'remove' && method === 'POST') return { status: 200, body: await service.removeLessons(id, (await body()).keys) };
  if (parts.length === 5 && parts[3] === 'lessons' && parts[4] === 'restore' && method === 'POST') return { status: 200, body: await service.restoreLessons(id, (await body()).lessons) };
  if (parts.length === 5 && parts[3] === 'lessons' && method === 'PATCH') return { status: 200, body: await service.changeLesson(id, parts[4]!, await body()) };
  if (parts.length === 3 && method === 'GET') return { status: 200, body: await service.agent(id) };
  if (parts.length === 3 && method === 'PATCH') {
    const { def } = await body();
    const owner = (await service.agent(id)).def;
    const draft = def as { factory?: unknown } | null;
    if (owner.factory === null && draft) return { status: 200, body: await service.changeDefinition(id, { ...draft, factory: null, scope: owner.scope }) };
    if (draft?.factory === null) throw new Refused('Create a project agent to assign this role directly to a project.');
    return { status: 200, body: await service.changeDefinition(id, def) };
  }
  if (parts.length === 3 && method === 'DELETE') return { status: 200, body: await service.delete(id) };
  if (parts.length === 4 && parts[3] === 'instructions' && method === 'PUT') return { status: 200, body: await service.changeInstructions(id, (await body()).text) };
  if (parts.length === 4 && parts[3] === 'restore' && method === 'POST') return { status: 200, body: await service.restore(id, (await body()).version) };
  return null;
}

/** The view pushed whole to every window when it changes, and to each window as it connects; one serialization per change. */
export function attachAgents(sockets: WebSocketServer, service: AgentsService): () => void {
  return attachView(sockets, { type: 'agents', what: 'the agents', view: () => service.view(), onChange: (listener) => service.onChange(listener) });
}

/**
 * A view pushed whole as `{ type, view }` to every window when it changes (at most once per microtask, and only when its
 * JSON changed), and to each window as it connects: the agents', the workflows' (workflows/routes.ts).
 */
export function attachView(sockets: WebSocketServer, push: { type: string; what: string; view: () => Promise<unknown>; onChange: (listener: () => void) => () => void }): () => void {
  const send = (ws: WebSocket, json: string) => ws.readyState === ws.OPEN && ws.send(json);
  const view = async () => JSON.stringify({ type: push.type, view: await push.view() });
  const failure = (error: unknown) => console.error(`[kestrel] could not send ${push.what}`, error);
  const connected = (ws: WebSocket) => void view().then((json) => send(ws, json), failure);
  let previous: string | null = null;
  let pending = false;
  let closed = false;
  const refresh = () => {
    if (pending || closed) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      void view().then((json) => {
        if (closed || previous === json) return;
        previous = json;
        for (const ws of sockets.clients) send(ws, json);
      }, failure);
    });
  };
  sockets.on('connection', connected);
  const unsubscribe = push.onChange(refresh);
  return () => {
    closed = true;
    unsubscribe();
    sockets.off('connection', connected);
  };
}
