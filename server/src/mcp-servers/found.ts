// The servers set up in other apps on this computer (Claude Code, Claude Desktop, Codex, OpenCode, a project's
// .mcp.json), as Settings → MCP servers lists them for every computer of the account: bring one into Kestrel, or let
// sessions here use one as it is. The files are read and never written, and no answer carries a value from one.
//
// Asked by another computer (`from` set, held-ops.ts) nothing of a project kept off Kestrel Connect here is told. A
// folder that is no project could be a copy of one, so while any project is kept off those are left out too.
//
// The same server in several files is one server (found-same.ts says which are, and mcp-found.ts in agent-contract puts
// the computers together): `bring` with `covers` makes one definition of the copy that was chosen and has it stand for the
// others, and `cover` has a server Kestrel has stand for copies of it. What is applied is what was shown: an entry
// changed since is refused, each by itself, and offered again.
import { launchOf, listNameOf, mcpSourceKey, unimportedServers, type McpCoverAnswer, type McpFoundRef, type McpFoundServer, type McpFoundServers, type McpNotCovered, type ProjectSetup } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { importableConfigs } from '../claude-config.ts';
import { isNamedOrRunsAs, kestrelsOf, launchesAs, Reviews, samenessOf, valuesIn } from './found-same.ts';
import { importChoice, importInput } from './import.ts';
import type { McpServerStore } from './store.ts';

export interface FoundServersDeps {
  store(): McpServerStore | null;
  /** The projects held on this computer. */
  projects(): Promise<readonly { id: string; away?: unknown; folders: readonly { path: string }[] }[]>;
  /** The projects kept off Kestrel Connect here, by local id. */
  keptOff(): readonly string[];
  setup: { defaultSetup(): Promise<ProjectSetup>; patchDefaultSetup(change: Record<string, unknown>): Promise<unknown> };
  discover?: typeof importableConfigs;
}

type Entry = ReturnType<typeof importableConfigs>[number];
const keyOf = ({ server, folder }: Entry): string => mcpSourceKey(server, folder);
const CHANGED = 'It changed since this list was read. Rescan, look at it again, then choose it.';
const ANOTHER = 'It is another server: it has another name and runs or reaches something else.';
const NO_PROJECT_FOLDER = 'It is for a folder that is no project in Kestrel. Add the folder as a project first, or choose another copy.';
const GONE = 'This MCP configuration is no longer available. Rescan, then choose it again.';

/** What a reviewed bring comes to. `covered` and `refused`: the other copies here, by source key. */
export interface Brought { name: string; id?: string; /** The server as it was made, for `cover`. */ pin?: string; covered?: string[]; refused?: McpNotCovered[] }

export class FoundServers {
  private readonly reviews = new Reviews();

  constructor(private readonly deps: FoundServersDeps) {}

  private store(): McpServerStore {
    const store = this.deps.store();
    if (!store) throw new Refused('MCP servers are not available in this copy of Kestrel.');
    return store;
  }

  /** Every entry of the files here, and those the asker may be told of. */
  private async entries(from: string | null): Promise<{ all: Entry[]; told: Entry[] }> {
    const projects = (await this.deps.projects()).filter((p) => !p.away);
    const all = (this.deps.discover ?? importableConfigs)(projects.flatMap((p) => p.folders.map((f) => f.path)));
    const off = from === null ? [] : this.deps.keptOff();
    if (!off.length) return { all, told: all };
    const open = new Set(projects.filter((p) => !off.includes(p.id)).flatMap((p) => p.folders.map((f) => f.path)));
    for (const project of projects) if (off.includes(project.id)) for (const { path } of project.folders) open.delete(path);
    return { all, told: all.filter((e) => e.folder === null || open.has(e.folder)) };
  }

  async list(from: string | null): Promise<McpFoundServers> {
    const [{ all, told }, defs, setup, listed] = await Promise.all([this.entries(from), this.store().defs(), this.deps.setup.defaultSetup(), this.store().allListed()]);
    const projects = await this.deps.projects();
    const imported = new Set([...defs.map((d) => d.importedFrom), ...(await this.store().coveredKeys(told.map((e) => ({ key: keyOf(e), server: e.server }))))]);
    const taken = new Set(defs.map((d) => d.name));
    // A name set up in several apps is the last one's in a session (agent-contract's discoverMcpServers).
    const wins = new Map(all.filter((e) => e.folder === null).map((e) => [e.server.name, e]));
    const offers = told.filter((e) => !imported.has(keyOf(e)));
    const same = samenessOf(offers.map((e) => e.server));
    // Another computer is told nothing of a server this one keeps to itself.
    const known = from === null ? listed : listed.filter((s) => !s.local);
    const servers = offers.map((entry, i): McpFoundServer => {
      const { name } = entry.server;
      const offered = entry.folder === null && wins.get(name) === entry && !taken.has(name);
      const blocked = whyNot(entry, projects);
      const kestrel = kestrelsOf(entry.server, known);
      return {
        ...importChoice(entry), key: keyOf(entry), used: offered ? setup.mcpServers.includes(name) : null,
        seen: this.reviews.wordFor(keyOf(entry), entry.server), same: same[i]!, ...(blocked ? { blocked } : {}), ...(kestrel ? { kestrel } : {}),
      };
    });
    return { servers, withheld: told.length < all.length };
  }

  /**
   * Brings one into Kestrel: a server of the account that runs on this computer alone, its values typed here. With
   * `seen` it is the copy chosen of several, as it was shown: brought in where it was and no wider, and standing for
   * those of `covers`.
   */
  async bring({ key, seen, covers = [] }: { key: string; seen?: string; covers?: readonly McpFoundRef[] }, from: string | null): Promise<Brought> {
    const store = this.store();
    const { all, told } = await this.entries(from);
    const entry = told.find((e) => keyOf(e) === key);
    if (!entry) throw new Refused(GONE);
    if (seen !== undefined && !this.reviews.isAsShown(key, seen, entry.server)) throw new Refused(CHANGED);
    const inProjects = seen === undefined || entry.folder === null ? null : await this.projectsOf(entry.folder);
    if (inProjects?.length === 0) throw new Refused(NO_PROJECT_FOLDER);
    const { taken, refused } = this.reviewed(told, covers.filter((c) => c.key !== key), { name: entry.server.name, launch: launchOf({ kind: entry.server.kind, ...entry.server.config }) });
    const group = new Set([entry, ...taken]);
    const peers = all.filter((e) => e.server.name === entry.server.name);
    const left = peers.filter((e) => !group.has(e));
    // Discovery visits the winning definition last, with folder entries after global entries.
    const winner = (folder: string | null) => peers.findLast((e) => e.folder === null || e.folder === folder);
    let wanted = listNameOf(entry.server.name);
    if (wanted === entry.server.name && left.length > 0) {
      const occupied = new Set([...all.map((e) => e.server.name), ...(await store.account()).servers.map((d) => d.name)]);
      for (let n = 2; occupied.has(wanted); n++) wanted = `${entry.server.name.slice(0, 64 - `-${n}`.length)}-${n}`;
    }
    const input = importInput(entry, wanted);
    const { view, id, pin } = await store.bringIn({ ...input, name: await store.freeName(input), ...(inProjects ? { projects: inProjects } : {}) }, {
      key, name: entry.server.name,
      appliesTo: (folder) => { const won = winner(folder); return won !== undefined && group.has(won); },
      keepOriginal: seen === undefined ? peers.length > 1 : left.length > 0,
      ...(inProjects ? { inProjects: true as const } : {}),
      ...(seen === undefined ? {} : { isNew: true as const }),
    });
    if (seen === undefined) return { name: view.name };
    // The server is there now: only then does it stand for the others.
    if (taken.length) await store.cover(id, taken.map((e) => ({ key: keyOf(e), server: e.server })), pin);
    return { name: view.name, id, pin, covered: taken.map(keyOf), refused };
  }

  /**
   * Has a server of Kestrel's list stand for copies of it here, as they were shown. Nothing about the server changes.
   * `pin`: the server as it was shown; while this computer has another, nothing is done. `run`: this computer runs it
   * too, in the projects it is for, with the values the copies have where it has none.
   */
  async cover({ id, pin, copies, run }: { id: string; pin: string; copies: readonly McpFoundRef[]; run?: true }, from: string | null): Promise<McpCoverAnswer> {
    const store = this.store();
    const server = await store.listed(id);
    if (server?.pin !== pin) return { state: 'syncing' };
    if (from !== null && server.local) throw new Refused(`${server.def.name} is kept to this computer, so it is changed only here.`);
    const { told } = await this.entries(from);
    const { taken, refused } = this.reviewed(told, copies, { name: server.def.name, launch: launchOf(server.def) });
    if (run && taken.length) {
      await store.runHere(server.id, pin);
      const { def } = server;
      const reach = await Promise.all(taken.map((e) => this.isAsWide(e, server)));
      const values = this.agreedValues(taken.filter((e, i) => reach[i] && launchesAs(e.server, def) && whyNotValues(e) === null), def.kind === 'stdio');
      const own = [...def.env, ...def.headers].flatMap((v) => { const text = values.get(def.kind === 'stdio' ? v.key : v.key.toLowerCase()); return text ? [[v.key, text] as const] : []; });
      if (own.length) await store.fillValues(def.name, Object.fromEntries(own), pin);
    }
    if (taken.length) await store.cover(server.id, taken.map((e) => ({ key: keyOf(e), server: e.server })), pin);
    const running = (await store.list()).servers.find((s) => s.name === server.def.name);
    const missing = running && (await store.running(id)) ? [...running.env, ...running.headers].filter((v) => (v.secret || v.plain) && !v.set).map((v) => v.key) : [];
    return { state: 'covered', covered: taken.map(keyOf), refused, missing };
  }

  /** Those of the copies that are here as they were shown and are that server, and why not the others. */
  private reviewed(told: readonly Entry[], copies: readonly McpFoundRef[], server: Parameters<typeof isNamedOrRunsAs>[1]): { taken: Entry[]; refused: McpNotCovered[] } {
    const taken: Entry[] = [], refused: McpNotCovered[] = [];
    for (const { key, seen } of copies) {
      const entry = told.find((e) => keyOf(e) === key);
      const reason = !entry ? GONE : !this.reviews.isAsShown(key, seen, entry.server) ? CHANGED : !isNamedOrRunsAs(entry.server, server) ? ANOTHER : null;
      if (reason !== null) refused.push({ key, reason });
      else if (!taken.includes(entry!)) taken.push(entry!);
    }
    return { taken, refused };
  }

  /** The values these copies have and none has otherwise, by name. */
  private agreedValues(copies: readonly Entry[], isCommand: boolean): Map<string, string> {
    const all = copies.filter((e) => (e.server.kind === 'stdio') === isCommand).map((e) => valuesIn(e.server));
    const names = new Set(all.flatMap((values) => [...values.keys()]));
    return new Map([...names].flatMap((name) => { const texts = new Set(all.flatMap((values) => values.get(name) ?? [])); return texts.size === 1 ? [[name, [...texts][0]!]] : []; }));
  }

  /** Whether an entry's app gave it to every project the server is for: a folder's own value goes to no other project. */
  private async isAsWide(entry: Entry, server: { everyProject: boolean; projects: readonly string[] }): Promise<boolean> {
    if (entry.folder === null) return true;
    if (server.everyProject) return false;
    const its = new Set(await this.store().scopesHere(await this.projectsOf(entry.folder)));
    return server.projects.every((scope) => its.has(scope));
  }

  private async projectsOf(folder: string): Promise<string[]> {
    return (await this.deps.projects()).filter((p) => !p.away && p.folders.some((f) => f.path === folder)).map((p) => p.id);
  }

  /** Whether sessions on this computer get one as it is in the other app's file, unless their project says otherwise. */
  async use(name: string, on: boolean, from: string | null): Promise<void> {
    const { told } = await this.entries(from);
    const defs = await this.store().defs();
    const offered = unimportedServers(told.filter((e) => e.folder === null).map((e) => e.server), defs, null);
    if (defs.some((d) => d.name === name) || !offered.some((s) => s.name === name)) throw new Refused(GONE);
    await this.deps.setup.patchDefaultSetup({ names: [name], enabled: on });
  }
}

/** Why an entry's own text cannot be moved to Kestrel, by the names of its variables; null when it can. */
function whyNotValues(entry: Entry): string | null {
  try {
    importInput(entry, listNameOf(entry.server.name));
    return null;
  } catch (error) {
    if (error instanceof Refused) return error.message;
    throw error;
  }
}

function whyNot(entry: Entry, projects: readonly { away?: unknown; folders: readonly { path: string }[] }[]): string | null {
  return whyNotValues(entry) ?? (entry.folder !== null && !projects.some((p) => !p.away && p.folders.some((f) => f.path === entry.folder)) ? NO_PROJECT_FOLDER : null);
}
