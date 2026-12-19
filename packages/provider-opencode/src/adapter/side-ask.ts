// OpenCode's side ask (agents/side-ask.ts): stage 0's recipe, whole (docs/spike-results.md, "Bearings", part 1).
// - A temporary folder of its own, and `opencode serve` started through the start gate (one-at-a-time.ts).
// - A custom agent whose `prompt` is the instruction and whose every permission is denied: only that replaces
//   OpenCode's own provider prompt, and the deny takes every tool away.
// - The isolation switches and `--pure`, so the user's global instructions, project files and skills do not reach
//   the model; the user's MCP servers switched off by name, as the adapter does.
// - The session made with a title: without one OpenCode spends a second, uncounted ask titling it.
// - A time limit, after which `session.status` is read for the provider's reason (OpenCode retries a refusal by
//   itself and the prompt just waits), and the ask aborted.
// - The session and the folder deleted afterwards, whatever happened.
// No structured-output option: it needs a tool. Plain JSON is asked for and parsed strictly by the caller.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AskTokens } from '@kestrel/agent-host/shared/bearings-spend';
import { sleep } from '@kestrel/agent-host/agents/title-request';
import { SideAskFailed, type SideAsk } from '@kestrel/agent-host/agents/side-ask';
import { call, clientFor } from './client.ts';
import type { Launch, OpencodeServer } from './process.ts';
import { configuredServers } from './user-config.ts';

type Env = Record<string, string | undefined>;
type Answer<T> = Promise<{ data?: T; error?: unknown; response?: Response }>;

/** The part of OpenCode's client a side ask uses. */
export interface AskClient {
  session: {
    create(body: { title: string }): Answer<{ id: string }>;
    prompt(body: { sessionID: string; agent: string; variant?: string; model?: { providerID: string; modelID: string }; parts: { type: 'text'; text: string }[] }): Answer<{ info: unknown; parts: unknown[] }>;
    status(): Answer<unknown>;
    abort(body: { sessionID: string }): Answer<unknown>;
    delete(body: { sessionID: string }): Answer<unknown>;
  };
}

export interface OpencodeSideAskDeps {
  /** Through the start gate, as the adapter's are. */
  launch: Launch;
  env: Env;
  /** The MCP server names the user's OpenCode files define for a folder. */
  servers?: (folder: string, env: Env) => string[];
  client?: (server: OpencodeServer, folder: string) => AskClient;
  makeFolder?: () => string;
  removeFolder?: (folder: string) => void;
  wait?: (ms: number) => Promise<void>;
}

/** The isolation switches stage 0 found keep the user's own instructions, project files and skills out. */
export const ASK_ISOLATION: Readonly<Env> = { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1' };
export const ASK_AGENT = 'kestrel-side-ask';
export const ASK_TITLE = 'Kestrel side ask';

/** The process's configuration: the user's MCP servers off, sharing and updates off, and the one agent with no permissions. */
export function askConfig(instruction: string, servers: readonly string[]): Record<string, unknown> {
  return {
    autoupdate: false,
    share: 'disabled',
    mcp: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
    agent: { [ASK_AGENT]: { mode: 'primary', prompt: instruction, permission: 'deny', description: 'One answer, no tools' } },
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/** The answer's tokens (`info.tokens`), in the four numbers. OpenCode reports reasoning apart: it is counted as output, as Claude's thinking is. */
export function opencodeTokens(info: unknown): AskTokens | null {
  const t = isObj(info) && isObj(info.tokens) ? info.tokens : null;
  if (!t) return null;
  const cache = isObj(t.cache) ? t.cache : {};
  const output = n(t.output) === undefined && n(t.reasoning) === undefined ? undefined : (n(t.output) ?? 0) + (n(t.reasoning) ?? 0);
  return { input: n(t.input), cacheRead: n(cache.read), cacheWrite: n(cache.write), ...(output === undefined ? {} : { output }) };
}

/** The provider's reason a session is waiting, from `session.status`: "retry, Free usage exceeded". */
function statusReason(status: unknown, sessionID: string): string | null {
  const mine = isObj(status) ? status[sessionID] : null;
  if (!isObj(mine) || typeof mine.type !== 'string') return null;
  return typeof mine.message === 'string' && mine.message ? `${mine.type}, ${mine.message}` : mine.type;
}

export function opencodeSideAsk(deps: OpencodeSideAskDeps): SideAsk {
  const servers = deps.servers ?? ((folder, env) => configuredServers(folder, env));
  const clientOf = deps.client ?? ((server, folder) => clientFor(server, folder) as unknown as AskClient);
  const makeFolder = deps.makeFolder ?? (() => mkdtempSync(join(tmpdir(), 'kestrel-ask-')));
  const removeFolder = deps.removeFolder ?? ((folder) => rmSync(folder, { recursive: true, force: true }));
  const wait = deps.wait ?? sleep;
  return {
    agent: 'opencode',
    async ask({ instruction, input, model, effort, timeoutMs }) {
      const folder = makeFolder();
      let server: OpencodeServer | null = null;
      let client: AskClient | null = null;
      let sessionID: string | null = null;
      try {
        const env = { ...deps.env, ...ASK_ISOLATION };
        server = await deps.launch({ env, config: askConfig(instruction, servers(folder, deps.env)), pure: true, onExit: () => undefined });
        client = clientOf(server, folder);
        sessionID = (await call('make a session', client.session.create({ title: ASK_TITLE }))).id;
        const slash = model.indexOf('/');
        const chosen = model && slash > 0 ? { model: { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) } } : {};
        const answering = call('answer', client.session.prompt({ sessionID, agent: ASK_AGENT, ...chosen, ...(effort ? { variant: effort } : {}), parts: [{ type: 'text', text: input }] }));
        const answer = await Promise.race([answering, wait(timeoutMs).then(() => 'timeout' as const)]);
        if (answer === 'timeout') {
          answering.catch(() => undefined);
          const reason = statusReason(await call('read its status', client.session.status()).catch(() => null), sessionID);
          await call('stop the ask', client.session.abort({ sessionID })).catch(() => undefined);
          throw new SideAskFailed(`OpenCode did not answer within ${Math.round(timeoutMs / 1000)} seconds${reason ? ` (OpenCode: ${reason})` : ''}.`);
        }
        const tokens = opencodeTokens(answer.info);
        const error = isObj(answer.info) && isObj(answer.info.error) ? answer.info.error : null;
        if (error) {
          const data = isObj(error.data) ? error.data : {};
          throw new SideAskFailed(`OpenCode answered with an error: ${typeof data.message === 'string' && data.message ? data.message : typeof error.name === 'string' ? error.name : 'unknown'}`, tokens);
        }
        const parts = Array.isArray(answer.parts) ? answer.parts.filter(isObj) : [];
        const text = parts.filter((p) => p.type === 'text' && p.synthetic !== true).map((p) => (typeof p.text === 'string' ? p.text : '')).join('').trim();
        return { text, tokens };
      } catch (error) {
        if (error instanceof SideAskFailed) throw error;
        throw new SideAskFailed(error instanceof Error ? error.message : String(error));
      } finally {
        if (client && sessionID) await call('delete the session', client.session.delete({ sessionID })).catch(() => undefined);
        server?.kill();
        removeFolder(folder);
      }
    },
  };
}
