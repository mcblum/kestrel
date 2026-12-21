// HTTP routes for Kestrel's list of MCP servers (Settings → Agent setup, and a project's Settings tab).
// The UI's only: no Kestrel tool reaches them (an agent's proposing tool is a later stage). No answer
// carries a secret value: a server comes back as `McpServerView`, each secret only "set" or not.
//
//   GET    /api/mcp-servers               200 { servers, storage }
//   POST   /api/mcp-servers               201 McpServerView   (add)
//   GET    /api/mcp-servers/<name>        200 McpServerView
//   PUT    /api/mcp-servers/<name>        200 McpServerView   (change; the name stays)
//   DELETE /api/mcp-servers/<name>        204                 (its values are deleted too; 200 { valuesLeft, message } when
//                                                              they could not be yet, and are deleted on a later try)
//   POST   /api/mcp-servers/<name>/test   200 ProbeResult     (starts or reaches it once, lists its tools)
import { importableConfigs } from '../claude-config.ts';
import { mcpSourceKey } from '@kestrel/agent-contract/shared/mcp-servers';
import { Refused } from '@kestrel/agent-contract/refused';
import { importChoice, importInput } from './import.ts';
import type { McpServerStore } from './store.ts';
import { probeServer, type ProbeResult } from './probe.ts';
import { valuesLeftAnswer } from './computer-route.ts';

export type McpAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

export interface McpServersApi {
  store: McpServerStore;
  discover?: typeof importableConfigs;
  projectPaths?: () => Promise<string[]>;
  /** Settings' Test; replaced in tests. */
  probe?: (config: Record<string, unknown>) => Promise<ProbeResult>;
}

export async function mcpServersRoute(parts: readonly string[], method: string, readBody: ReadBody, api: McpServersApi | undefined): Promise<McpAnswer | null> {
  if (parts[1] !== 'mcp-servers') return null;
  if (!api) return { status: 409, body: { error: 'MCP servers are not available in this copy of Kestrel.' } };
  const { store } = api;
  if (parts.length === 2) {
    if (method === 'GET') return { status: 200, body: await store.list() };
    if (method === 'POST') return { status: 201, body: await store.save(null, await readBody()) };
    return null;
  }
  if (parts.length === 4 && parts[2] === 'sources' && parts[3] === 'import' && (method === 'GET' || method === 'POST')) {
    const entries = (api.discover ?? importableConfigs)((await api.projectPaths?.()) ?? []);
    if (method === 'GET') {
      const imported = new Set((await store.defs()).map(d => d.importedFrom));
      return { status: 200, body: entries.filter(e => !imported.has(mcpSourceKey(e.server, e.folder))).map(importChoice) };
    }
    const body = await readBody();
    const entry = entries.find(({ server, folder }) => server.name === body.name && server.scope === body.scope && folder === body.folder);
    if (!entry) throw new Refused('This MCP configuration is no longer available. Refresh the list and choose it again.');
    const peers = entries.filter(e => e.server.name === entry.server.name);
    // Discovery visits the winning definition last, with folder entries after global entries.
    const winner = (folder: string | null) => peers.findLast(e => e.folder === null || e.folder === folder);
    let destination = body.nameInKestrel;
    if (typeof destination === 'string' && destination === entry.server.name && peers.length > 1) {
      const occupied = new Set([...entries.map(e => e.server.name), ...(await store.defs()).map(d => d.name)]);
      for (let n = 2; occupied.has(String(destination)); n++) {
        const suffix = '-' + n;
        destination = entry.server.name.slice(0, 64 - suffix.length) + suffix;
      }
    }
    const view = await store.save(null, importInput(entry, destination), {
      key: mcpSourceKey(entry.server, entry.folder),
      name: entry.server.name,
      appliesTo: folder => winner(folder) === entry,
      keepOriginal: peers.length > 1,
    });
    return { status: 201, body: { name: view.name } };
  }
  const name = decodeURIComponent(parts[2]!);
  if (parts.length === 3) {
    if (method === 'GET') return { status: 200, body: await store.view(name) };
    if (method === 'PUT') return { status: 200, body: await store.save(name, await readBody()) };
    if (method === 'DELETE') {
      const { valuesLeft } = await store.remove(name);
      return valuesLeft ? { status: 200, body: valuesLeftAnswer(name, 'this computer') } : { status: 204, body: null };
    }
    return null;
  }
  if (parts.length === 4 && parts[3] === 'test' && method === 'POST') return { status: 200, body: await testServer(store, name, api.probe) };
  return null;
}

/** Settings' Test: starts or reaches the server once as saved; a value Vault cannot give is said as a failed test. */
export async function testServer(store: McpServerStore, name: string, probe: McpServersApi['probe'] = probeServer): Promise<ProbeResult> {
  let config;
  try { config = await store.probeConfig(name); }
  catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, error: error.message };
  }
  return probe(config);
}
