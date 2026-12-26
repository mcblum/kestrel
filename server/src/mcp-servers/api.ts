// HTTP routes for the account's MCP servers (Settings → MCP servers, and a project's Settings tab).
// The UI's only: no Kestrel tool reaches them (an agent's proposing tool is a later stage). No answer
// carries a secret value: a server comes back as `McpServerView`, each secret only "set" or not.
// `<server>`: its name, or the id of its record.
//
//   GET    /api/mcp-servers                      200 { servers, storage }   (what runs on this computer)
//   GET    /api/mcp-servers/account              200 McpAccountList         (every server, its versions, where each runs)
//   POST   /api/mcp-servers                      201 McpSaved               (add; `projects` and `computers`: "all" or ids)
//   GET    /api/mcp-servers/<server>             200 McpServerView          (one that runs here)
//   PUT    /api/mcp-servers/<server>             200 McpSaved               (change; the name stays). In both a value may ask
//                                                                            for a new Vault secret (`create`) and be given for
//                                                                            other computers (`others`): save.ts
//   GET    /api/mcp-servers/<server>/values/<computer>  200 McpValuesThere  (which of its own values that computer has)
//   POST   /api/mcp-servers/<server>/values/<computer>/share  200 { vaultId, name }  ({ name, as? }: that computer puts its
//                                                                            own secret for `name` in Vault, for every computer)
//   PATCH  /api/mcp-servers/<server>             204                        ({ projects?, computers? } alone)
//   POST   /api/mcp-servers/<server>/resolve     204                        ({ use: id } or { names: { id: name } })
//   DELETE /api/mcp-servers/<server>             204                        (its values are deleted too; 200 { valuesLeft,
//                                                                            message } when they could not be yet)
//   GET    /api/mcp-servers/status/<computer>    200 McpStatusThere         ({ servers: { name: McpStatus }, home }: its user
//                                                                            folder, null when it is not known)
//   POST   /api/mcp-servers/<server>/test        200 ProbeResult            ({ computer? }: starts or reaches it once)
//   GET    /api/mcp-servers/found/<computer>     200 McpFoundThere          (servers set up in other apps there)
//   POST   /api/mcp-servers/found/<computer>/bring  201 { name }            ({ key }: into Kestrel, on that computer)
//                                                   201 { name, id, pin } & CoverResult  ({ key, seen, covers?, run? }: as the one server
//                                                                            for its copies, as below)
//   POST   /api/mcp-servers/<server>/cover       200 CoverResult            ({ pin, copies: [{ computer, key, seen }], run?: [computer] }: it
//                                                                            stands for them, and runs on those of `run` too)
//   POST   /api/mcp-servers/found/<computer>/use    204                     ({ name, on }: its sessions use it as it is)
//   POST   /api/mcp-servers/<server>/setup       202                        ({ computer }: installs what its command needs)
//
// A computer other than this one is asked through the funnel (held-ops.ts), and only for how a server stands there, a
// Test, a setup step and what other apps there have: what a server is and where it runs is changed in this computer's book, which the sync carries.
import { homedir } from 'node:os';
import { asHome, asMcpStatus, asMcpValues, unknownThere, type ConnectOp, type McpFoundServers, type McpFoundThere, type McpStatusThere, type McpValuesThere } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { copiesOf, coverCopies } from './cover-copies.ts';
import type { Brought, FoundServers } from './found.ts';
import { saveServer, type SaveDeps } from './save.ts';
import { changedSinceShown, type McpServerStore } from './store.ts';
import { askToShare } from './take-value.ts';
import { NotAnswered } from '@kestrel/held';
import { PROBE_TIMEOUT_MS, type ProbeResult } from './probe.ts';
import type { McpStatuses } from './status.ts';

export type McpAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

export interface McpServersApi {
  store: McpServerStore;
  /** This computer's Vault; null outside an account. */
  vault: SaveDeps['vault'];
  found: FoundServers;
  statuses: McpStatuses;
  /** One operation carried out on a computer of the account, this one included (@kestrel/held). */
  perform(op: ConnectOp, args: Record<string, unknown>, at: string, timeoutMs?: number): Promise<unknown>;
  /** How long a computer may take to read of a change (cover-copies.ts); shorter in tests. */
  readWithinMs?: number;
}

/** A Test there runs as long as a Test here can, with time for the frames each way. */
export const REMOTE_TEST_TIMEOUT_MS = PROBE_TIMEOUT_MS + 15_000;

/** A removal whose value cleanup failed: the server is gone, and its values are deleted on a later try. */
const valuesLeftAnswer = (name: string) => ({ valuesLeft: true, message: `Removed ${name}. Its secret values could not be deleted from this computer yet; Kestrel tries again the next time it changes or lists MCP servers here.` });

export async function mcpServersRoute(parts: readonly string[], method: string, readBody: ReadBody, api: McpServersApi | undefined): Promise<McpAnswer | null> {
  if (parts[1] !== 'mcp-servers') return null;
  if (!api) return { status: 409, body: { error: 'MCP servers are not available in this copy of Kestrel.' } };
  const { store } = api;
  if (parts.length === 2) {
    if (method === 'GET') return { status: 200, body: await store.list() };
    if (method === 'POST') return { status: 201, body: await saveServer(api, null, await readBody()) };
    return null;
  }
  if (parts.length === 3 && parts[2] === 'account' && method === 'GET') return { status: 200, body: await store.account() };
  if (parts.length === 4 && parts[2] === 'status' && method === 'GET') return { status: 200, body: await statusOf(api, decodeURIComponent(parts[3]!)) };
  if (parts[2] === 'found' && parts.length === 4 && method === 'GET') return { status: 200, body: await foundOn(api, decodeURIComponent(parts[3]!)) };
  if (parts[2] === 'found' && parts.length === 5 && method === 'POST') return foundChange(api, decodeURIComponent(parts[3]!), parts[4]!, await readBody());
  const ref = decodeURIComponent(parts[2]!);
  if (parts.length === 3) {
    if (method === 'GET') return { status: 200, body: await store.view(ref) };
    if (method === 'PUT') return { status: 200, body: await saveServer(api, ref, await readBody()) };
    if (method === 'PATCH') {
      await store.place(ref, await readBody());
      return { status: 204, body: null };
    }
    if (method === 'DELETE') {
      const { name, valuesLeft } = await store.remove(ref);
      return valuesLeft ? { status: 200, body: valuesLeftAnswer(name) } : { status: 204, body: null };
    }
    return null;
  }
  if (parts[3] === 'values' && parts.length === 5 && method === 'GET') return { status: 200, body: await valuesOn(api, ref, decodeURIComponent(parts[4]!)) };
  if (parts[3] === 'values' && parts.length === 6 && parts[5] === 'share' && method === 'POST') return { status: 200, body: await shareValue(api, ref, decodeURIComponent(parts[4]!), await readBody()) };
  if (parts.length !== 4 || method !== 'POST') return null;
  const body = await readBody();
  if (parts[3] === 'resolve') {
    const names = body.names;
    if (typeof body.use === 'string') await store.resolve(ref, { use: body.use });
    else if (typeof names === 'object' && names !== null && !Array.isArray(names) && Object.values(names).every((n) => typeof n === 'string')) await store.resolve(ref, { names: names as Record<string, string> });
    else throw new Refused('Choose one version, or give each its own name.');
    return { status: 204, body: null };
  }
  if (parts[3] !== 'test' && parts[3] !== 'setup' && parts[3] !== 'cover') return null;
  if (parts[3] === 'cover') {
    if (typeof body.pin !== 'string') throw new Refused('Say which server the copies are for, as it was shown.');
    const id = await store.idOf(ref), server = await store.listed(id);
    if (server?.pin !== body.pin) throw new Refused(changedSinceShown(server?.def.name ?? ref));
    return { status: 200, body: await coverCopies(api, { id, pin: body.pin }, copiesOf(body.copies), computersOf(body.run)) };
  }
  const computer = typeof body.computer === 'string' ? body.computer : store.me();
  const server = await store.on(computer, ref);
  if (!server) throw new Refused('That server does not run on that computer. Choose the computer for it first.');
  if (parts[3] === 'test') return { status: 200, body: await testServer(api, server.name, computer) };
  if (computer === store.me()) await api.statuses.setUp(server.id);
  else await api.perform('mcp.setup', { id: server.id }, computer);
  return { status: 202, body: { started: true } };
}

/**
 * How every server that should run on one computer stands there, and its user folder, which says whether a command's path
 * can be there: asked even when no server runs there, since one may be about to. One that cannot be asked is not known,
 * never assumed.
 */
async function statusOf({ store, statuses, perform }: McpServersApi, computer: string): Promise<McpStatusThere> {
  const servers = await store.askable(computer);
  const all = (state: 'offline' | 'older'): McpStatusThere => ({ servers: Object.fromEntries(servers.map(({ name }) => [name, { state }])), home: null });
  const asks = servers.map(({ id, key, projects }) => ({ id, key, projects }));
  let answer: { servers?: Record<string, unknown>; projects?: unknown; home?: unknown } | null;
  try {
    answer = computer === store.me() ? { servers: await statuses.of(asks), projects: true, home: homedir() } : ((await perform('mcp.status', { servers: asks }, computer)) as typeof answer);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return all(unknownThere('mcp.status', error.message) ? 'older' : 'offline');
  }
  // One from before it knew of projects says ready when the server starts, whether or not a session there gets it,
  // and cannot say that it has not read a change of the projects: put on every project here, it may not be there yet.
  const knowsProjects = answer?.projects === true;
  const known = Object.fromEntries(servers.map(({ id, name }) => {
    const status = asMcpStatus(answer?.servers?.[id]);
    return [name, status.state === 'ready' && !knowsProjects ? { ...status, unsure: true as const } : status];
  }));
  return { servers: known, home: asHome(answer?.home) };
}

/** Which of a server's own values one computer has; one that cannot be asked is not known. */
async function valuesOn({ store, perform }: McpServersApi, ref: string, computer: string): Promise<McpValuesThere> {
  const server = await store.on(computer, ref);
  const asked = server && (await store.askable(computer)).find((s) => s.id === server.id);
  if (!asked) return { state: 'syncing' };
  if (computer === store.me()) return store.ownValues(asked.id, asked.key);
  try { return asMcpValues(await perform('mcp.values', { id: asked.id, key: asked.key }, computer)); }
  catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { state: unknownThere('mcp.values', error.message) ? 'older' : 'offline' };
  }
}

/** Computers as a window names them. */
function computersOf(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (Array.isArray(raw) && raw.every((id) => typeof id === 'string')) return raw as string[];
  throw new Refused('Computers must be a list of them.');
}

/** One computer's own secret made the one for every computer, by that computer itself. What went wrong is said, never the value. */
async function shareValue(api: McpServersApi, ref: string, computer: string, body: Record<string, unknown>): Promise<{ vaultId: string; name: string }> {
  const { name, as = name } = body;
  if (typeof name !== 'string' || !name || typeof as !== 'string' || !as.trim()) throw new Refused('Say which value to put in Vault, and its name there.');
  const answer = await askToShare(api, ref, { computer, key: name, as: as.trim() });
  if (answer.state === 'shared') return { vaultId: answer.vaultId, name: answer.name };
  const there = (await api.store.account()).computers.find((c) => c.id === computer)?.name ?? 'That computer';
  throw new Refused(answer.state === 'late'
    // Not answered in time is not known: it may be done.
    ? `${there} did not answer in time. It may have moved ${name} to Vault: reload to see before you try again.`
    : `${there} has not read the last change of this server yet. Try again in a moment.`);
}

/** What other apps on one computer have. One that cannot be asked says so. */
async function foundOn({ store, found, perform }: McpServersApi, computer: string): Promise<McpFoundThere> {
  if (computer === store.me()) return { state: 'ready', ...(await found.list(null)) };
  try { return { state: 'ready', ...((await perform('mcp.found', {}, computer)) as McpFoundServers) }; }
  catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { state: unknownThere('mcp.found', error.message) ? 'older' : 'offline' };
  }
}

async function foundChange(api: McpServersApi, computer: string, what: string, body: Record<string, unknown>): Promise<McpAnswer | null> {
  const { store, found, perform } = api;
  const here = computer === store.me();
  if (what === 'bring') {
    if (typeof body.key !== 'string') throw new Refused('Say which server to bring in.');
    const { key, seen } = body;
    if (seen === undefined) return { status: 201, body: here ? await found.bring({ key }, null) : await perform('mcp.bring', { key }, computer) };
    if (typeof seen !== 'string') throw new Refused('Say which copy to bring in, as it was shown.');
    const copies = copiesOf(body.covers ?? []), run = computersOf(body.run);
    const args = { key, seen, covers: copies.filter((c) => c.computer === computer).map((c) => ({ key: c.key, seen: c.seen })) };
    const brought = (here ? await found.bring(args, null) : await perform('mcp.bring', args, computer)) as Brought;
    // The server is there now; what another computer could not do for its copies is said and does not undo it.
    const others = brought.id === undefined || brought.pin === undefined ? { covered: [], left: [], missing: [] } : await coverCopies(api, { id: brought.id, pin: brought.pin }, copies.filter((c) => c.computer !== computer), run);
    return { status: 201, body: {
      name: brought.name, id: brought.id, pin: brought.pin, missing: others.missing,
      covered: [...(brought.covered ?? []).map((k) => ({ computer, key: k })), ...others.covered],
      left: [...(brought.refused ?? []).map((r) => ({ computer, ...r })), ...others.left],
    } };
  }
  if (what !== 'use') return null;
  if (typeof body.name !== 'string' || typeof body.on !== 'boolean') throw new Refused('Say which server, and whether to use it.');
  if (here) await found.use(body.name, body.on, null);
  else await perform('mcp.use', { name: body.name, on: body.on }, computer);
  return { status: 204, body: null };
}

/** Settings' Test: starts or reaches the server once as saved; a value Vault cannot give is said as a failed test. */
export async function testServer({ store, statuses, perform }: McpServersApi, name: string, computer: string): Promise<ProbeResult> {
  if (computer !== store.me()) {
    try { return await perform('mcp.test', { name }, computer, REMOTE_TEST_TIMEOUT_MS) as ProbeResult; }
    catch (error) {
      if (error instanceof NotAnswered) return { ok: false, error: error.message };
      throw error;
    }
  }
  const def = (await store.defs()).find((d) => d.name === name);
  if (!def) throw new Refused(`No MCP server named ${name}.`);
  let config;
  try { config = await store.probeConfig(name); }
  catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, error: error.message };
  }
  return statuses.test(def, config);
}
