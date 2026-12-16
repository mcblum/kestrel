import { realpath } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { WebSocket } from 'ws';
import { desktopLaunch } from './factories/store-cli.ts';
import { isSelectableAgent, SELECTABLE_AGENTS, type Session, type SessionDetail, type WorkspaceState } from './model.ts';

const usage = [
  'kestrel agent create --project <folder> --agent <' + SELECTABLE_AGENTS.join('|') + '> --prompt <text>',
  '    [--model <name>] [--effort <level>] [--base current|default] [--open]',
  'kestrel agent list [--project <folder>]',
  'kestrel agent send <id> <text>',
  'kestrel agent status|logs|watch|open|stop <id>',
  'Use --stdin instead of --prompt or send text. JSON output by default (--json accepted).',
].join('\n');

type Launch = Awaited<ReturnType<typeof desktopLaunch>>;
type Emit = (result: unknown) => void;
const summary = ({ id, agent, title, state, note, startedIn, worktreePath, branch, updatedAt }: Session) =>
  ({ id, agent, title, state, note, projectId: startedIn, worktreePath, branch, updatedAt });

async function folder(state: WorkspaceState, input: string) {
  const path = await realpath(input);
  const matches = state.projects.filter(p => !p.away).flatMap(p =>
    p.folders.filter(f => f.path === path).map(f => ({ projectId: p.id, folderId: f.id })));
  if (matches.length !== 1) throw new Error('Choose a folder registered in exactly one local Kestrel project.');
  return matches[0]!;
}

async function stdinText() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('Input exceeds 1 MiB.');
  }
  return text;
}

// Reuse the window's authenticated watch protocol. Never forward workspace-wide frames to stdout.
function watch(launch: Launch, id: string, emit: Emit): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://127.0.0.1:' + launch.port + '/ws', {
      headers: { Authorization: 'Bearer ' + launch.token }, handshakeTimeout: 10_000,
    });
    let previous = '';
    socket.on('open', () => socket.send(JSON.stringify({ type: 'watch', sessionId: id })));
    socket.on('message', raw => {
      const event = JSON.parse(String(raw));
      if (event.type === 'live' && event.sessionId === id) emit(event);
      if (event.type !== 'state') return;
      const session = (event.state as WorkspaceState).sessions.find(s => s.id === id && !s.runsOn);
      if (!session) {
        emit({ type: 'unavailable', sessionId: id });
        resolve();
        socket.close();
        return;
      }
      const current = summary(session);
      const key = JSON.stringify(current);
      if (key !== previous) emit({ type: 'status', session: current });
      previous = key;
    });
    socket.on('error', () => reject(new Error('Could not watch Kestrel on this computer.')));
    socket.on('close', () => reject(new Error('Kestrel disconnected.')));
  });
}

export async function agents(args: string[], dataDir: string, emit: Emit) {
  const [verb, ...rest] = args;
  const create = verb === 'create';
  const list = verb === 'list';
  const send = verb === 'send';
  if (!verb || !['create', 'list', 'send', 'status', 'logs', 'watch', 'open', 'stop'].includes(verb)) throw new Error(usage);
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true,
    options: {
      json: { type: 'boolean' }, project: { type: 'string' }, stdin: { type: 'boolean' },
      prompt: { type: 'string' }, agent: { type: 'string' }, model: { type: 'string' },
      effort: { type: 'string' }, base: { type: 'string' }, open: { type: 'boolean' },
    },
  });
  const allowed = list ? ['project'] : send ? ['stdin'] : [];
  if (!create && Object.keys(values).some(key => key !== 'json' && !allowed.includes(key))) throw new Error(usage);
  const [id, message] = positionals;
  if (positionals.length !== (list || create ? 0 : send && !values.stdin ? 2 : 1)) throw new Error(usage);
  if (create && (!values.project || !isSelectableAgent(values.agent) || (values.stdin && values.prompt !== undefined))) throw new Error(usage);
  const text = values.stdin ? await stdinText() : create ? values.prompt : message;
  if ((create || send) && !text?.trim()) throw new Error('Provide a nonempty message.');
  const launch = await desktopLaunch(dataDir);
  async function api<T>(path: string, body?: object): Promise<T> {
    const response = await fetch('http://127.0.0.1:' + launch.port + '/api/' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: 'Bearer ' + launch.token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (response.status === 204) return undefined as T;
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? 'Kestrel refused the request.');
    return result as T;
  }
  const state = await api<WorkspaceState>('state');
  const target = values.project !== undefined ? await folder(state, values.project) : undefined;
  const local = state.sessions.filter(s => !s.runsOn);
  const path = (key: string) => 'sessions/' + encodeURIComponent(key);
  if (list) return emit(local.filter(s => !target || (s.startedIn === target.projectId && s.folderId === target.folderId)).map(summary));
  if (create) {
    const session = await api<Session>('sessions', {
      ...target, groupId: null, agent: values.agent, prompt: text, model: values.model,
      modelChosen: !!values.model, effort: values.effort, base: values.base,
    });
    // Creation succeeded even if the window closed. Preserve the id so callers never need to retry creation.
    let openError: string | undefined;
    if (values.open) {
      try { await api(path(session.id) + '/open', {}); }
      catch (error) { openError = String(error); }
    }
    return emit({ ...summary(session), openError });
  }
  const session = local.find(s => s.id === id);
  if (!id || !session) throw new Error('No active local session with that id.');
  switch (verb) {
    case 'status': return emit(summary(session));
    case 'logs': return emit({ id, messages: (await api<SessionDetail>(path(id))).messages });
    case 'watch': return watch(launch, id, emit);
    case 'open': return emit(await api(path(id) + '/open', {}));
    case 'send': return emit({ id, ...await api<{ outcome: string }>(path(id) + '/reply', { text }) });
    case 'stop': await api(path(id) + '/stop', {}); return emit({ id, requested: true });
  }
}

export async function agentCli(args: string[], context: { dataDir: string; node: boolean }): Promise<number> {
  try {
    if (args.length === 1 && ['--help', '-h'].includes(args[0]!)) { console.log(usage); return 0; }
    if (context.node) throw new Error('Agent commands require a desktop Kestrel server.');
    await agents(args, context.dataDir, result => console.log(JSON.stringify(result)));
    return 0;
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    return 2;
  }
}
