// A fake `opencode serve` of OpenCode 2 (2.5.1) for the adapter's tests: the `/api` routes and the event
// stream the adapter uses, in the shapes of OpenCode 2's published protocol (its openapi.json and event
// schemas). Every path outside `/api` answers a web page, as the real one does. No model runs; each
// prompt plays a scenario.
//
// Environment:
//   FAKE_OPENCODE_SCENARIO  comma-separated scenarios, one per prompt (the last repeats)
//   FAKE_OPENCODE_LOG       every request (and the process's config and arguments) as JSON lines
//   FAKE_OPENCODE_MODELS    "none": no usable model (not signed in)
//   FAKE_OPENCODE_DROP      "opening": cut the event stream while a session is being created
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';

const env = process.env;
const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
const scenarios = (env.FAKE_OPENCODE_SCENARIO || 'reply').split(',');
const log = (entry) => env.FAKE_OPENCODE_LOG && appendFileSync(env.FAKE_OPENCODE_LOG, JSON.stringify(entry) + '\n');
log({ kind: 'launch', args: process.argv.slice(2), config });

const expected = `Basic ${Buffer.from(`opencode:${env.OPENCODE_SERVER_PASSWORD}`).toString('base64')}`;
const sessions = new Map();
const streams = new Set();
const waiting = new Map(); // ask or form id -> resolve(reply)
let ids = 0;
let frames = 0;
let prompts = 0;
const id = (prefix) => `${prefix}_fake${++ids}`;
const emit = (type, data) => {
  const frame = `data: ${JSON.stringify({ id: `evt_fake${++frames}`, created: Date.now(), type, data })}\n\n`;
  for (const res of streams) res.write(frame);
};
const MODEL = { id: 'fake-1', modelID: 'fake-1', providerID: 'fakeprov', name: 'Fake One', capabilities: { tools: true, input: ['text'], output: ['text'] }, variants: [{ id: 'low' }, { id: 'high' }], time: { released: 1 }, cost: [], status: 'active', enabled: true, limit: { context: 200000, output: 8000 } };
const TOKENS = { input: 1500, output: 20, reasoning: 10, cache: { read: 400, write: 100 } };

class Interrupted extends Error {}

async function run(session, inboxID) {
  const sessionID = session.id;
  const scenario = scenarios[Math.min(prompts++, scenarios.length - 1)];
  const assistantMessageID = id('msg');
  let stop = () => undefined;
  const stopped = new Promise((_resolve, reject) => (stop = () => reject(new Interrupted())));
  stopped.catch(() => undefined);
  session.interrupt = stop;
  const answered = (requestID) => Promise.race([new Promise((resolve) => waiting.set(requestID, resolve)), stopped]);
  const text = (ordinal, words) => {
    emit('session.text.started', { sessionID, assistantMessageID, ordinal });
    const half = Math.ceil(words.length / 2);
    for (const delta of [words.slice(0, half), words.slice(half)]) emit('session.text.delta', { sessionID, assistantMessageID, ordinal, delta });
    emit('session.text.ended', { sessionID, assistantMessageID, ordinal, text: words });
  };
  const call = (name, input) => {
    const callID = id('call');
    // As 2.5.1 sends them: the name with the input's start, the input without a name.
    emit('session.tool.input.started', { sessionID, assistantMessageID, id: callID, name });
    emit('session.tool.input.ended', { sessionID, assistantMessageID, id: callID, text: JSON.stringify(input) });
    emit('session.tool.called', { sessionID, assistantMessageID, id: callID, input, executed: false });
    return callID;
  };
  emit('session.execution.started', { sessionID });
  emit('session.inbox.delivered', { sessionID, inboxID });
  emit('session.step.started', { sessionID, assistantMessageID, agent: session.agent ?? 'build', model: session.model ?? { id: 'fake-1', providerID: 'fakeprov' }, started: Date.now() });
  try {
    if (scenario === 'edit') {
      const callID = call('edit', { path: 'notes.txt', oldString: 'a', newString: 'b' });
      const requestID = id('per');
      emit('permission.asked', { id: requestID, sessionID, action: 'edit', resources: ['notes.txt'], save: ['*'], metadata: { files: [{ file: 'notes.txt', patch: '-a\n+b' }] }, source: { type: 'tool', messageID: assistantMessageID, id: callID } });
      const reply = await answered(requestID);
      if (reply.decision === 'reject') emit('session.tool.failed', { sessionID, assistantMessageID, id: callID, error: { type: 'permission.rejected', message: reply.message ?? '' }, executed: true });
      else emit('session.tool.success', { sessionID, assistantMessageID, id: callID, content: [{ type: 'text', text: 'Edited notes.txt (1 replacement)' }], executed: true });
      text(0, reply.decision === 'reject' ? 'not edited' : 'edited');
    } else if (scenario === 'shell') {
      const callID = call('shell', { command: 'ls' });
      const requestID = id('per');
      emit('permission.asked', { id: requestID, sessionID, action: 'shell', resources: ['ls'], save: ['ls *'], source: { type: 'tool', messageID: assistantMessageID, id: callID } });
      await answered(requestID);
      emit('session.tool.success', { sessionID, assistantMessageID, id: callID, content: [{ type: 'text', text: 'notes.txt' }], metadata: { status: 'completed', exit: 0 }, executed: true });
      text(0, 'listed');
    } else if (scenario === 'elicit') {
      // An MCP server asks for input through a form that is not a question.
      emit('form.created', { form: { id: 'frm_mcp', sessionID, title: 'Sign in', metadata: { kind: 'mcp-elicitation' }, fields: [{ key: 'name', type: 'string' }] } });
      text(0, 'asked');
    } else if (scenario === 'question') {
      const callID = call('question', { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] }] });
      const formID = id('frm');
      emit('form.created', { form: { id: formID, sessionID, title: 'Questions', metadata: { kind: 'question', tool: { messageID: assistantMessageID, id: callID } }, fields: [{ key: 'q0', title: 'Colour', description: 'Which colour?', type: 'string', options: [{ value: 'Red', label: 'Red', description: 'warm' }, { value: 'Blue', label: 'Blue', description: 'cool' }], custom: true }] } });
      const reply = await answered(formID);
      emit('session.tool.success', { sessionID, assistantMessageID, id: callID, content: [{ type: 'text', text: `User has answered your questions: ${JSON.stringify(reply.answer)}` }], executed: true });
      text(0, `you chose ${reply.answer.q0}`);
    } else if (scenario === 'subagent') {
      // A sub-agent runs in the background: the call returns at once and this execution ends while the child works.
      const callID = call('subagent', { agent: 'general', description: 'look', prompt: 'look around' });
      const child = { id: id('ses'), parentID: sessionID, title: 'look', location: session.location, interrupt: null };
      sessions.set(child.id, child);
      emit('session.created', { sessionID: child.id, parentID: sessionID, projectID: 'prj_fake', location: session.location, slug: 'child', title: 'look', version: '2.5.1' });
      emit('session.execution.started', { sessionID: child.id });
      child.interrupt = () => {
        child.interrupt = null;
        emit('session.execution.interrupted', { sessionID: child.id, reason: 'user' });
      };
      emit('session.tool.success', { sessionID, assistantMessageID, id: callID, content: [{ type: 'text', text: `sessionID: ${child.id}` }], metadata: { sessionID: child.id, status: 'running' }, executed: false });
      text(0, 'started a sub-agent');
    } else if (scenario === 'drop') {
      // The event stream is cut after the prompt was taken; the process lives on.
      text(0, 'half');
      for (const res of streams) res.destroy();
      await stopped;
    } else if (scenario === 'hang') {
      await stopped;
    } else if (scenario === 'fail') {
      emit('session.step.failed', { sessionID, assistantMessageID, error: { type: 'provider.auth', message: 'Invalid API key' } });
      emit('session.execution.failed', { sessionID, error: { type: 'provider.auth', message: 'Invalid API key' } });
      return;
    } else {
      text(0, 'hello');
    }
    emit('session.step.ended', { sessionID, assistantMessageID, finish: 'stop', cost: 0.0042, tokens: TOKENS });
    emit('session.execution.succeeded', { sessionID });
  } catch (error) {
    if (!(error instanceof Interrupted)) throw error;
    emit('session.step.failed', { sessionID, assistantMessageID, error: { type: 'aborted', message: 'Step interrupted' } });
    emit('session.execution.interrupted', { sessionID, reason: 'user' });
  } finally {
    session.interrupt = null;
  }
}

const routes = [
  ['GET', /^\/api\/model$/, (_m, _b, q) => ({ location: { directory: q.directory }, data: env.FAKE_OPENCODE_MODELS === 'none' ? [] : [MODEL] })],
  ['GET', /^\/api\/provider$/, (_m, _b, q) => ({ location: { directory: q.directory }, data: env.FAKE_OPENCODE_MODELS === 'none' ? [] : [{ id: 'fakeprov', name: 'Fake Provider', activation: 'auto', package: 'fake' }] })],
  ['GET', /^\/api\/model\/default$/, (_m, _b, q) => ({ location: { directory: q.directory }, data: MODEL })],
  ['GET', /^\/api\/command$/, (_m, _b, q) => ({ location: { directory: q.directory }, data: [{ name: 'init', description: 'Set the project up' }] })],
  ['GET', /^\/api\/mcp$/, (_m, _b, q) => ({ location: { directory: q.directory }, data: Object.entries(config.mcp?.servers ?? {}).map(([name, s]) => ({ name, status: { status: s.disabled ? 'disabled' : 'connected' } })) })],
  ['GET', /^\/api\/session\/active$/, () => ({ data: Object.fromEntries([...sessions.values()].filter((s) => s.interrupt).map((s) => [s.id, { type: 'running' }])) })],
  ['POST', /^\/api\/session$/, (_m, body) => {
    const session = { id: id('ses'), title: body.title, location: body.location, permissions: body.permissions ?? [], projectID: 'prj_fake', cost: 0, tokens: TOKENS, time: { created: 1, updated: 1 }, interrupt: null };
    sessions.set(session.id, session);
    emit('session.created', { sessionID: session.id, projectID: 'prj_fake', location: body.location, slug: 'fake', title: body.title, version: '2.5.1' });
    return { data: session };
  }],
  ['GET', /^\/api\/session\/([^/]+)$/, (m) => (sessions.has(m[1]) ? { data: sessions.get(m[1]) } : { status: 404, body: { _tag: 'SessionNotFoundError', sessionID: m[1], message: 'Session not found' } })],
  ['PATCH', /^\/api\/session\/([^/]+)$/, (m, body) => void Object.assign(sessions.get(m[1]), body.permissions ? { permissions: body.permissions } : {})],
  ['POST', /^\/api\/session\/([^/]+)\/model$/, (m, body) => void (sessions.get(m[1]).model = body.model)],
  ['POST', /^\/api\/session\/([^/]+)\/agent$/, (m, body) => void (sessions.get(m[1]).agent = body.agent)],
  ['POST', /^\/api\/session\/([^/]+)\/prompt$/, (m, body) => {
    const session = sessions.get(m[1]);
    const inboxID = id('msg');
    emit('session.inbox.enqueued', { sessionID: session.id, inboxID, item: { type: 'user', payload: body, delivery: 'steer' } });
    if (session.interrupt) queueMicrotask(() => emit('session.inbox.delivered', { sessionID: session.id, inboxID }));
    else void run(session, inboxID);
    return { data: { id: inboxID, sessionID: session.id, time: { created: Date.now() }, type: 'user', payload: body, delivery: 'steer' } };
  }],
  ['POST', /^\/api\/session\/([^/]+)\/compact$/, (m) => {
    const sessionID = m[1];
    const scenario = scenarios[Math.min(prompts++, scenarios.length - 1)];
    queueMicrotask(() => {
      emit('session.execution.started', { sessionID });
      emit('session.compaction.started', { sessionID, reason: 'manual' });
      if (scenario === 'drop') return void [...streams].forEach((res) => res.destroy());
      emit('session.compaction.ended', { sessionID, reason: 'manual', text: 'summary', cost: 0.001, tokens: TOKENS });
      emit('session.execution.succeeded', { sessionID });
    });
    return { data: { id: id('msg'), sessionID, time: { created: Date.now() }, type: 'compaction', payload: {}, delivery: 'steer' } };
  }],
  ['DELETE', /^\/api\/session\/([^/]+)\/form\/([^/]+)$/, () => undefined],
  ['POST', /^\/api\/session\/([^/]+)\/interrupt$/, (m) => {
    const session = sessions.get(m[1]);
    const interrupted = Boolean(session?.interrupt);
    session?.interrupt?.();
    return { interrupted };
  }],
  ['POST', /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/, (m, body) => void waiting.get(m[2])?.(body)],
  ['POST', /^\/api\/session\/([^/]+)\/form\/([^/]+)\/reply$/, (m, body) => void waiting.get(m[2])?.(body)],
  ['POST', /^\/api\/session\/([^/]+)\/fork$/, (m) => {
    const copy = { ...sessions.get(m[1]), id: id('ses'), fork: { sessionID: m[1] }, interrupt: null };
    sessions.set(copy.id, copy);
    return { data: copy };
  }],
];

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://fake');
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    if (!url.pathname.startsWith('/api/')) return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>OpenCode</title>');
    if (req.headers.authorization !== expected) return res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ _tag: 'UnauthorizedError', message: 'Authentication required' }));
    if (url.pathname === '/api/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: `evt_fake${++frames}`, type: 'server.connected', data: { stream: 'fake' } })}\n\n: heartbeat\n\n`);
      streams.add(res);
      return void res.on('close', () => streams.delete(res));
    }
    const query = { directory: url.searchParams.get('location[directory]'), message: url.searchParams.get('message') ?? undefined };
    log({ kind: 'request', method: req.method, path: url.pathname, directory: query.directory, message: query.message, body });
    // The event stream is cut while the session is being opened, and the answer comes after the cut is noticed.
    if (env.FAKE_OPENCODE_DROP === 'opening' && req.method === 'POST' && url.pathname === '/api/session') {
      for (const stream of streams) stream.destroy();
      return void setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(routes.find((r) => r[0] === 'POST' && r[1].test('/api/session'))[2]([], body ?? {}, query))), 150);
    }
    // The event stream is cut while the prompt is being taken, and the prompt is never answered: the adapter ends this
    // process, so the prompt's request fails too ("fetch failed"), and the turn must still say the stream ended.
    if (env.FAKE_OPENCODE_DROP === 'prompting' && req.method === 'POST' && /^\/api\/session\/[^/]+\/prompt$/.test(url.pathname)) {
      for (const stream of streams) stream.destroy();
      return;
    }
    // The compaction request's connection breaks first, and the event stream follows a moment later.
    if (env.FAKE_OPENCODE_DROP === 'compact-first' && req.method === 'POST' && /^\/api\/session\/[^/]+\/compact$/.test(url.pathname)) {
      req.socket.destroy();
      setTimeout(() => { for (const stream of streams) stream.destroy(); }, 50);
      return;
    }
    // A slash command runs its turn at once, and its request is refused only later, after the next turn has begun.
    const command = /^\/api\/session\/([^/]+)\/command$/.exec(url.pathname);
    if (env.FAKE_OPENCODE_COMMAND === 'late-refusal' && req.method === 'POST' && command) {
      void run(sessions.get(command[1]), id('msg'));
      return void setTimeout(() => res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ _tag: 'BadRequest', message: 'late refusal' })), 300);
    }
    // The prompt's own connection breaks first: with 'prompt-first' the event stream follows a moment later (the
    // reader notices after the request failed), with 'prompt-only' the stream stays up.
    if ((env.FAKE_OPENCODE_DROP === 'prompt-first' || env.FAKE_OPENCODE_DROP === 'prompt-only') && req.method === 'POST' && /^\/api\/session\/[^/]+\/prompt$/.test(url.pathname)) {
      req.socket.destroy();
      if (env.FAKE_OPENCODE_DROP === 'prompt-first') setTimeout(() => { for (const stream of streams) stream.destroy(); }, 50);
      return;
    }
    for (const [method, pattern, handle] of routes) {
      const match = method === req.method ? pattern.exec(url.pathname) : null;
      if (!match) continue;
      const answer = handle(match, body ?? {}, query);
      if (answer === undefined) return res.writeHead(204).end();
      if (answer.status) return res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ _tag: 'NotFound', message: `No route ${req.method} ${url.pathname}` }));
  });
});
server.listen(0, '127.0.0.1', () => console.log(`server listening on http://127.0.0.1:${server.address().port}`));
