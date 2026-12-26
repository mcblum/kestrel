// Kestrel's list of MCP servers (docs/designs/mcp-servers.md): the account's one definition of each server and where it
// runs, in the account's book (account-book.ts), and each server's secret values in this computer's sealed store
// (secrets.ts). The split is agent-contract's mcp-servers.ts; nothing here returns a secret value except `forSession`,
// `configOf` and `probeConfig`, whose answers go only into the configuration a server is started or reached with.
//
// - `save`, `place`, `resolve` and `remove` change the server for the account: what Settings does.
// - `saveHere` and `removeHere` change what runs on this computer alone: what an older Kestrel on another computer asks
//   for when it edits "this computer's list" (held-ops.ts), so it can never overwrite the account's.
// - `defs` and `list` are the servers that run here. A server for every project is switched on in the defaults and every
//   project's own setup when it comes to run here, and off when it no longer does, in the change's transaction.
import { randomUUID } from 'node:crypto';
import type { Persistence } from '../persistence/types.ts';
import { validateHeaderValue } from 'node:http';
import type { VaultCredentials } from '../kestrel-vault/sync.ts';
import { Refused } from '@kestrel/agent-contract/core';
import type { Machine } from '@kestrel/agent-contract/computers';
import { stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/sidebar';
import { enabledServers, type DiscoveredServer, type ProjectSetup, type McpConfig } from '@kestrel/agent-contract/connect';
import { hasVaultReference, type McpValuesThere } from '@kestrel/agent-contract/connect';
import { mcpSourceKey, unimportedServers, asServerDefs, isServerName, kestrelServersFor, MCP_VALUE_MAX, mergeServers, missingValues, nextSecrets, NO_PROJECT, ownSlots, parseServerInput, plainSlotOf, projectsOfDef, RESERVED_NAME, serverConfig, serverView, sharedTemplate, slotOf, storageSlotOf, templateSlotOf, valueSlots, vaultTemplateParts, blankedText, blankedValues, type HandedServer, type McpSecrets, type McpSecretValues, type McpServerDef, type McpServerView } from '@kestrel/agent-contract/connect';
import {
  awayIdOfFolder, classOf, computerChanges, definitionOf, destinationOf, definedIn, differencesOf, goneChange, groupsOf, isAwayProjectId, liveGroups, MCP_HERE, newRecord, newRecordId, projectChanges, recordField, recordsOf,
  runningOn, runsOn, sameServerKey, staysHere, successorOf, withoutGone, type McpAccountList, type McpChange, type McpGroup, type McpRecord, type McpStatus, type McpVersion,
} from '@kestrel/agent-contract/connect';
import type { ProjectNames } from '../shared/account-settings.ts';
import { migrateImportedSwitches } from '../workspace-settings.ts';
import { areAnothers, asideFor, isAside, keepHere, keptIn, keptFromOlder, McpAccountBook, MCP_SERVERS_KEY, mirrorOf, fitExcept, fitting, forNothing, NOT_FIT, notHere, offHere, ownCopy, projectsHere, shareAgain, type BookContext, type Edit, type TypedFor } from './account-book.ts';
import { definitionKey, pinOf, projectsKey } from './definition-key.ts';
import type { McpSecretStore } from './secrets.ts';
import { COVERED_KEY, coveredBy, parseCovered, withCovered } from './covered.ts';
import type { Listed } from './found-same.ts';
import { newVaultSecret, type SharedValue, type VaultMaker } from './share-value.ts';

export { MCP_SERVERS_KEY };

/** The list to show: what decodes, the rest left out. Never the basis of a change. */
async function readDefs(db: Pick<Persistence, 'getSetting'>): Promise<McpServerDef[]> {
  try {
    return asServerDefs(JSON.parse((await db.getSetting(MCP_SERVERS_KEY)) ?? '[]'));
  } catch {
    return [];
  }
}

/** The servers that run on this computer. */
export interface McpServerList {
  servers: McpServerView[];
  /** Where the values are kept: the OS keystore, or a file only the user can read. */
  storage: McpSecretStore['storage'];
}

/**
 * A check run inside a save's transaction on the definition as it stands there (`before`), the one replacing it (`next`)
 * and the names of its values typed on this computer (`storedHere`): refuse by throwing. A caller that authorized
 * a change against an earlier read checks here that nothing moved in between.
 */
export type SaveGuard = (before: McpServerDef | undefined, next: McpServerDef, storedHere: readonly string[]) => void | Promise<void>;

/** A server by its definition and its records. */
type Named = Pick<McpRecord, 'def'> & { ids: readonly string[] };

/** Whether one save gives another computer a value of its own, or clears it there. */
type GivenThere = (key: string, computer: string) => boolean;

/** A server brought in from an agent's own file (api.ts): which entry, and what its switches become. */
export interface ImportSource {
  key: string;
  name: string;
  appliesTo: (folder: string | null) => boolean;
  keepOriginal: boolean;
  /** Brought in for the projects it names, which are on by being named: no switch of any other project changes. */
  inProjects?: true;
  /** The copy chosen of several, for a server the account did not have when it was shown: never one it has by now. */
  isNew?: true;
}

/** The account around this computer's list; without one (a test, no Kestrel Connect) the list is this computer's. */
export interface AccountPorts {
  names(): Promise<ProjectNames>;
  /** Projects off Kestrel Connect here now, by local id; null while that is not known yet. */
  keptOff(): Promise<readonly string[] | null>;
  /** This computer as the account names it; null outside an account. */
  here(): Machine | null;
  /** The account's other computers. */
  computers(): readonly Machine[];
}

/**
 * What is known before Kestrel Connect is made: this computer's projects by the account's names. The list can be read and
 * its first sync pass can run before `join`, and what they take in is the account's from then on.
 */
export const portsBeforeAccount = (names: () => Promise<ProjectNames>): AccountPorts => ({ names, keptOff: async () => null, here: () => null, computers: () => [] });

/** The account around the list, over this computer's Kestrel Connect. */
export function accountPorts(connect: { view(): { account: { state: string }; computerName: string }; device(): { id: string } | null; isSetupFinished(): boolean; otherComputers(): Machine[]; currentKeptOff(): Promise<readonly string[]> }, names: () => Promise<ProjectNames>): AccountPorts {
  const joined = () => connect.view().account.state === 'signed-in' && connect.isSetupFinished();
  return {
    names,
    keptOff: () => connect.currentKeptOff(),
    here: () => {
      const device = joined() ? connect.device() : null;
      return device ? { id: device.id, name: connect.view().computerName } : null;
    },
    computers: () => (joined() ? connect.otherComputers() : []),
  };
}

/** Which projects and computers a server is for, as a window sends them: `all`, or a list of ids. */
interface Placement {
  projects?: 'all' | readonly string[];
  computers?: 'all' | readonly string[];
  /** The version the window had read (`McpVersionView.revision`). */
  revision?: string;
}

function placementOf(raw: Readonly<Record<string, unknown>>): Placement {
  const list = (value: unknown, what: string): 'all' | readonly string[] | undefined => {
    if (value === undefined || value === 'all') return value;
    if (Array.isArray(value) && value.length <= 500 && value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 300)) return value as string[];
    throw new Refused(`${what} must be "all" or a list of them.`);
  };
  const projects = list(raw.projects, 'Projects');
  const computers = list(raw.computers, 'Computers');
  return { ...(projects === undefined ? {} : { projects }), ...(computers === undefined ? {} : { computers }), ...(typeof raw.revision === 'string' ? { revision: raw.revision } : {}) };
}

/** The most text of a server's own values one answer to another computer carries; the rest reads only as set. */
const OWN_TEXT_MAX = 200_000;

/** What a save came to: the fields it sets, and the definition its typed values are for when that is not the one sent. */
interface Saved {
  changes: McpChange;
  def?: McpServerDef;
  /** The record saved, when the change does not give it a definition. */
  id?: string;
}

/** A server as one save left it: what that save's values are for, whatever is saved after it. */
export interface Committed {
  view: McpServerView;
  id: string;
  /** Every record that says the same, any of which a computer may run it as. */
  ids: readonly string[];
  key: string;
  revision: string;
  /** Its definition and projects as saved (`McpVersionView.pin`). */
  pin: string;
  /** Values that could not be kept or cleared on this computer though the server is saved, by name. */
  unkept: string[];
  /** Why not; never shown or logged with a value. */
  failed?: unknown;
}

/** What a save has committed, and what of its values is still to be written here. */
interface Pending {
  /** Where its values are kept: under its name, or set aside while another server has that. */
  at: string;
  version: McpVersion;
  def: McpServerDef;
  destination: string;
  /** What this computer keeps for it from now on; null when the values under its name are another server's. */
  next: McpSecretValues | null;
  /** What it says it has once written, when that is not all of `next`. */
  shown?: McpSecretValues;
  /** What it has when the write fails. */
  kept: McpSecretValues;
  /** The stored values that are for nothing until the write is done. */
  not: readonly string[];
}

/** Said of a server that is not the one a window's change was made over. */
export const changedWhileEdited = (name: string): string => `${name} changed while you were editing it. Reload to see it, then make your change again.`;

/** Said of a server that is not the one its copies were compared with. */
export const changedSinceShown = (name: string): string => `${name} changed since it was shown. Rescan, look at it again, then choose it.`;

const revisionOf = (version: McpVersion): string => JSON.stringify([version.id, version.at, sameServerKey(version)]);

/**
 * The names of the new definition's values that have a value typed on this computer now (a template's text included),
 * whatever the save says about them: a value the save clears or replaces is still there until the save's secret write.
 */
function storedHere(def: McpServerDef, stored: Readonly<Record<string, string>>): string[] {
  return valueSlots(def).filter(({ value, slot }) => value.secret && !value.vaultId && (stored[slot] || stored[plainSlotOf(slot)] || stored[templateSlotOf(slot)])).map(({ value }) => value.key);
}

/** The server a name or id means. A name is the account's server first, then this computer's own. */
function groupNamed(groups: readonly McpGroup[], ref: string, book: Fields): { group: McpGroup; version: McpVersion | null } | null {
  const id = successorOf(book, ref);
  for (const group of groups) for (const version of group.versions) if (id !== null && version.ids.includes(id)) return { group, version };
  const group = groups.find((g) => g.name === ref && !g.local) ?? groups.find((g) => g.name === ref);
  return group ? { group, version: group.versions.length === 1 ? group.versions[0]! : null } : null;
}

/** Every place a computer may keep one value of its own, whatever kind it is. */
const everySlotOf = (slot: string): string[] => [slot, plainSlotOf(slot), templateSlotOf(slot)];

/**
 * The places of the values a definition still keeps on this computer. An older Kestrel can save a value as another kind
 * with nothing in it, over what computers it did not ask have: until there is a value again, what this one had stays
 * where it is, used by nothing, and works again when that is changed back.
 */
function keptSlots(def: Pick<McpServerDef, 'env' | 'headers'>, stored: McpSecretValues): string[] {
  return valueSlots(def).flatMap(({ value, slot }) => {
    const now = storageSlotOf(value, slot);
    const isBlank = value.secret ? now !== null && !stored[now] && !value.template : !value.value;
    return isBlank ? everySlotOf(slot) : now ?? [];
  });
}

const defOf = (record: McpRecord): McpServerDef => ({ ...record.def, projectId: record.everyProject ? null : NO_PROJECT });

export class McpServerStore {
  /** Secret writes run one after another, so two saves cannot drop each other's values. */
  private writes: Promise<unknown> = Promise.resolve();
  /** What each copy wrote that nobody has entered or cleared since, for its Undo. Kept as long as an Undo is: not over a restart. */
  private readonly copies = new Set<{ record: string; slots: Set<string> }>();
  private ports: AccountPorts | null = null;
  readonly book: McpAccountBook;

  constructor(
    private readonly db: Persistence,
    private readonly secrets: McpSecretStore,
    private readonly vaultCredentials?: (projectId: string | null) => Promise<VaultCredentials | null> | VaultCredentials | null,
    ports?: AccountPorts,
    private readonly clock: () => number = Date.now,
  ) {
    this.ports = ports ?? null;
    this.book = new McpAccountBook(db, { names: () => this.names(), keptOff: async () => (this.ports ? this.ports.keptOff() : []), secrets }, clock);
  }

  /** The account around this list, once Kestrel Connect is made. */
  join(ports: AccountPorts): void {
    this.ports = ports;
  }

  private async names(): Promise<ProjectNames> {
    if (this.ports) return this.ports.names();
    const ids = new Set((await this.db.listProjects()).map((p) => p.id));
    return { scopeOf: (id) => (ids.has(id) ? id : null), idsOf: (scope) => (ids.has(scope) ? [scope] : []) };
  }

  /**
   * The book as the sync carries it: what this computer had is in it before the first pass, a project switched off
   * Kestrel Connect is followed before anything is sent, and what arrives reaches the list in the same step.
   */
  synced(): { settle(off: readonly string[]): Promise<void>; book: { book(): Promise<Fields>; saveBook(fields: Fields, read: Fields): Promise<void>; onOwnChange(listener: () => void): () => void } } {
    return { settle: (off) => this.settle(off), book: {
      book: () => this.book.book(),
      saveBook: (fields, read) => this.exclusive(async () => {
        await this.book.saveBook(fields, read);
        await this.sweepHere().catch(() => undefined);
      }),
      onOwnChange: (listener) => this.book.onOwnChange(listener),
    } };
  }

  /** Takes in what changed beside the book: an older Kestrel's list, a project added, removed or kept off Kestrel Connect. */
  private settle(off?: readonly string[]): Promise<void> {
    return this.exclusive(() => this.book.edit(() => ({ changes: {}, answer: undefined }), off));
  }

  /** The servers that run on this computer. A list this version cannot read whole is shown as far as it reads. */
  async defs(): Promise<McpServerDef[]> {
    try {
      if (await this.book.stale()) await this.settle();
    } catch (error) {
      if (!(error instanceof Refused)) console.error('[kestrel] the MCP servers could not be brought up to date; the last list is used', error);
    }
    return readDefs(this.db);
  }

  /** What is typed here for each server, less what was typed for another program or address than the server has now. */
  private async usable(defs: readonly McpServerDef[]): Promise<McpSecrets> {
    // What they were typed for cannot be read: they count as not set, never as fit for whatever the server is now.
    const [stored, book, typed, by] = await Promise.all([this.secrets.read(), this.book.book().catch(() => null), this.book.typedFor().catch(() => null), this.book.typedBy().catch(() => null)]);
    if (!book || !typed || !by) return {};
    return Object.fromEntries(defs.map((def) => [def.name, valuesOf(def, def.recordId === undefined ? [] : [def.recordId], stored, { book, typed, by })]));
  }

  /** Every server that runs here, without a secret value: the names of its secrets and whether each is set. */
  async list(): Promise<McpServerList> {
    const defs = await this.defs();
    const [stored, usable, live] = await Promise.all([this.secrets.read(), this.usable(defs), this.book.liveNames().catch(() => null)]);
    // Values a failed removal left behind are tried again whenever the list is read.
    if (live && Object.keys(stored).some((name) => !live.has(name) || isAside(name))) void this.sweep();
    return { servers: defs.map((d) => serverView(d, usable[d.name])), storage: this.secrets.storage };
  }

  async view(name: string): Promise<McpServerView> {
    const { servers } = await this.list();
    const found = servers.find((s) => s.name === name);
    if (!found) throw new Refused(`No MCP server named ${name}.`);
    return found;
  }

  /** The whole account's list, as Settings shows it on this computer. */
  async account(): Promise<McpAccountList> {
    const inList = new Set((await this.defs()).map((d) => d.name));
    const [book, names, stored, typed, by] = await Promise.all([this.book.book(), this.names(), this.secrets.read(), this.book.typedFor(), this.book.typedBy()]);
    const { me, computers, known } = this.around();
    const records = recordsOf(book);
    const running = new Map(computers.map((c) => [c.id, new Set(runningOn(records, c.here ? MCP_HERE : c.id).map((r) => r.id))]));
    const windowId = (scope: string): string => names.idsOf(scope)[0] ?? scope;
    const servers = liveGroups(groupsOf(records), known).map((group) => ({
      id: group.versions[0]!.id,
      name: group.name,
      stays: group.local ? staysHere(group.versions[0]!, new Set(group.versions[0]!.projects)) ?? 'project' : null,
      versions: group.versions.map((v) => ({
        id: v.id,
        server: serverView(defOf(v), valuesOf(v.def, v.ids, inList.has(group.name) || typed[group.name] !== undefined ? stored : { ...stored, [group.name]: {} }, { book, typed, by })),
        everyProject: v.everyProject,
        projects: v.projects.map(windowId),
        everyComputer: v.everyComputer,
        computers: v.computers.map((m) => (m === MCP_HERE ? me.id : m)),
        runsOn: computers.filter((c) => v.ids.some((id) => running.get(c.id)!.has(id))).map((c) => c.id),
        revision: revisionOf(v),
        pin: pinOf(v, me.id),
      })),
      differs: differencesOf(group.versions),
    }));
    return { servers, computers, keptOff: [...((await this.ports?.keptOff()) ?? [])], shared: Boolean(this.ports?.here()), storage: this.secrets.storage };
  }

  /** The server a check on this computer is asked about, as it runs here; null when it does not. */
  async running(ref: string): Promise<McpServerDef | null> {
    const defs = await this.defs();
    const id = successorOf(await this.book.book(), ref);
    return defs.find((d) => d.recordId === id) ?? defs.find((d) => d.name === ref) ?? null;
  }

  /** This computer as a window names it. */
  me(): string {
    return this.around().me.id;
  }

  /**
   * Which projects a server that runs here is for (`projectsKey`) and whether this computer has any of them, both from
   * one reading of the book, so an answer is never about other projects than its key; null when it has no such record.
   */
  async projectsOf(ref: string): Promise<{ key: string; here: boolean } | null> {
    const [book, names] = await Promise.all([this.book.book(), this.names()]);
    const id = successorOf(book, ref);
    const record = recordsOf(book).find((r) => r.id === id);
    return record ? { key: projectsKey(record, this.around().me.id), here: record.everyProject || projectsHere(record, names).length > 0 } : null;
  }

  /** The servers one computer of the account should be running, and which definition and projects of each, to ask it how they stand. */
  async askable(computer: string): Promise<{ id: string; name: string; key: string; projects: string }[]> {
    await this.defs();
    const { me, known } = this.around();
    const machine = computer === me.id ? MCP_HERE : computer;
    if (!known.has(machine)) throw new Refused('That computer is not in your Kestrel account any more.');
    return runningOn(recordsOf(await this.book.book()), machine).map((r) => ({ id: r.id, name: r.def.name, key: definitionKey(r.def), projects: projectsKey(r, me.id) }));
  }

  /**
   * How one computer is asked about a server exactly as a save left it: `ask`, or why not. It does not run there (`off`),
   * or the account has another definition or server in its place (`changed`), which the save's values are not for.
   */
  async asSaved(computer: string, { ids, key }: Pick<Committed, 'ids' | 'key'>): Promise<{ ask: { id: string; key: string } } | { not: 'off' | 'changed' }> {
    const servers = await this.askable(computer);
    const same = servers.find((s) => ids.includes(s.id) && s.key === key);
    if (same) return { ask: { id: same.id, key } };
    const still = recordsOf(await this.book.book()).some((r) => ids.includes(r.id) && definitionKey(r.def) === key);
    return { not: still ? 'off' : 'changed' };
  }

  /** The record of a server that one computer runs, whichever of its versions that is; null when it runs none. */
  async on(computer: string, ref: string): Promise<{ id: string; name: string } | null> {
    const servers = await this.askable(computer);
    const { group } = this.found(await this.book.book(), ref);
    return servers.find(({ id }) => group.versions.some((v) => v.ids.includes(id))) ?? null;
  }

  /** The servers that run here and are never told to another computer, by name. */
  async private(): Promise<ReadonlySet<string>> {
    return new Set(runningOn(recordsOf(await this.book.book()), MCP_HERE).filter((r) => r.local).map((r) => r.def.name));
  }

  private around() {
    const here = this.ports?.here() ?? null;
    const me = { id: here?.id ?? MCP_HERE, name: here?.name ?? 'This computer', here: true };
    const others = here ? [...(this.ports?.computers() ?? [])].map((c) => ({ id: c.id, name: c.name, here: false })) : [];
    return { me, computers: [me, ...others], known: new Set([MCP_HERE, ...others.map((c) => c.id)]) };
  }

  /** This computer's projects as the book names them. */
  async scopesHere(ids: readonly string[]): Promise<string[]> {
    const names = await this.names();
    return ids.flatMap((id) => names.scopeOf(id) ?? []);
  }

  /** Projects as a window names them, as the book does; one that is nobody's is refused. */
  private scopesOf(ids: readonly string[], names: ProjectNames, held: readonly string[]): string[] {
    const mine = this.ports?.here() ? awayIdOfFolder(this.ports.here()!.id, '') : null;
    return [...new Set(ids.map((id) => {
      const local = mine && id.startsWith(mine) ? id.slice(mine.length) : id;
      const scope = names.scopeOf(local) ?? (isAwayProjectId(id) || held.includes(id) ? id : null);
      if (scope === null) throw new Refused('No such project.');
      return scope;
    }))];
  }

  private computersOf(ids: readonly string[], held: readonly string[]): string[] {
    const { me, known } = this.around();
    return [...new Set(ids.map((id) => {
      const machine = id === me.id ? MCP_HERE : id;
      if (!known.has(machine) && !held.includes(machine)) throw new Refused('That computer is not in your Kestrel account any more. Reload and choose again.');
      return machine;
    }))];
  }

  /**
   * Adds a server to the account (`ref` null) or changes the one named or of that id. The name of a server cannot
   * change: its name is what the setup lists and its values are kept by. Values typed are sealed here and stay here; a
   * secret left empty keeps what it had.
   */
  save(ref: string | null, raw: unknown, source?: ImportSource, guard?: SaveGuard): Promise<McpServerView> {
    return whole(this.put(ref, raw, { ...(source ? { source, bring: true } : {}), ...(guard ? { guard } : {}) }));
  }

  /**
   * `save`, answering exactly what was saved. `givenThere`: the values the same save gives other computers, or clears
   * there, once this is done. It throws only when nothing was: once the definition is saved, a value this
   * computer could not keep is in `unkept`.
   */
  commit(ref: string | null, raw: unknown, givenThere: GivenThere = () => false): Promise<Committed> {
    return this.put(ref, raw, { givenThere });
  }

  /** A server brought in from another app's file, with its record. */
  async bringIn(raw: unknown, source: ImportSource): Promise<{ view: McpServerView; id: string; pin: string }> {
    const saving = this.put(null, raw, { source, bring: true });
    const view = await whole(saving), { id, pin } = await saving;
    return { view, id, pin };
  }

  /**
   * A server this computer's Set up brings from another's record. Like one brought in from an agent's own file, it runs
   * on this computer alone until the user chooses others: another computer may have its own under the name, with values
   * the account's does not have there. When the account has the server already, it runs here too.
   */
  async bring(raw: unknown): Promise<{ server: McpServerView; id: string }> {
    const saving = this.put(null, raw, { bring: true });
    return { server: await whole(saving), id: (await saving).id };
  }

  /**
   * The name a server brought in gets: its own while no other server has it, or while the one that does runs or reaches
   * the same (`bring` then runs that one here); otherwise the first free one after it.
   */
  async freeName(server: { name?: unknown; kind?: unknown; command?: unknown; args?: unknown; url?: unknown }): Promise<string> {
    const wanted = String(server.name ?? '');
    await this.defs();
    const groups = groupsOf(recordsOf(await this.book.book()));
    const program = (d: { kind?: unknown; command?: unknown; args?: unknown; url?: unknown }) => JSON.stringify([d.kind, d.command ?? null, d.args ?? [], d.url ?? null]);
    const having = groups.filter((g) => g.name === wanted);
    if (!having.length || having.some((g) => g.versions.length === 1 && program(g.versions[0]!.def) === program(server))) return wanted;
    const taken = new Set(groups.map((g) => g.name));
    for (let n = 2; ; n++) {
      const suffix = `-${n}`;
      const name = wanted.slice(0, 64 - suffix.length) + suffix;
      if (!taken.has(name)) return name;
    }
  }

  private async put(ref: string | null, raw: unknown, { source, bring = false, guard, givenThere = () => false }: { source?: ImportSource; bring?: boolean; guard?: SaveGuard; givenThere?: GivenThere }): Promise<Committed> {
    const { input, placement, projectGiven } = await this.read(raw);
    return this.write(input, async (book, now, context, list, stored, usable) => {
      const groups = liveGroups(groupsOf(recordsOf(book)), this.around().known);
      const importedFrom = source?.key;
      if (importedFrom && list.some((d) => d.importedFrom === importedFrom)) throw new Refused('This MCP configuration has already been imported.');
      const before = list.find((d) => d.name === input.def.name);
      await guard?.(before, input.def, storedHere(input.def, stored));
      const found = ref === null ? null : groupNamed(groups, ref, book);
      if (ref !== null && !found) throw new Refused(ref === input.def.name ? `No MCP server named ${ref}.` : `${input.def.name} was removed or replaced while you were editing it. Reload to see what is there now.`);
      if (found && found.group.name !== input.def.name) throw new Refused("A server's name cannot be changed. Remove it and add it again under the new name.");
      if (found && !found.version) throw new Refused(`${found.group.name} has ${found.group.versions.length} versions. Choose which to use before changing it.`);
      const taken = found ? null : groupNamed(groups, input.def.name, book);
      if (found) this.keepsValues(book, found.version!, input, input.def, placement, usable(found.version!), givenThere);
      if (found) return { id: found.version!.id, changes: this.changed(book, found.version!, input.def, placement, projectGiven, now, context) };
      if (taken && source?.isNew) throw new Refused(`${input.def.name} is already in Kestrel. Rescan, then choose what its copies become.`);
      if (taken) return this.runToo(book, taken, input.def, placement, bring, context);
      return { changes: this.added(input.def, bring ? { computers: [this.me()], ...placement } : placement, now, context) };
    }, source);
  }

  /** Refuses a save that puts nothing in the place of a value that works (agent-contract's mcp-blank.ts). `stored`: what this computer has for the server. */
  private keepsValues(book: Fields, was: Named, input: ReturnType<typeof parseServerInput>, def: McpServerDef, placement: Placement, stored: McpSecretValues, givenThere: GivenThere, only?: string): void {
    const { me, computers } = this.around();
    const records = recordsOf(book);
    const running = computers.filter((c) => (only === undefined || c.id === only) && runningOn(records, c.here ? MCP_HERE : c.id).some((r) => was.ids.includes(r.id)))
      .map((c) => c.id).filter((id) => !Array.isArray(placement.computers) || placement.computers.includes(id));
    const place = def.kind === 'stdio' ? 'env' : 'header';
    const slotFor = (key: string) => slotOf(place, key);
    const inUse = (key: string): boolean => valueSlots(was.def).some(({ value, slot }) => value.key === key && Boolean(stored[storageSlotOf(value, slot) ?? '']));
    const [blanked] = blankedValues(place === 'env' ? was.def.env : was.def.headers, place === 'env' ? def.env : def.headers, {
      me: me.id, computers: running, header: place === 'header',
      has: (key, computer) => (computer === me.id ? inUse(key) : true),
      given: (key, computer) => (computer === me.id ? input.typed[slotFor(key)] !== undefined || input.cleared.includes(slotFor(key)) : givenThere(key, computer)),
      emptied: (key) => input.emptied.includes(slotFor(key)),
    });
    if (blanked) throw new Refused(blankedText(blanked, (id) => computers.find((c) => c.id === id)?.name ?? 'a computer'));
  }

  /** What a window or a step sent, checked: the server, and where it goes. */
  /** Refuses what a save of this would, as far as it can be told from what was typed alone. Nothing is changed. */
  async check(raw: unknown): Promise<void> {
    await this.read(raw);
  }

  private async read(raw: unknown) {
    const body = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const placement = placementOf(body);
    const input = parseServerInput(raw, (await this.db.listProjects()).map((p) => p.id));
    const templates = valueSlots(input.def).filter(({ value, slot }) => value.vaultTemplate && input.typed[slot]);
    if (templates.length) {
      const account = (await this.vaultCredentials?.(input.def.projectId))?.account;
      if (!account) throw new Refused('Join your Kestrel account before saving a Vault template.');
      for (const { value, slot } of templates) {
        const text = input.typed[slot]!;
        if (sharedTemplate(text)) value.template = { account, text };
        input.typed[slot] = JSON.stringify({ account, template: text });
      }
    }
    return { input, placement, projectGiven: 'projectId' in body };
  }

  /** The fields of a server nobody has yet. */
  private added(def: McpServerDef, placement: Placement, now: number, context: BookContext): McpChange {
    const everyProject = placement.projects === undefined ? def.projectId === null : placement.projects === 'all';
    const projects = everyProject ? [] : this.scopesOf(placement.projects === undefined ? [def.projectId!] : placement.projects as readonly string[], context.names, []);
    // A command runs only where the user chose it: this computer until others are chosen. An address is on every computer.
    const everywhere = placement.computers === undefined ? def.kind !== 'stdio' : placement.computers === 'all';
    const computers = everywhere ? [] : placement.computers === undefined ? [MCP_HERE] : this.computersOf(placement.computers as readonly string[], []);
    const local = staysHere({ def: definitionOf(def), everyProject, projects }, context.keptOff) !== null;
    return newRecord({ id: newRecordId(now, randomUUID()), def: definitionOf(def), everyProject, projects, ...(local ? { everyComputer: false, computers: everywhere || computers.includes(MCP_HERE) ? [MCP_HERE] : [] } : { everyComputer: everywhere, computers }), local });
  }

  /**
   * A server brought in under a name the account has: one that runs or reaches the same is that server, and runs here
   * too, as the account has it; any other is refused. Only an import and Set up this computer do this (`bring`): typing one in is a mistake worth saying.
   */
  private runToo(book: Fields, taken: NonNullable<ReturnType<typeof groupNamed>>, def: McpServerDef, placement: Placement, bring: boolean, context: BookContext): Saved {
    const version = taken.version;
    const program = (d: McpServerDef | McpRecord['def']) => JSON.stringify([d.kind, d.command ?? null, d.args ?? [], d.url ?? null]);
    const same = version && program(version.def) === program(def);
    if (!bring || !same) throw new Refused(`There is already an MCP server named ${def.name}. Open it to choose the computers and projects it is for, or use another name.`);
    const runs = version.computers.includes(MCP_HERE) || (version.everyComputer && !version.except.includes(MCP_HERE));
    const everyProject = version.everyProject || (placement.projects === undefined ? def.projectId === null : placement.projects === 'all');
    const projects = everyProject ? [] : [...new Set([...version.projects, ...this.scopesOf(placement.projects === undefined ? [def.projectId!] : placement.projects as readonly string[], context.names, version.projects)])];
    if (!everyProject && projects.some((scope) => context.keptOff.has(scope) && !version.projects.includes(scope)) && !version.local) throw new Refused(`Your account already has an MCP server named ${def.name}. Use another name for one kept to a project off Kestrel Connect.`);
    return {
      id: version.id,
      def: defOf(version),
      changes: {
        ...projectChanges(book, version.id, everyProject, projects),
        ...(runs ? {} : version.everyComputer ? onHere(version) : computerChanges(book, version.id, version.def.kind, false, [...version.computers, MCP_HERE])),
      },
    };
  }

  /** The fields that make one version of a server what a window saved. */
  private changed(book: Fields, version: McpVersion, typed: McpServerDef, placement: Placement, projectGiven: boolean, now: number, context: BookContext): McpChange {
    if (placement.revision !== undefined && placement.revision !== revisionOf(version)) throw new Refused(changedWhileEdited(version.def.name));
    const def = definitionOf(withKept(typed, version.def));
    const everyProject = placement.projects === undefined ? (projectGiven ? typed.projectId === null : version.everyProject) : placement.projects === 'all';
    const projects = everyProject ? [] : placement.projects === undefined ? (projectGiven ? this.scopesOf([typed.projectId!], context.names, version.projects) : version.projects) : this.scopesOf(placement.projects as readonly string[], context.names, version.projects);
    const otherClass = classOf(def.kind) !== classOf(version.def.kind);
    // An address turned into a command runs nowhere the user did not choose it: this computer, unless they said where.
    const everyComputer = placement.computers === undefined ? version.everyComputer && !otherClass : placement.computers === 'all';
    const computers = placement.computers === undefined ? (otherClass ? [MCP_HERE] : version.computers) : placement.computers === 'all' ? [] : this.computersOf(placement.computers as readonly string[], version.computers);
    const placed = placement.computers !== undefined || otherClass;
    // A project off Kestrel Connect the account's server already had came from another computer: only one added here counts.
    const keptOff = version.local ? context.keptOff : new Set([...context.keptOff].filter((scope) => !version.projects.includes(scope)));
    const stays = staysHere({ def, everyProject, projects }, keptOff);
    const { known } = this.around();
    const others = version.computers.some((m) => m !== MCP_HERE && known.has(m)) || (version.everyComputer && known.size > 1);
    if (stays && !version.local) {
      if (others && stays !== 'project') throw new Refused(stays === 'key' ? `Something in ${version.def.name}'s command, arguments, address or plain values looks like a key, and other computers use this server. Put it in a secret variable or header, or in Vault.` : `${version.def.name} is too long to share with your other computers.`);
      // The one record left of several has where all of them ran, before this computer leaves it.
      const goesOn = others && version.ids.length > 1 ? computerChanges(book, version.id, version.def.kind, version.everyComputer, version.computers, version.except) : {};
      return { ...this.combined(version), ...goesOn, ...keepHere({ ...version, computers: others ? version.computers : [MCP_HERE], everyComputer: others && version.everyComputer }, def, everyProject, projects, now) };
    }
    const local = stays !== null;
    if (version.local && !local) return shareAgain(version, { def, everyProject, projects, everyComputer, computers }, now);
    const where = local ? { every: false, at: placed && !(everyComputer || computers.includes(MCP_HERE)) ? [] : version.local && !placed ? version.computers : [MCP_HERE] } : { every: everyComputer, at: computers };
    return {
      ...this.combined(version),
      ...(sameServerKey({ def, everyProject: true, projects: [] }) === sameServerKey({ def: version.def, everyProject: true, projects: [] }) ? {} : { [recordField(version.id, 'def')]: def as unknown as FieldValue }),
      ...projectChanges(book, version.id, everyProject, projects),
      ...(placed || version.ids.length > 1 ? computerChanges(book, version.id, def.kind, where.every, where.at, placed ? [] : version.except) : {}),
    };
  }

  /** The records that said the same as this one are this one from now on. */
  private combined(version: McpVersion): McpChange {
    return Object.assign({}, ...version.ids.filter((id) => id !== version.id).map((id) => goneChange(id, version.id)));
  }

  /** Which computers run a server and which projects it is for, and nothing else: Settings' own controls, saved at once. */
  async place(ref: string, raw: Readonly<Record<string, unknown>>): Promise<void> {
    const placement = placementOf(raw);
    await this.exclusive(() => this.book.edit((book, now, context) => {
      const found = this.found(book, ref);
      if (!found.version) throw new Refused(`${found.group.name} has ${found.group.versions.length} versions. Choose which to use before changing it.`);
      return { changes: this.changed(book, found.version, defOf(found.version), placement, false, now, context), answer: undefined };
    }));
  }

  /** The servers for every project and whether each runs here, as a Kestrel from before the account's list shows them on another computer. */
  async switches(): Promise<{ name: string; on: boolean }[]> {
    const running = new Set((await this.defs()).map((d) => d.name));
    const groups = liveGroups(groupsOf(recordsOf(await this.book.book())), this.around().known);
    return groups.filter((g) => !g.local && g.versions.every((v) => v.everyProject)).map((g) => ({ name: g.name, on: running.has(g.name) }));
  }

  /** Such a Kestrel's switch: this computer is chosen for the server or not, and nothing else about it changes. */
  async switchHere(name: string, on: boolean): Promise<void> {
    await this.exclusive(() => this.book.edit((book) => {
      const { group, version } = this.found(book, name);
      if (!version || group.local) throw new Refused(`${name} has ${group.versions.length} versions. Choose which to use before changing it.`);
      const own = recordsOf(book).filter((r) => version.ids.includes(r.id));
      const changes = on
        ? this.chosenHere(version)
        : Object.assign({}, ...own.filter((r) => runsOn(r, MCP_HERE)).map((r) => notHere(book, r)));
      return { changes, answer: undefined };
    }));
  }

  private found(book: Fields, ref: string) {
    const found = groupNamed(liveGroups(groupsOf(recordsOf(book)), this.around().known), ref, book);
    if (!found) throw new Refused(`No MCP server named ${ref}.`);
    return found;
  }

  /**
   * The user's answer about differing versions of one server. `use`: that version, on every computer that had any of
   * them. `names`: keep them, each under its own name, its typed values and switches with it.
   */
  async resolve(ref: string, answer: { use: string } | { names: Readonly<Record<string, string>> }): Promise<void> {
    await this.exclusive(async () => {
      await this.book.edit((book, _now, context) => {
        const { group } = this.found(book, ref);
        if (group.versions.length < 2) throw new Refused(`${group.name} has one version now. Reload to see it.`);
        return { changes: 'use' in answer ? this.useOne(book, group, answer.use) : this.keepAll(book, group, answer.names, context), answer: undefined };
      });
      await this.sweepHere().catch(() => undefined);
    });
  }

  private useOne(book: Fields, group: McpGroup, id: string): McpChange {
    const chosen = group.versions.find((v) => v.ids.includes(id));
    if (!chosen) throw new Refused('That version changed. Reload and choose again.');
    const kind = classOf(chosen.def.kind);
    const alike = group.versions.filter((v) => classOf(v.def.kind) === kind);
    // Every computer that had a version has the chosen one. "All computers" given to an address is never given to a command.
    const every = alike.some((v) => v.everyComputer);
    const { known } = this.around();
    const computers = [...new Set(group.versions.flatMap((v) => [...v.computers, ...(v.everyComputer ? [...known].filter((m) => !v.except.includes(m)) : [])]))];
    return {
      ...Object.assign({}, ...group.versions.flatMap((v) => v.ids).filter((other) => other !== chosen.id).map((other) => goneChange(other, chosen.id))),
      // A computer taken out of a server for all of them stays out, unless it ran another of the versions.
      ...computerChanges(book, chosen.id, chosen.def.kind, every, every ? [] : computers, [...new Set(group.versions.flatMap((v) => v.except))].filter((m) => !group.versions.some((v) => runsOn(v, m)))),
    };
  }

  private keepAll(book: Fields, group: McpGroup, names: Readonly<Record<string, string>>, _context: BookContext): McpChange {
    const taken = new Set(recordsOf(book).filter((r) => !group.versions.some((v) => v.ids.includes(r.id))).map((r) => r.def.name));
    const changes: McpChange = {};
    for (const version of group.versions) {
      const name = (names[version.id] ?? group.name).trim();
      if (!isServerName(name)) throw new Refused('A server name is 1 to 64 letters, digits, - or _, so every agent can use it.');
      if (name.toLowerCase() === RESERVED_NAME || name === 'new') throw new Refused(`"${name}" is taken by Kestrel. Choose another name.`);
      if (taken.has(name)) throw new Refused(`There is already an MCP server named ${name}. Give each version its own name.`);
      taken.add(name);
      Object.assign(changes, this.combined(version));
      if (version.ids.length > 1) Object.assign(changes, computerChanges(book, version.id, version.def.kind, version.everyComputer, version.computers, version.except));
      if (name !== group.name) changes[recordField(version.id, 'def')] = definitionOf({ ...version.def, name }) as unknown as FieldValue;
    }
    return changes;
  }

  /** What an older Kestrel elsewhere saves in "this computer's list": this computer's server only, whatever the account has. */
  async saveHere(name: string | null, raw: unknown, guard?: SaveGuard): Promise<McpServerView> {
    const { input } = await this.read(raw);
    if (name !== null && input.def.name !== name) throw new Refused("A server's name cannot be changed. Remove it and add it again under the new name.");
    return whole(this.write(input, async (book, now, context, list, stored, usable) => {
      const before = list.find((d) => d.name === input.def.name);
      if (name === null && before) throw new Refused(`There is already an MCP server named ${input.def.name}.`);
      if (name !== null && !before) throw new Refused(`No MCP server named ${name}.`);
      await guard?.(before, input.def, storedHere(input.def, stored));
      const record = recordsOf(book).find((r) => r.id === before?.recordId);
      // An older Kestrel knows one project of several, and not every mark of a value: left as it was, they all stay.
      const def = keptFromOlder(withKept(before && before.projectId === input.def.projectId && before.projectIds ? { ...input.def, projectIds: before.projectIds } : input.def, before), before);
      // The Kestrel that asks edits this computer's list: only what this computer loses counts.
      const was = record && { def: record.def, ids: [record.id] };
      if (was) this.keepsValues(book, was, input, def, {}, usable(was), () => false, this.me());
      return { changes: ownCopy(book, record, def, now, context), def, ...(record ? { id: record.id } : {}) };
    }));
  }

  /**
   * One save: the definition and its secrets change as one step among this store's secret writers (fillValues,
   * clearValues, other saves). None runs between the guard's read of the values and the secret write that follows the
   * commit, so what the guard was shown is what the new definition is published with. A reader in between sees the new
   * definition with the values that were there before, which is why a guard refuses a redirect while any value is stored
   * (held-ops.ts).
   */
  private async write(input: ReturnType<typeof parseServerInput>, work: (book: Fields, now: number, context: BookContext, list: readonly McpServerDef[], stored: McpSecretValues, usable: (of: Named) => McpSecretValues) => Saved | Promise<Saved>, source?: ImportSource): Promise<Committed> {
    const { name } = input.def;
    return this.exclusive(async (): Promise<Committed> => {
      // A new server starts with fresh secret storage: values left under its name by a removal whose cleanup failed go
      // first, before it exists, so no reader and no merge below ever pairs them with it. A failed write adds nothing.
      await this.sweepHere().catch(() => undefined);
      if (!(await this.book.liveNames()).has(name)) await this.dropSecrets(name);
      const result = await this.book.edit(async (book, now, context, list, tx): Promise<Edit<Pending>> => {
        const allStored = await this.secrets.read();
        const stored = allStored[name] ?? {};
        const typed = await this.book.typedFor(tx);
        const mark = typed[name];
        const by = await this.book.typedBy(tx);
        const { changes, def = input.def, id } = await work(book, now, context, list, stored, ({ def, ids }) => valuesOf(def, ids, allStored, { book, typed, by }));
        const version = savedVersion(book, changes, now, definedIn(changes) ?? id);
        const runs = mirrorOf(withoutGone(stampSet(book, changes, now)), context.names, list, source ? { [name]: source.key } : {});
        const own = runs.find((d) => d.recordId !== undefined && version.ids.includes(d.recordId));
        const extra = source?.inProjects ? { imported: { [name]: source.key } } : source ? { switches: { name, run: (t: Persistence, before: ReadonlySet<string>) => migrateImportedSwitches(t, source, name, before.has(source.name)) }, imported: { [name]: source.key } } : {};
        const answer = { at: name, version, def: own ?? defOf(version), destination: destinationOf(def) };
        const prior = id === undefined ? undefined : groupsOf(recordsOf(book)).flatMap((g) => g.versions).find((v) => v.ids.includes(id));
        // Values are kept by name, and may be another server's of this name: one that runs here (one this computer keeps
        // to itself, say), or one switched off here that has its values still. This save neither changes them nor says
        // they are its own.
        const otherRuns = !own && runs.some((d) => d.name === name);
        const held = Object.keys(stored).length > 0;
        const ids = [...version.ids, ...(prior?.ids ?? [])];
        const anothers = areAnothers(book, by, name, ids);
        const aside = asideFor(book, typed, ids);
        if (aside !== undefined || (held && by[name] !== undefined ? anothers : otherRuns)) {
          if (valueSlots(input.def).some(({ value, slot }) => (input.typed[slot] !== undefined && !value.template) || (aside !== undefined && input.cleared.includes(slot)))) throw new Refused(otherRuns ? `This computer runs its own server named ${name}, so it cannot keep values for your account's. Enter them for the computers that run it.` : keptForAnother(name));
          if (aside === undefined) return { changes, answer: { ...answer, next: null, kept: {}, not: [] }, ...extra };
          // Its values are set aside: what it no longer keeps on each computer goes from there, as it would from its name.
          const has = (values: McpSecretValues) => fitting(values, typed[aside], answer.destination);
          const next = nextSecrets(def, allStored[aside] ?? {}, {}, []);
          return { changes, answer: { ...answer, at: aside, next, shown: has(next), kept: has(allStored[aside] ?? {}), not: [] }, ...extra };
        }
        const from = prior && defOf(prior);
        const usable = from ? fitting(stored, mark, destinationOf(from)) : {};
        // Values typed for another address are not given to this one by a save that did not type them again.
        if (from && held && Object.keys(usable).length === 0 && Object.keys(input.typed).length === 0) {
          return { changes, answer: { ...answer, next: nextSecrets(def, stored, {}, input.cleared), shown: {}, kept: {}, not: [] }, ...extra };
        }
        const next = nextSecrets(def, usable, input.typed, input.cleared);
        // What the write below replaces or takes away is for nothing until it is done, when it was not for this server
        // or the server now runs or reaches something else. A value nobody touched stays, whether or not it succeeds.
        const moves = from !== undefined && destinationOf(from) !== destinationOf(def);
        const not = Object.keys(stored).filter((slot) => stored[slot] !== next[slot] && (moves || !(slot in usable)));
        const kept = Object.fromEntries(Object.entries(usable).filter(([slot]) => !not.includes(slot)));
        return { changes, answer: { ...answer, next, kept, not }, typedFor: { [name]: fitExcept(answer.destination, not) }, typedBy: { [name]: version.id }, ...extra };
      });
      const { version, next } = result;
      const saved = { id: version.id, ids: version.ids, key: definitionKey(version.def), revision: revisionOf(version), pin: pinOf(version, this.me()) };
      // The answer is of what was just committed, never of whatever has the name by now.
      const view = (values: McpSecretValues) => serverView(result.def, values);
      if (next === null) return { ...saved, view: view(result.kept), unkept: [] };
      // The definition is saved now, and other computers may have it: what fails from here on never reads as nothing saved.
      try {
        const enter = await this.entering(version.id, valueSlots(input.def).flatMap(({ value, slot }) => (input.typed[slot] !== undefined || input.cleared.includes(slot) ? storageSlotOf(value, slot) ?? [] : [])));
        await this.secrets.write({ ...(await this.secrets.read()), [result.at]: next });
        enter();
        if (result.not.length) await this.typedFor(name, result.destination, version.id);
      } catch (failed) {
        const asked = valueSlots(input.def).filter(({ slot }) => input.typed[slot] !== undefined || input.cleared.includes(slot));
        console.error(`[kestrel] the MCP server ${name} is saved, but its values could not be written on this computer`);
        return { ...saved, view: view(result.kept), unkept: [...new Set(asked.map(({ value }) => value.key))], failed };
      }
      return { ...saved, view: view(result.shown ?? next), unkept: [] };
    });
  }

  /**
   * Removes a server from every computer of the account and deletes its values here; each other computer deletes its own
   * when it reads the removal. Cannot be undone. `valuesLeft`: the server is removed but its values could not be deleted
   * yet; they sit under a name no server has, and every later secret write and every reading of the list tries again
   * (`sweep`) until they are gone, or an add of that name drops them first.
   */
  async remove(ref: string): Promise<{ name: string; valuesLeft: boolean }> {
    return this.takeAway((book) => {
      const { group } = this.found(book, ref);
      return { name: group.name, changes: Object.assign({}, ...group.versions.flatMap((v) => v.ids).map((id) => goneChange(id))) };
    });
  }

  /** What an older Kestrel elsewhere removes from "this computer's list": it no longer runs here, and goes on elsewhere. `id`: that server only, not one that has its name now. */
  async removeHere(name: string, guard?: (before: McpServerDef) => void, id?: string): Promise<{ name: string; valuesLeft: boolean }> {
    return this.takeAway((book, list) => {
      const before = list.find((d) => d.name === name);
      const record = before && recordsOf(book).find((r) => r.id === before.recordId);
      if (!record) throw new Refused(`No MCP server named ${name}.`);
      if (id !== undefined && !groupsOf(recordsOf(book)).some((g) => g.versions.some((v) => v.ids.includes(record.id) && v.ids.includes(successorOf(book, id) ?? '')))) throw new Refused(`${name} was replaced since, so it was left as it is.`);
      guard?.(before);
      return { name, changes: offHere(record) };
    });
  }

  private takeAway(work: (book: Fields, list: readonly McpServerDef[]) => { name: string; changes: McpChange }): Promise<{ name: string; valuesLeft: boolean }> {
    // One step with saves and the other secret writers: an add of the same name waits until the values are gone.
    return this.exclusive(async () => {
      const name = await this.book.edit((book, _now, _context, list) => {
        const { name, changes } = work(book, list);
        return { changes, answer: name };
      });
      try {
        await this.sweepHere();
        return { name, valuesLeft: false };
      } catch {
        // Only that it failed, never a value.
        console.error(`[kestrel] the values of the removed MCP server ${name} could not be deleted yet; Kestrel tries again`);
        return { name, valuesLeft: true };
      }
    });
  }

  /**
   * Inside `exclusive` only: deletes values kept under names no server has (a removal whose cleanup failed). Decided on a
   * strict read: when the list cannot be read, nothing is deleted.
   */
  private async sweepHere(): Promise<void> {
    // What an older Kestrel changed in this folder is taken in first: a value it typed for a new variable is one the book
    // does not know yet. When that fails, nothing is deleted. Values set aside go to their server's name once it is
    // free: every change of the book looks (`moveValues`).
    if ((await this.book.stale()) || Object.keys(await this.secrets.read()).some(isAside)) await this.book.edit(() => ({ changes: {}, answer: undefined }));
    const stored = await this.secrets.read();
    const names = await this.book.liveNames();
    // A value its server no longer keeps on each computer (shared now, or taken out) was replaced: it never comes back.
    // The server they are for says that, running here or not, wherever they are kept.
    const [book, by, defs] = await Promise.all([this.book.book(), this.book.typedBy(), readDefs(this.db)]);
    const slots = new Map(Object.keys(stored).flatMap((place) => {
      const def = keptIn(book, by, place)?.def ?? defs.find((d) => d.name === place);
      return def ? [[place, new Set(keptSlots(def, stored[place]!))] as const] : [];
    }));
    // Values whose server was removed, though another has its name now, or that a stopped save left for no server.
    const typed = await this.book.typedFor();
    const replaced = (name: string, slot: string) => forNothing(typed[name], slot) || (slots.has(name) && !slots.get(name)!.has(slot));
    if (!Object.entries(stored).some(([name, values]) => !names.has(name) || Object.keys(values).some((slot) => replaced(name, slot)))) return;
    await this.secrets.write(Object.fromEntries(Object.entries(stored).filter(([name]) => names.has(name))
      .map(([name, values]) => [name, Object.fromEntries(Object.entries(values).filter(([slot]) => !replaced(name, slot)))])));
  }

  /** Tries again to delete values a failed removal left behind; a failure leaves them for the next try. */
  sweep(): Promise<void> {
    return this.exclusive(() => this.sweepHere()).catch(() => undefined);
  }

  /** Inside `exclusive` only: what the values kept here for a server are for from now on. */
  private typedFor(name: string, destination: string, record: string | undefined): Promise<void> {
    return this.book.edit(() => ({ changes: {}, answer: undefined, typedFor: { [name]: destination }, ...(record === undefined ? {} : { typedBy: { [name]: record } }) }));
  }

  /**
   * Inside `exclusive` only: `next` is what this computer keeps for a server from now on. Values typed for another
   * program or address go first, while they are for nothing, so no reader meets them with this one. `slots`: those written
   * or cleared now.
   */
  private async putValues(def: McpServerDef, all: McpSecrets, next: McpSecretValues, slots: readonly string[]): Promise<void> {
    if (await this.anothers(def, all)) throw new Refused(keptForAnother(def.name));
    const [typed, by] = [(await this.book.typedFor())[def.name], (await this.book.typedBy())[def.name]];
    const now = destinationOf(def);
    if (typed !== undefined && typed !== now && !Object.keys(fitting(all[def.name] ?? {}, typed, now)).length) await this.typedFor(def.name, NOT_FIT, def.recordId);
    const enter = await this.entering(def.recordId, slots);
    await this.secrets.write({ ...all, [def.name]: next });
    enter();
    if (typed !== now || by !== def.recordId) await this.typedFor(def.name, now, def.recordId);
  }

  /** Whether what is kept under a server's name is another's of that name, which may be switched off here. */
  private async anothers(def: McpServerDef, all: McpSecrets): Promise<boolean> {
    if (def.recordId === undefined) return false;
    const [book, by, typed] = await Promise.all([this.book.book(), this.book.typedBy(), this.book.typedFor()]);
    return asideFor(book, typed, [def.recordId]) !== undefined || (Object.keys(all[def.name] ?? {}).length > 0 && areAnothers(book, by, def.name, [def.recordId]));
  }

  /** The server another window means, as it runs here; null when this computer has not read that definition yet. */
  private async meant(id: string, key: string): Promise<McpServerDef | null> {
    const def = await this.running(id);
    return def && definitionKey(def) === key ? def : null;
  }

  /** Which of a server's own values this computer has. A secret is only ever said to be set. */
  async ownValues(id: string, key: string): Promise<McpValuesThere> {
    const def = await this.meant(id, key);
    if (!def) return { state: 'syncing' };
    const stored = (await this.usable([def]))[def.name] ?? {};
    let room = OWN_TEXT_MAX;
    return {
      state: 'ready',
      values: Object.fromEntries(ownSlots(def).map(({ value, stored: slot }) => {
        const text = value.plain ? stored[slot] : undefined;
        const shown = text !== undefined && text.length <= room;
        if (shown) room -= text.length;
        return [value.key, { set: Boolean(stored[slot]), ...(shown ? { text } : {}) }];
      })),
    };
  }

  /** Sets one of a server's own values here, or clears it (null), for the definition meant and no other. */
  async setOwnValue(id: string, key: string, name: string, value: string | null): Promise<{ state: 'saved' | 'syncing' }> {
    if (value !== null && hasVaultReference(value)) throw new Refused(`To use a Vault secret for ${name}, choose the same value for all computers.`);
    if (value !== null && value.length > MCP_VALUE_MAX) throw new Refused(`The value of ${name} is too long.`);
    const meant = await this.meant(id, key);
    if (!meant) return { state: 'syncing' };
    return this.exclusive(async () => {
      await this.sweepHere().catch(() => undefined);
      // Read again among the store's writers: the value is for the definition as it stands now, or it is not kept.
      const def = (await readDefs(this.db)).find((d) => d.recordId === meant.recordId && definitionKey(d) === key);
      if (!def) return { state: 'syncing' };
      const own = ownSlots(def).find((slot) => slot.value.key === name);
      if (!own) throw new Refused(`${name} is not one of ${def.name}'s own values on each computer.`);
      const all = await this.secrets.read();
      const usable = usableValues(def, all[def.name], await this.book.typedFor());
      // One of another kind kept for the day it changes back (`keptSlots`) is replaced, or cleared, with this.
      const { [own.stored]: _was, ...rest } = Object.fromEntries(Object.entries(usable).filter(([slot]) => !everySlotOf(own.slot).includes(slot)));
      await this.putValues(def, all, value === null ? rest : { ...rest, [own.stored]: value }, [own.stored]);
      return { state: 'saved' };
    });
  }

  /**
   * Makes this computer's own secret for one variable or header the one value for every computer: into Vault from here,
   * and the definition pointed at it (share-value.ts). `as`: its name in Vault.
   */
  async shareOwnValue(id: string, key: string, name: string, as: string, vault: VaultMaker | null): Promise<SharedValue | { state: 'syncing' }> {
    const meant = await this.meant(id, key);
    if (!meant) return { state: 'syncing' };
    return this.exclusive(async () => {
      await this.sweepHere().catch(() => undefined);
      const [book, context] = await Promise.all([this.book.book(), this.book.context()]);
      const version = groupsOf(recordsOf(book)).flatMap((g) => g.versions).find((v) => v.ids.includes(meant.recordId ?? ''));
      const def = (await readDefs(this.db)).find((d) => d.recordId === meant.recordId);
      if (!version || !def || definitionKey(def) !== key) return { state: 'syncing' };
      const { me, computers, known } = this.around();
      const own = ownSlots(def).find((slot) => slot.value.key === name);
      if (!own) throw new Refused(`${name} is not one of ${def.name}'s own values on each computer.`);
      if (own.value.plain) throw new Refused(`${name} is plain text, so it does not go to Vault. Enter the text as the value for all computers.`);
      if (version.local || version.projects.some((scope) => context.keptOff.has(scope))) throw new Refused(`${def.name} is kept to ${me.name}: it is for a project off Kestrel Connect, or has a key in its settings, so its values do not go to Vault.`);
      if (!vault || !known.size || !this.ports?.here()) throw new Refused('Join your Kestrel account to keep a secret in Vault, or enter it for this computer only.');
      const value = (await this.usable([def]))[def.name]?.[own.stored];
      if (!value) throw new Refused(`${me.name} has no value of its own for ${name}.`);
      const records = recordsOf(book);
      const access = computers.filter((c) => c.here || runningOn(records, c.id).some((r) => version.ids.includes(r.id))).map((c) => c.id);
      const item = await newVaultSecret(vault, { name: as, value, projects: version.projects.map((scope) => context.names.idsOf(scope)[0] ?? scope), access });
      try {
        await this.book.edit((now, at, live) => {
          const current = groupsOf(recordsOf(now)).flatMap((g) => g.versions).find((v) => v.ids.includes(version.id));
          if (!current || definitionKey(current.def) !== key) throw new Refused(`${def.name} changed while its value was being put in Vault. Reload it and try again.`);
          const bound = (list: McpServerDef['env']) => list.map((v) => (v.key === name ? { key: name, secret: true, vaultId: item.id } : v));
          const next = { ...defOf(current), env: bound(current.def.env), headers: bound(current.def.headers) };
          return { changes: this.changed(now, current, next, {}, false, at, live), answer: undefined };
        });
      } catch (error) {
        // Saved after all, the server uses the secret: then it stays.
        const isUsed = await this.book.book().then((now) => recordsOf(now).some((r) => valueSlots(r.def).some((s) => s.value.vaultId === item.id)), () => true);
        if (!isUsed) await vault.remove(item.id, item.revision).catch(() => undefined);
        throw error;
      }
      // Its own copy is replaced; one that cannot be deleted yet goes with the next sweep.
      await this.sweepHere().catch(() => undefined);
      return { state: 'shared', vaultId: item.id, name: item.name };
    });
  }

  /** Inside `exclusive` only: every value kept under a server's name. */
  private async dropSecrets(name: string): Promise<void> {
    const { [name]: gone, ...rest } = await this.secrets.read();
    if (gone !== undefined) await this.secrets.write(rest);
  }

  /**
   * The found servers less the copies one of these servers stands for (covered.ts). `standing`: those a session gets with
   * every value they need. Where it gets none, off this computer, for another project or without a value, the copy goes on.
   */
  private async withoutCovered<T extends DiscoveredServer>(found: readonly T[], folder: string | null, standing: readonly McpServerDef[]): Promise<T[]> {
    const covered = parseCovered(await this.db.getSetting(COVERED_KEY));
    if (!Object.keys(covered).length) return [...found];
    const book = await this.book.book();
    // Records that say the same are one server, whichever of them the copy was covered by.
    const live = new Set(groupsOf(recordsOf(book)).flatMap((g) => g.versions).filter((v) => standing.some((d) => d.recordId !== undefined && v.ids.includes(d.recordId))).flatMap((v) => v.ids));
    return found.filter((server) => coveredBy(covered, book, live, mcpSourceKey(server, folder), server) === null);
  }

  /** The found servers a project's switches still offer (`switchableServers`), or, with no project, the defaults'. */
  async unreplaced(found: readonly DiscoveredServer[], folder: string | null, projectId: string | null): Promise<DiscoveredServer[]> {
    const all = await this.defs();
    const defs = kestrelServersFor(all, all.map((d) => d.name), projectId);
    const usable = await this.usable(defs);
    return this.withoutCovered(found, folder, defs.filter((def) => { const view = serverView(def, usable[def.name]); return [...view.env, ...view.headers].every((v) => !v.secret || v.set); }));
  }

  /** Which of these entries a server of the account's list stands for here, running or not, by source key. */
  async coveredKeys(entries: readonly { key: string; server: DiscoveredServer }[]): Promise<ReadonlySet<string>> {
    const [covered, book] = [parseCovered(await this.db.getSetting(COVERED_KEY)), await this.book.book()];
    const live = new Set(recordsOf(book).map((r) => r.id));
    return new Set(entries.filter(({ key, server }) => coveredBy(covered, book, live, key, server) !== null).map((e) => e.key));
  }

  /** From now on the server of this record, still as `pin` says, stands for these entries here. Nothing about the server changes. */
  cover(id: string, entries: readonly { key: string; server: DiscoveredServer }[], pin: string): Promise<void> {
    return this.exclusive(async () => {
      const book = await this.book.book();
      const live = new Set(recordsOf(book).map((r) => r.id));
      const now = successorOf(book, id);
      const version = groupsOf(recordsOf(book)).flatMap((g) => g.versions).find((v) => now !== null && v.ids.includes(now));
      if (now === null || !version) throw new Refused('That server was removed or replaced. Reload to see what is there now.');
      if (pinOf(version, this.me()) !== pin) throw new Refused(changedSinceShown(version.def.name));
      await this.db.transaction(async (tx) => tx.putSetting(COVERED_KEY, JSON.stringify(withCovered(parseCovered(await tx.getSetting(COVERED_KEY)), book, live, now, entries))));
    });
  }

  /** One server of the account's list by its record, wherever it runs; null while this computer has not read of it. */
  async listed(id: string): Promise<(Listed & { local: boolean; projects: string[]; everyProject: boolean; pin: string }) | null> {
    const [all, now] = [await this.allListed(), successorOf(await this.book.book(), id)];
    return all.find((s) => now !== null && s.ids.includes(now)) ?? null;
  }

  /** The record a window means by a server's name or id; refused when it has several versions. */
  async idOf(ref: string): Promise<string> {
    const { group, version } = this.found(await this.book.book(), ref);
    if (!version) throw new Refused(`${group.name} has ${group.versions.length} versions. Choose which to use first.`);
    return version.id;
  }

  /** Every server of the list, with what this computer has of its own values where it runs here. */
  async allListed(): Promise<(Listed & { ids: string[]; local: boolean; projects: string[]; everyProject: boolean; pin: string })[]> {
    const defs = await this.defs();
    const [book, usable] = await Promise.all([this.book.book(), this.usable(defs)]);
    const { known } = this.around();
    return liveGroups(groupsOf(recordsOf(book)), known).flatMap((g) => g.versions).map((v) => {
      const here = defs.find((d) => d.recordId !== undefined && v.ids.includes(d.recordId));
      return { id: v.id, ids: v.ids, def: defOf(v), stored: here ? usable[here.name] ?? {} : null, local: v.local, projects: v.projects, everyProject: v.everyProject, pin: pinOf(v, this.me()) };
    });
  }

  /** This computer runs the server of this record too, in the projects it is for, if it is still as `pin` says; nothing else about it changes. */
  runHere(id: string, pin: string): Promise<void> {
    return this.exclusive(() => this.book.edit((book, _now, _context, list) => {
      const now = successorOf(book, id);
      const version = groupsOf(recordsOf(book)).flatMap((g) => g.versions).find((v) => now !== null && v.ids.includes(now));
      if (!version) throw new Refused('That server was removed or replaced. Reload to see what is there now.');
      if (pinOf(version, this.me()) !== pin) throw new Refused(changedSinceShown(version.def.name));
      if (recordsOf(book).some((r) => version.ids.includes(r.id) && runsOn(r, MCP_HERE))) return { changes: {}, answer: undefined };
      if (list.some((d) => d.name === version.def.name)) throw new Refused(`This computer runs another server named ${version.def.name}. Remove one of them, or give it another name, first.`);
      return { changes: this.chosenHere(version), answer: undefined };
    }));
  }

  private chosenHere(version: McpVersion): McpChange {
    return { ...onHere(version), ...(version.everyComputer ? {} : { [recordField(version.id, `c|${MCP_HERE}`)]: classOf(version.def.kind) }) };
  }

  /**
   * The servers a session starts with: the found ones switched on (`found`), and Kestrel's own by the
   * rule in shared/mcp-servers.ts, with their values. Built once per start; the answer goes only into
   * the configuration the agent is handed.
   */
  async forSession(setup: ProjectSetup, projectId: string | null, discovered: DiscoveredServer[], folder: string | null, credentialProjectId = projectId): Promise<{ mcpServers: Record<string, McpConfig>; handed: HandedServer[] }> {
    const all = await this.defs();
    const defs = kestrelServersFor(all, setup.mcpServers, projectId);
    const secrets = await this.resolveSecrets(defs, credentialProjectId);
    const whole = defs.filter((def) => valueSlots(def).every(({ value, slot }) => !value.secret || secrets[def.name]?.[slot]));
    const offered = unimportedServers(discovered, all, folder);
    const found = enabledServers(setup, await this.withoutCovered(offered, folder, whole));
    // A copy that goes on for a server without its values goes on under that server's own name too: no two can have it.
    const handed: McpServerDef[] = [];
    for (const def of defs) {
      const copies = whole.includes(def) || !(def.name in found) ? [] : offered.filter((s) => s.name === def.name);
      const isGoingOn = copies.length > 0 && !(await this.withoutCovered(copies, folder, [def])).length;
      if (!isGoingOn) handed.push(def);
    }
    return mergeServers(found, handed, secrets);
  }

  /**
   * Values copied from another computer (onboarding.md section 19) into a server's secret slots that have
   * no value here, by name: its environment variable of that name, else its header. Never over a value set
   * here, nor into a value kept as plain text, which other computers are told (`ownValues`). `pin`: only into the server
   * as it was shown. Answers the names written, never a value, and their Undo.
   */
  async fillValues(name: string, values: Readonly<Record<string, string>>, pin?: string): Promise<FilledValues> {
    await this.defs();
    return this.exclusive(async () => {
      await this.sweepHere().catch(() => undefined);
      // Read among the store's writers: the values are for the definition as it stands now.
      const def = (await readDefs(this.db)).find((d) => d.name === name);
      if (!def) throw new Refused(`No MCP server named ${name}.`);
      if (pin !== undefined) {
        const record = recordsOf(await this.book.book()).find((r) => r.id === def.recordId);
        if (!record || definitionKey(def) !== definitionKey(record.def) || pinOf(record, this.me()) !== pin) throw new Refused(changedSinceShown(name));
      }
      const slots = ownSlots(def).filter(({ value }) => value.secret && !value.plain);
      const slotFor = (before: Readonly<Record<string, string>>, key: string) => slots.find(({ value, stored }) => value.key === key && !before[stored])?.stored;
      const all = await this.secrets.read();
      if (await this.anothers(def, all)) throw new Refused(keptForAnother(name));
      const before = usableValues(def, all[name], await this.book.typedFor());
      const filled = Object.entries(values).flatMap(([key, value]) => {
        const slot = slotFor(before, key);
        return slot && value ? [[slot, value, key] as const] : [];
      });
      if (filled.length) await this.putValues(def, all, { ...before, ...Object.fromEntries(filled.map(([slot, value]) => [slot, value])) }, filled.map(([slot]) => slot));
      const copy = { record: def.recordId!, slots: new Set(filled.map(([slot]) => slot)) };
      if (filled.length) this.copies.add(copy);
      return { copied: filled.map(([, , key]) => key), undo: () => this.takeBack(copy) };
    });
  }

  /**
   * Undo of `fillValues`: clears the values it wrote for that server, wherever they are kept now. One entered since, the
   * same text too, or kept for another server of its name, is not one of them.
   */
  private takeBack(copy: { record: string; slots: Set<string> }): Promise<void> {
    return this.exclusive(async () => {
      await this.sweepHere().catch(() => undefined);
      const [all, book, typed, by] = await Promise.all([this.secrets.read(), this.book.book(), this.book.typedFor(), this.book.typedBy()]);
      const id = successorOf(book, copy.record);
      const now = recordsOf(book).find((r) => r.id === id);
      const at = now && (asideFor(book, typed, [now.id]) ?? (by[now.def.name] !== undefined && !areAnothers(book, by, now.def.name, [now.id]) ? now.def.name : undefined));
      const values = Object.entries((at !== undefined && all[at]) || {});
      const left = values.filter(([slot]) => !copy.slots.has(slot));
      if (at === undefined || left.length === values.length) throw new Refused('That can no longer be undone: the server or its values changed since.');
      await this.secrets.write({ ...all, [at]: Object.fromEntries(left) });
      copy.slots.clear();
      this.copies.delete(copy);
    });
  }

  /**
   * Inside `exclusive` only: these values of a server are being entered or cleared. What it answers is called once they
   * are written, and takes them out of what earlier copies wrote; a write that fails leaves those copies their Undo.
   */
  private async entering(record: string | undefined, slots: readonly string[]): Promise<() => void> {
    if (record === undefined || !slots.length || !this.copies.size) return () => undefined;
    const book = await this.book.book();
    const ids = groupsOf(recordsOf(book)).flatMap((g) => g.versions).find((v) => v.ids.includes(record))?.ids ?? [record];
    const copies = [...this.copies].filter((copy) => ids.includes(successorOf(book, copy.record) ?? ''));
    return () => {
      for (const copy of copies) {
        for (const slot of slots) copy.slots.delete(slot);
        if (!copy.slots.size) this.copies.delete(copy);
      }
    };
  }

  /** One server's manual values for the existing setup copy flow. */
  async configOf(name: string): Promise<McpConfig> {
    const def = (await this.defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name}.`);
    const stored = (await this.usable([def]))[name] ?? {};
    return serverConfig(def, Object.fromEntries(ownSlots(def).flatMap(({ slot, stored: at }) => (stored[at] ? [[slot, stored[at]!]] : []))));
  }

  /** What a check starts or reaches a server with, or which of its values this computer lacks. */
  async readiness(def: McpServerDef): Promise<{ config: McpConfig } | { needs: Extract<McpStatus, { state: 'needs-vault' | 'needs-secret' }> }> {
    const secrets = (await this.resolveSecrets([def], projectsOfDef(def)?.[0] ?? null))[def.name] ?? {};
    const lacking = valueSlots(def).filter(({ value, slot }) => value.secret && !secrets[slot]).map(({ value }) => value);
    const vault = lacking.filter((v) => v.vaultId || v.vaultTemplate);
    if (vault.length) return { needs: { state: 'needs-vault', values: vault.map((v) => ({ key: v.key, ...(v.vaultId ? { vaultId: v.vaultId } : {}) })) } };
    if (lacking.length) return { needs: { state: 'needs-secret', values: lacking.map((v) => v.key) } };
    return { config: serverConfig(def, secrets) };
  }

  /** Settings Test uses the first project's scope, or app-wide scope for a server for every project. */
  async probeConfig(name: string, guard?: (def: McpServerDef) => void): Promise<McpConfig> {
    const def = (await this.defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name}.`);
    // The definition checked is the one probed: one read.
    guard?.(def);
    const secrets = (await this.resolveSecrets([def], projectsOfDef(def)?.[0] ?? null))[name] ?? {};
    const required = new Set(valueSlots(def).filter(({ value }) => value.vaultId || value.vaultTemplate).map(({ value }) => value.key));
    const missing = missingValues(def, secrets).filter((key) => required.has(key));
    if (missing.length) throw new Refused(`Vault values are unavailable for ${missing.join(', ')}. Check machine access and project scope. A test of a default server uses app-wide secrets.`);
    return serverConfig(def, secrets);
  }

  private async resolveSecrets(defs: readonly McpServerDef[], projectId: string | null): Promise<McpSecrets> {
    if (!defs.length) return {};
    const stored = await this.usable(defs);
    let vault: VaultCredentials | null = null;
    const configured = defs.some((def) => valueSlots(def).some(({ value }) => value.vaultId || value.vaultTemplate));
    if (configured) {
      try { vault = await this.vaultCredentials?.(projectId) ?? null; }
      catch (error) { if (!(error instanceof Refused)) throw error; }
    }
    return Object.fromEntries(defs.map((def) => {
      const values = { ...stored[def.name] };
      for (const { value, slot, place } of valueSlots(def)) {
        if (!value.secret) continue;
        // Only from where this value is kept: a secret typed under the name before it was plain text is not it.
        const own = value.plain && !value.vaultId && !value.vaultTemplate ? values[plainSlotOf(slot)] : values[slot];
        delete values[slot];
        if (!value.vaultId && !value.vaultTemplate) {
          if (own) values[slot] = own;
          continue;
        }
        if (!vault) continue;
        const secret = value.vaultId ? vault.byId(value.vaultId) : undefined;
        const resolved = value.vaultId ? secret && (value.scheme ? `${value.scheme} ${secret}` : secret) : expandVaultTemplate(value.template ? JSON.stringify({ account: value.template.account, template: value.template.text }) : values[templateSlotOf(slot)], vault);
        if (!resolved || resolved.includes('\u0000')) continue;
        if (place === 'header') {
          try { validateHeaderValue(value.key, resolved); } catch { continue; }
        }
        values[slot] = resolved;
      }
      return [def.name, values];
    }));
  }

  /** One secret writer at a time, in order; a failure does not stop the next. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writes.then(work);
    this.writes = run.catch(() => undefined);
    return run;
  }

}

/** A save by a caller that knows no half: one whose values could not be kept throws, though the definition is saved. */
async function whole(saving: Promise<Committed>): Promise<McpServerView> {
  const { view, failed } = await saving;
  if (failed !== undefined) throw failed;
  return view;
}

/** What a copy wrote, by name. `undo` clears exactly that. */
export interface FilledValues {
  copied: string[];
  undo(): Promise<void>;
}

/** Whose the values kept here are, and what for. */
interface KeptFor { book: Fields; typed: TypedFor; by: Readonly<Record<string, string>> }

/** The values one server has here (`ids`: its records), of all that are stored: never another's of its name. */
function valuesOf(def: McpServerDef | McpRecord['def'], ids: readonly string[], stored: McpSecrets, { book, typed, by }: KeptFor): McpSecretValues {
  const aside = asideFor(book, typed, ids);
  if (aside !== undefined) return fitting(stored[aside] ?? {}, typed[aside], destinationOf(def));
  return ids.length && areAnothers(book, by, def.name, ids) ? {} : usableValues(def, stored[def.name], typed);
}

/** Why a value cannot be kept here: the one place for its name has another server's. */
const keptForAnother = (name: string): string => `This computer keeps values for another server named ${name}, which is off here. Remove that server, or turn it on here and clear its values, then enter these again.`;

/** The version a change leaves a server as. `id`: the record it is about. */
function savedVersion(book: Fields, changes: McpChange, now: number, id: string | undefined): McpVersion {
  const next = withoutGone(stampSet(book, changes, now));
  const current = id === undefined ? null : successorOf(next, id);
  const version = groupsOf(recordsOf(next)).flatMap((g) => g.versions).find((v) => current !== null && v.ids.includes(current));
  if (!version) throw new Refused('This server was removed while it was being saved. Reload and try again.');
  return version;
}

/** Clears that this computer was taken out of a server for all computers, on every record that says so. */
const onHere = (version: McpVersion): McpChange => Object.fromEntries(version.ids.map((id) => [recordField(id, `x|${MCP_HERE}`), null]));

/** The values typed here for a server, or none when they were typed for another program or address. */
function usableValues(def: McpServerDef | McpRecord['def'], stored: McpSecretValues | undefined, typed: TypedFor): McpSecretValues {
  return fitting(stored ?? {}, typed[def.name], destinationOf(def));
}

/** A definition as saved, with what a window does not send back: the shared text of a template left as it was. */
function withKept(def: McpServerDef, before: Pick<McpServerDef, 'env' | 'headers'> | undefined): McpServerDef {
  const kept = (list: McpServerDef['env'], was: McpServerDef['env'] = []) => list.map((value) => {
    const template = value.vaultTemplate && !value.template ? was.find((w) => w.key === value.key)?.template : undefined;
    return template ? { ...value, template } : value;
  });
  return { ...def, env: kept(def.env, before?.env), headers: kept(def.headers, before?.headers) };
}

function expandVaultTemplate(stored: string | undefined, vault: VaultCredentials): string | undefined {
  if (!stored) return undefined;
  let binding;
  try { binding = JSON.parse(stored) as { template?: unknown; account?: unknown } | null; } catch { return undefined; }
  if (binding?.account !== vault.account || typeof binding.template !== 'string') return undefined;
  const parts = vaultTemplateParts(binding.template);
  if (!parts || parts.length === 1) return undefined;
  const values = parts.map((part) => typeof part === 'string' ? part : vault.byName(part.name));
  return values.includes(undefined) ? undefined : values.join('');
}

