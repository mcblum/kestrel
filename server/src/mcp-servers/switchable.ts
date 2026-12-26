// The MCP servers a project's switches offer, or, with no project, the defaults': Kestrel's own and those of other apps'
// files, less the copies one of Kestrel's stands for there (store.ts `unreplaced`). Never a value.
import { publicInfo, switchableServers, type McpServerInfo } from '@kestrel/agent-contract/connect';
import { userMcpServers } from '../claude-config.ts';
import type { McpServerStore } from './store.ts';

export async function switchableHere(store: McpServerStore | null, folder: string | null, projectId: string | null): Promise<McpServerInfo[]> {
  const found = userMcpServers(folder);
  return switchableServers((store ? await store.unreplaced(found, folder, projectId) : found).map(publicInfo), (await store?.defs()) ?? [], folder);
}
