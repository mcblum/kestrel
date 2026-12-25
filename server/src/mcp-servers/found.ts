// The servers set up in other apps on this computer (Claude Code, Claude Desktop, Codex, OpenCode, a project's
// .mcp.json), as Settings → MCP servers lists them for every computer of the account: bring one into Kestrel, or let
// sessions here use one as it is. The files are read and never written, and no answer carries a value from one.
//
// Asked by another computer (`from` set, held-ops.ts) nothing of a project kept off Kestrel Connect here is told. A
// folder that is no project could be a copy of one, so while any project is kept off those are left out too.
import { listNameOf, mcpSourceKey, unimportedServers, type McpFoundServer, type McpFoundServers, type ProjectSetup } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { importableConfigs } from '../claude-config.ts';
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
const GONE = 'This MCP configuration is no longer available. Rescan, then choose it again.';

export class FoundServers {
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
    const [{ all, told }, defs, setup] = await Promise.all([this.entries(from), this.store().defs(), this.deps.setup.defaultSetup()]);
    const imported = new Set(defs.map((d) => d.importedFrom));
    const taken = new Set(defs.map((d) => d.name));
    // A name set up in several apps is the last one's in a session (agent-contract's discoverMcpServers).
    const wins = new Map(all.filter((e) => e.folder === null).map((e) => [e.server.name, e]));
    const servers = told.filter((e) => !imported.has(keyOf(e))).map((entry): McpFoundServer => {
      const { name } = entry.server;
      const offered = entry.folder === null && wins.get(name) === entry && !taken.has(name);
      return { ...importChoice(entry), key: keyOf(entry), used: offered ? setup.mcpServers.includes(name) : null };
    });
    return { servers, withheld: told.length < all.length };
  }

  /** Brings one into Kestrel: a server of the account that runs on this computer alone, its values typed here. */
  async bring(key: string, from: string | null): Promise<{ name: string }> {
    const store = this.store();
    const { all, told } = await this.entries(from);
    const entry = told.find((e) => keyOf(e) === key);
    if (!entry) throw new Refused(GONE);
    const peers = all.filter((e) => e.server.name === entry.server.name);
    // Discovery visits the winning definition last, with folder entries after global entries.
    const winner = (folder: string | null) => peers.findLast((e) => e.folder === null || e.folder === folder);
    let wanted = listNameOf(entry.server.name);
    if (wanted === entry.server.name && peers.length > 1) {
      const occupied = new Set([...all.map((e) => e.server.name), ...(await store.account()).servers.map((d) => d.name)]);
      for (let n = 2; occupied.has(wanted); n++) wanted = `${entry.server.name.slice(0, 64 - `-${n}`.length)}-${n}`;
    }
    const input = importInput(entry, wanted);
    const { name } = await store.save(null, { ...input, name: await store.freeName(input) }, {
      key, name: entry.server.name,
      appliesTo: (folder) => winner(folder) === entry,
      keepOriginal: peers.length > 1,
    });
    return { name };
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
