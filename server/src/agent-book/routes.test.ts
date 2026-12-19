// The agents' book over HTTP and its push (agent-book/routes.ts), and the two read-only tools as an agent calls them.
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WebSocketServer } from 'ws';
import { memoryPersistence } from '../persistence/memory.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, until } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { AgentsBook } from './book.ts';
import { agentsRoute, attachAgents } from './routes.ts';
import { AgentsService } from './service.ts';
import { turnFactoriesOn } from '../test-factories.ts';

const DEF = { name: 'Kestrel Design', role: 'design', scope: 'all', runner: { agent: 'claude', model: 'opus', effort: 'high' }, fallbacks: [], servers: [], done: 'Screenshots in light and dark.', run: null };
const fresh = async (): Promise<AgentsService> => {
  const service = new AgentsService(new AgentsBook(memoryPersistence()));
  await turnFactoriesOn(service);
  return service;
};
const call = (service: AgentsService, path: string, method: string, body: Record<string, unknown> = {}) => agentsRoute(path.split('/'), method, async () => body, service);

describe('the routes', () => {
  it('create, read, change the definition and the instructions, restore a version and delete', async () => {
    const service = (await fresh());
    const made = await call(service, 'api/agent-book', 'POST', { def: DEF, text: 'Draw first.' });
    expect(made?.status).toBe(201);
    const id = (made!.body as { id: string }).id;
    expect((await call(service, `api/agent-book/${id}`, 'GET'))!.body).toMatchObject({ id, def: { name: 'Kestrel Design' }, text: { version: 1 } });
    expect((await call(service, `api/agent-book/${id}`, 'PATCH', { def: { ...DEF, done: 'Live too.' } }))!.body).toMatchObject({ def: { done: 'Live too.' }, text: { version: 1 } });
    expect((await call(service, `api/agent-book/${id}/instructions`, 'PUT', { text: 'Draw, then write.' }))!.body).toMatchObject({ text: { text: 'Draw, then write.', version: 2 }, versions: [{ version: 1 }] });
    expect((await call(service, `api/agent-book/${id}/restore`, 'POST', { version: 1 }))!.body).toMatchObject({ text: { text: 'Draw first.', version: 3 } });
    expect((await call(service, 'api/agent-book', 'GET'))!.body).toMatchObject({ agents: [{ id }], roles: [{ id: 'design' }, { id: 'build' }, { id: 'review' }, { id: 'orchestrator' }] });
    expect((await call(service, `api/agent-book/${id}`, 'DELETE'))!.body).toEqual({ deleted: id });
    await expect(call(service, `api/agent-book/${id}`, 'GET')).rejects.toThrow('There is no such agent.');
  });

  it('adds and removes a role of the user’s own, and refuses with the reason', async () => {
    const service = (await fresh());
    const role = (await call(service, 'api/agent-roles', 'POST', { name: 'QA', kind: 'verify', about: 'Runs it' }))!.body as { id: string };
    await expect(call(service, 'api/agent-roles', 'POST', { name: 'qa', kind: 'build' })).rejects.toThrow('There is already a role called "QA".');
    await call(service, 'api/agent-book', 'POST', { def: { ...DEF, name: 'Shop QA', role: 'QA' } });
    await expect(call(service, `api/agent-roles/${role.id}`, 'DELETE')).rejects.toBeInstanceOf(Refused);
    await expect(call(service, 'api/agent-roles/design', 'DELETE')).rejects.toThrow('Design, Build, Review and Orchestrator are built in and cannot be removed.');
    await expect(call(service, 'api/agent-book', 'POST', { def: { ...DEF, name: 'kestrel design' } })).resolves.toBeTruthy();
    await expect(call(service, 'api/agent-book', 'POST', { def: { ...DEF, name: 'Kestrel Design' } })).rejects.toThrow('There is already an agent called "kestrel design".');
    await expect(call(service, 'api/agent-book', 'POST', { def: DEF, text: 'x'.repeat(12_001) })).rejects.toThrow(/at most 12,000 characters/);
  });

  it('names every project an agent may be scoped to, by its repository keys', async () => {
    const projects = [{ projectId: 'p1', name: 'Shop', keys: ['example.com/team/shop'] }, { projectId: 'p2', name: 'Notes', keys: [] }];
    const answer = await agentsRoute('api/agent-book/scopes'.split('/'), 'GET', async () => ({}), (await fresh()), async () => projects);
    expect(answer).toEqual({ status: 200, body: { projects } });
    expect(await agentsRoute('api/agent-book/scopes'.split('/'), 'GET', async () => ({}), (await fresh()))).toEqual({ status: 200, body: { projects: [] } });
  });

  it('leaves every other path to the routes that own it, /api/agents included', async () => {
    expect(await call((await fresh()), 'api/agents', 'GET')).toBeNull();
    expect(await call((await fresh()), 'api/agents/claude/capabilities', 'GET')).toBeNull();
  });
});

describe('lessons and the learning mode', () => {
  it('sets the account’s mode and an agent’s own, learns, keeps, rewords, removes and puts back, refusing with the reason', async () => {
    const service = (await fresh());
    const { id } = (await call(service, 'api/agent-book', 'POST', { def: DEF, text: '' }))!.body as { id: string };
    expect((await call(service, 'api/agent-book', 'GET'))!.body).toMatchObject({ learning: 'ask' });
    const proposed = await service.learn(id, { text: 'Show the empty state.', from: { kind: 'design', note: 'In dark too.' }, session: 's1', version: 1 });
    expect(proposed).toMatchObject({ outcome: 'proposed', lesson: { state: 'proposed', from: { note: 'In dark too.' }, session: 's1' } });
    const key = (proposed as { lesson: { key: string } }).lesson.key;
    expect((await call(service, `api/agent-book/${id}/lessons/${key}`, 'PATCH', { keep: true }))!.body).toMatchObject({ lessons: [{ key, state: 'kept', seen: true }] });
    expect((await call(service, 'api/agent-book/learning', 'PUT', { mode: 'keep' }))!.body).toEqual({ learning: 'keep' });
    expect(await service.learn(id, { text: 'Keep bulk actions near their rows.', from: { kind: 'finding' }, session: 's2', version: 1 })).toMatchObject({ outcome: 'kept', lesson: { state: 'kept', seen: false } });
    await expect(service.learn(id, { text: 'One. Two.', from: { kind: 'user' }, session: 's2', version: 1 })).rejects.toThrow(/^A lesson is one sentence/);
    // Lessons recorded in the same millisecond are ordered by key.
    const original = (await service.agent(id)).lessons;
    const removed = (await call(service, `api/agent-book/${id}/lessons/remove`, 'POST', { keys: [key] }))!.body as { removed: unknown[] };
    expect(removed.removed).toHaveLength(1);
    expect((await service.agent(id)).lessons).toHaveLength(1);
    expect((await call(service, `api/agent-book/${id}/lessons/restore`, 'POST', { lessons: removed.removed }))!.body).toMatchObject({ lessons: original });
    await expect(call(service, `api/agent-book/${id}/lessons/remove`, 'POST', { keys: ['gone'] })).rejects.toThrow('Those lessons are not there any more.');
    await expect(call(service, `api/agent-book/${id}/learning`, 'PUT', { mode: 'often' })).rejects.toThrow(/^Choose Ask first/);
    expect((await call(service, `api/agent-book/${id}/learning`, 'PUT', { mode: 'ask' }))!.body).toMatchObject({ learn: 'ask' });
    await service.quiet(id);
    expect(await service.learn(id, { text: 'Ask before drawing.', from: { kind: 'user' }, session: 's3', version: 1 })).toMatchObject({ outcome: 'quiet' });
  });
});

describe('the push', () => {
  it('sends the view to a window as it connects and to every window once per change, never the same twice', async () => {
    const service = (await fresh());
    const sent: string[] = [];
    const ws = { OPEN: 1, readyState: 1, send: (json: string) => sent.push(json) };
    const sockets = Object.assign(new EventEmitter(), { clients: new Set([ws]) }) as unknown as WebSocketServer;
    const stop = attachAgents(sockets, service);
    sockets.emit('connection', ws);
    await until(() => sent.length === 1, 'the first view');
    expect(JSON.parse(sent[0]!)).toMatchObject({ type: 'agents', view: { agents: [] } });
    await service.create({ def: DEF, text: '' });
    await until(() => sent.length === 2, 'the view after the change');
    expect(JSON.parse(sent[1]!).view.agents[0].def.name).toBe('Kestrel Design');
    stop();
  });
});

describe('agent_list and agent_read', () => {
  it('answer from the book, the same for every agent, and refuse an agent there is not', async () => {
    const workspace = new Workspace(memoryPersistence());
    const claude = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-agent-tools-'))));
    await turnFactoriesOn(runtime);
    await runtime.agentBook.addRole({ name: 'QA', kind: 'verify', about: '' });
    const { id: factory } = await runtime.factories.create({ name: 'Kestrel' });
    const { id } = await runtime.agentBook.create({ def: DEF, text: 'Draw first.' });
    const answers: { text: string; isError?: boolean }[] = [];
    claude.script = async (turn) => {
      answers.push(await turn.options.tools.agentList(), await turn.options.tools.agentRead({ agent: 'kestrel design' }), await turn.options.tools.agentRead({ agent: 'Nobody' }));
    };
    await runtime.start({ agent: 'claude', projectId: null, prompt: 'go', permission: 'auto' });
    await until(() => answers.length === 3, 'the tool answers');
    expect(JSON.parse(answers[0]!.text)).toEqual({
      roles: [{ name: 'Design', kind: 'design' }, { name: 'Build', kind: 'build' }, { name: 'Review', kind: 'review' }, { name: 'Orchestrator', kind: 'build' }, { name: 'QA', kind: 'verify' }],
      agents: [{ id, name: 'Kestrel Design', factory, owner: factory, role: { name: 'Design', kind: 'design' }, scope: 'its whole factory', runner: 'claude · opus · high', version: 1 }],
    });
    expect(JSON.parse(answers[1]!.text)).toMatchObject({ id, instructions: 'Draw first.', done: 'Screenshots in light and dark.', earlierVersions: [] });
    expect(answers[2]).toEqual({ isError: true, text: 'There is no agent "Nobody". agent_list names them.' });
  });
});
