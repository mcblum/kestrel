// One Save of a server from Settings (docs/designs/mcp-servers.md, section 18.8): new Vault secrets, who they are shared
// with, the definition, and values for other computers, in an order that never leaves half of it done unseen:
//
//   1. a secret typed for all computers is made in Vault, never over one of that name
//   2. a Vault secret chosen now is shared with the computers that run the server (its own computer may refuse)
//   3. a computer's own secret chosen for all computers is put in Vault by that computer, which points the server at it
//      (take-value.ts). Nothing before this changes what a server uses, so it is done last, and only for a save that has
//      been checked. It is not undone: when the rest then fails, the refusal says what was saved
//   4. the definition is saved, with the values typed for this computer. When 2, 3 or this fails, what 1 made is deleted again
//   5. each value typed for another computer goes to it alone, once it has read the definition. One that cannot be put
//      there is answered in `left`, with why: the server is saved, and the window keeps what was typed for the next Save.
//      So is one this computer could not keep. A value goes only to the definition of this save, never to a newer one
//
// No value is in an answer, a refusal or a log.
import { classOf, type ConnectOp, type McpKind, type McpSaved, type McpServerView, type McpValueLeft, type McpVersionView, type VaultItem } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { NotAnswered } from '@kestrel/held';
import type { VaultSync } from '../kestrel-vault/sync.ts';
import { newVaultSecret } from './share-value.ts';
import { changedWhileEdited, type Committed, type McpServerStore } from './store.ts';
import { takeForSave, type Take } from './take-value.ts';

export interface SaveDeps {
  store: McpServerStore;
  /** This computer's Vault; null outside an account. */
  vault(): Pick<VaultSync, 'view' | 'create' | 'change' | 'remove' | 'kick'> | null;
  perform(op: ConnectOp, args: Record<string, unknown>, at: string, timeoutMs?: number): Promise<unknown>;
  /** How long another computer may take to read the definition before its values are left; shorter in tests. */
  readWithinMs?: number;
}

/** A computer that is there reads a change within a second or two. */
const READ_WITHIN_MS = 15_000;
const ASK_AGAIN_MS = 500;
const ANSWER_WITHIN_MS = 10_000;

type Row = Record<string, unknown>;
interface NewSecret { row: Row; name: string; value: string }
interface TakenSecret extends Take { row: Row }

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What the window sent, taken apart: the server as the store takes it, and what goes elsewhere. */
function takeApart(body: Row) {
  const secrets: NewSecret[] = [];
  const takes: TakenSecret[] = [];
  /** By computer: name and value (null clears). */
  const others = new Map<string, [string, string | null][]>();
  const rows = (list: unknown): unknown => (!Array.isArray(list) ? list : list.map((item) => {
    if (!isRow(item)) return item;
    const { create, others: there, ...row } = item;
    const key = text(row.key).trim();
    if (create !== undefined) {
      const from = isRow(create) ? create.from : undefined;
      if (isRow(create) && from !== undefined) {
        const [computer, own] = isRow(from) ? [text(from.computer), text(from.key)] : ['', ''];
        if (!computer || !own || !text(create.name).trim() || create.value !== undefined) throw new Refused(`Choose which computer's value ${key || 'the variable'} is to have, and its name in Vault.`);
        takes.push({ row, as: text(create.name).trim(), computer, key: own });
        return row;
      }
      if (!isRow(create) || !text(create.name).trim() || !text(create.value)) throw new Refused(`Enter the secret for ${key || 'the new value'}.`);
      secrets.push({ row, name: text(create.name).trim(), value: text(create.value) });
    }
    if (there !== undefined) {
      if (!isRow(there)) throw new Refused(`The values of ${key} must be by computer.`);
      for (const [computer, value] of Object.entries(there)) {
        if (value !== null && (typeof value !== 'string' || !value)) throw new Refused(`The value of ${key} must be text.`);
        others.set(computer, [...(others.get(computer) ?? []), [key, value]]);
      }
    }
    return row;
  }));
  const server = { ...body, ...(body.env === undefined ? {} : { env: rows(body.env) }), ...(body.headers === undefined ? {} : { headers: rows(body.headers) }) } as Row;
  return { server, secrets, takes, others };
}

export async function saveServer(deps: SaveDeps, ref: string | null, body: Row): Promise<McpSaved> {
  const { store } = deps;
  const { server, secrets, takes, others } = takeApart(body);
  const list = await store.account();
  const before = ref === null ? null : list.servers.find((s) => s.id === ref || s.versions.some((v) => v.id === ref)) ?? list.servers.find((s) => s.name === ref) ?? null;
  const version = before?.versions[0] ?? null;
  const every = list.computers.map((c) => c.id);
  const unknown = [...others.keys()].find((id) => !every.includes(id));
  if (unknown !== undefined) throw new Refused('A computer you entered a value for is not in your Kestrel account any more. Reload and try again.');
  const nameOf = (id: string) => list.computers.find((c) => c.id === id)?.name ?? 'a computer';

  // Where it runs once saved: a kind turned into a command runs here only, as the store places it.
  const moved = version && classOf(version.server.kind) !== classOf(server.kind as McpKind);
  const hosts = moved ? [store.me()] : version ? version.runsOn
    : Array.isArray(server.computers) ? server.computers as string[] : server.computers === 'all' || server.kind !== 'stdio' ? every : [store.me()];
  const projects = version ? (version.everyProject ? [] : version.projects) : Array.isArray(server.projects) ? server.projects as string[] : [];

  if (takes.length) await checkTakes(deps, server, takes, version, every);

  const made: VaultItem[] = [];
  const shared: string[] = [];
  const taken: string[] = [];
  let saved: Committed;
  try {
    if (secrets.length && projects.some((id) => list.keptOff.includes(id))) throw new Refused('A project it is for is off Kestrel Connect, so nothing new goes to Vault for this server. Enter the secret for this computer, or choose one Vault has.');
    for (const secret of secrets) made.push(await makeSecret(deps, secret, projects, hosts));
    await shareChosen(deps, server, version?.server ?? null, new Set(made.map((item) => item.id)), hosts, nameOf, shared);
    if (version) await takeAll(deps, server, takes, version, nameOf, taken);
    saved = await store.commit(ref, server, (key, computer) => others.get(computer)?.some(([name]) => name === key) ?? false);
  } catch (error) {
    const left = await takeBack(deps, made);
    if (!(error instanceof Refused) && !taken.length) throw error;
    const also = [...taken, ...(taken.length ? ['The rest was not saved'] : []), ...shared, ...left.map((item) => `${item.name} is already in Vault: choose it, or delete it in Settings → Vault`)];
    const why = error instanceof Refused ? error.message : 'The rest of the change could not be written.';
    throw also.length ? new Refused(`${why} ${also.join('. ')}.`) : error;
  }
  // Saved: from here on nothing throws or takes a secret back, since the definition uses it. What is not done is `left`.
  const here = saved.unkept.map((key) => ({ key, computer: store.me(), reason: `${nameOf(store.me())} could not keep it.` }));
  const there = (await Promise.all([...others].map(([computer, values]) => putThere(deps, saved, computer, values, nameOf(computer))
    .catch(() => values.map(([key]) => ({ key, computer, reason: `${nameOf(computer)} could not be given it.` })))))).flat();
  return { id: saved.id, server: saved.view, revision: saved.revision, left: [...here, ...there] };
}

/** Refuses, before anything is put in Vault, a save that takes a computer's value and could not be saved as it is. */
async function checkTakes({ store }: SaveDeps, server: Row, takes: readonly TakenSecret[], version: McpVersionView | null, every: readonly string[]): Promise<void> {
  if (!version) throw new Refused('A server you are adding has no value yet on any computer. Enter the secret.');
  if (takes.some((take) => !every.includes(take.computer))) throw new Refused('The computer whose value you chose is not in your Kestrel account any more. Reload and try again.');
  if (server.revision !== undefined && server.revision !== version.revision) throw new Refused(changedWhileEdited(version.server.name));
  const bound = new Set<unknown>(takes.map((take) => take.row));
  const checked = (list: unknown) => (Array.isArray(list) ? list.map((row) => (bound.has(row) ? { key: (row as Row).key, secret: true, vaultId: 'to-be-made' } : row)) : list);
  await store.check({ ...server, ...(server.env === undefined ? {} : { env: checked(server.env) }), ...(server.headers === undefined ? {} : { headers: checked(server.headers) }) });
}

/** Has each computer put its own value in Vault, and makes this save one over the server as it then is. `said`: what was done, in words. */
async function takeAll(deps: SaveDeps, server: Row, takes: readonly TakenSecret[], before: McpVersionView, nameOf: (id: string) => string, said: string[]): Promise<void> {
  let now = before;
  for (const { row, ...take } of takes) {
    const taken = await takeForSave(deps, before.id, take, nameOf(take.computer), deps.readWithinMs ?? READ_WITHIN_MS);
    said.push(`${take.key} from ${nameOf(take.computer)} is now in Vault as ${taken.name}, and every computer that runs ${before.server.name} uses it`);
    if (withoutValue(taken.version, take.key) !== withoutValue(now, take.key)) throw new Refused(changedWhileEdited(before.server.name));
    Object.assign(row, { secret: true, vaultId: taken.vaultId });
    now = taken.version;
  }
  if (takes.length && server.revision !== undefined) server.revision = now.revision;
}

/** What a server is, but for one of its values: whether a take was all that changed. */
const withoutValue = ({ server, everyProject, projects }: McpVersionView, key: string): string => {
  const rest = (list: McpServerView['env']) => list.filter((v) => v.key !== key).map(({ key, secret, plain, value, vaultId, scheme }) => [key, secret, plain, value, vaultId, scheme]);
  return JSON.stringify([server.kind, server.command, server.args, server.url, rest(server.env), rest(server.headers), everyProject, projects]);
};

/** Makes one secret in Vault for these computers and names it in its row. */
async function makeSecret({ vault: get, store }: SaveDeps, { row, name, value }: NewSecret, projects: readonly string[], hosts: readonly string[]): Promise<VaultItem> {
  const vault = get();
  if (!vault || !(await store.account()).shared) throw new Refused('Join your Kestrel account to keep a secret in Vault, or enter it for this computer only.');
  const item = await newVaultSecret(vault, { name, value, projects: [...projects], access: [...hosts] });
  Object.assign(row, { secret: true, vaultId: item.id });
  return item;
}

/** Shares each Vault secret chosen in this save with the computers that run the server. `said`: what was shared, in words. */
async function shareChosen({ vault: get }: SaveDeps, server: Row, before: McpServerView | null, made: ReadonlySet<string>, hosts: readonly string[], nameOf: (id: string) => string, said: string[]): Promise<void> {
  const had = new Set([...(before?.env ?? []), ...(before?.headers ?? [])].flatMap((v) => (v.vaultId ? [`${v.key}\u0000${v.vaultId}`] : [])));
  const chosen = [server.env, server.headers].flatMap((list) => (Array.isArray(list) ? list : [])).filter(isRow)
    .flatMap((row) => (typeof row.vaultId === 'string' && row.vaultId && !made.has(row.vaultId) && !had.has(`${text(row.key).trim()}\u0000${row.vaultId}`) ? [row.vaultId] : []));
  if (!chosen.length) return;
  const vault = get();
  const items = vault ? (await vault.view()).items : [];
  for (const id of new Set(chosen)) {
    const item = items.find((i) => i.id === id);
    if (!item) throw new Refused('That Vault secret is not there any more. Choose another.');
    const missing = hosts.filter((host) => !item.access.includes(host));
    if (!missing.length) continue;
    try { await vault!.change(id, { revision: item.revision, access: [...item.access, ...missing] }); }
    catch (error) {
      vault!.kick();
      if (!(error instanceof Refused)) throw error;
      throw new Refused(`${item.name} could not be shared with ${missing.map(nameOf).join(', ')}, so the server was not saved: ${error.message}`);
    }
    said.push(`${item.name} is now shared with ${missing.map(nameOf).join(', ')}`);
  }
}

/** Deletes the secrets a refused save made; answers those that are still there. */
async function takeBack({ vault }: SaveDeps, made: readonly VaultItem[]): Promise<VaultItem[]> {
  const left: VaultItem[] = [];
  for (const item of made) {
    try { await vault()!.remove(item.id, item.revision); } catch { left.push(item); }
  }
  return left;
}

/**
 * After the definition is saved: one computer's values, for that definition alone. One saved over it meanwhile, here or
 * elsewhere, may run or reach something else, so it gets none of them. Answers those that could not be given.
 */
async function putThere({ store, perform, readWithinMs = READ_WITHIN_MS }: SaveDeps, saved: Pick<Committed, 'ids' | 'key'>, computer: string, values: readonly [string, string | null][], there: string): Promise<McpValueLeft[]> {
  const rest = (from: number, reason: string) => values.slice(from).map(([key]) => ({ key, computer, reason }));
  const refused: McpValueLeft[] = [];
  const until = Date.now() + readWithinMs;
  for (let i = 0; i < values.length; i++) {
    const [name, value] = values[i]!;
    for (;;) {
      const at = await store.asSaved(computer, saved);
      if ('not' in at) return [...refused, ...rest(i, at.not === 'off' ? `The server does not run on ${there}.` : 'The server was changed after this was saved.')];
      let answer: { state?: unknown };
      try {
        answer = (computer === store.me() ? await store.setOwnValue(at.ask.id, at.ask.key, name, value) : await perform('mcp.value.set', { ...at.ask, name, value }, computer, ANSWER_WITHIN_MS)) as { state?: unknown };
      } catch (error) {
        // The server is saved whatever happens here, so nothing is thrown: only that this value is still to do.
        if (!(error instanceof Refused)) return [...refused, ...rest(i, `${there} could not keep it.`)];
        // Not answered is not known: setting it again is safe, so it stays to be saved.
        if (error instanceof NotAnswered) return [...refused, ...rest(i, error.late ? `${there} did not answer in time.` : `${there} is offline.`)];
        refused.push({ key: name, computer, reason: error.message });
        break;
      }
      if (answer?.state === 'saved') break;
      if (Date.now() >= until) return [...refused, ...rest(i, `${there} has not read this change yet.`)];
      await new Promise((resolve) => setTimeout(resolve, Math.min(ASK_AGAIN_MS, readWithinMs)));
    }
  }
  return refused;
}
