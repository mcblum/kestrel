// Reads every MCP server the user has set up on this Mac, whichever agent or app it was set up
// for: Claude Code, the Claude desktop app, Codex and OpenCode. Nothing is written. A file that
// is missing or unreadable simply contributes no servers.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { stripJsonc } from '@kestrel/provider-opencode/adapter/user-config';
import { configurationsIn, discoverMcpServers, type DiscoveredServer } from '@kestrel/agent-contract/shared/setup';

function read<T>(path: string, parse: (text: string) => T): T | null {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
const json = (path: string) => read(path, (text) => JSON.parse(text) as unknown);

/** Servers a project's sessions could use; with no project, the ones not tied to a project. */
export function userMcpServers(projectPath: string | null, home: string = homedir()): DiscoveredServer[] {
  return discoverMcpServers(projectPath, sourcesAt(home, projectPath));
}

function sourcesAt(home: string, projectPath: string | null) {
  return {
    claude: json(join(home, '.claude.json')),
    projectFile: projectPath ? json(join(projectPath, '.mcp.json')) : null,
    // macOS path; on another system it is simply not found.
    desktop: json(join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')),
    codex: read(join(home, '.codex', 'config.toml'), (text) => parseToml(text) as unknown),
    opencode: ['opencode.json', 'opencode.jsonc'].map((f) => read(join(home, '.config', 'opencode', f), (text) => JSON.parse(stripJsonc(text)) as unknown)).find(Boolean) ?? null,
  };
}

/** Import keeps each source separately, including Claude's folder entries outside registered projects. */
export function importableConfigs(projectPaths: string[], home = homedir()) {
  const sources = sourcesAt(home, null);
  const entries: (ReturnType<typeof configurationsIn>[number] & { folder: string | null })[] = configurationsIn(null, sources).map(entry => ({ ...entry, folder: null }));
  const claude = sources.claude as { projects?: Record<string, unknown> } | null;
  const registered = new Set(projectPaths);
  const folders = new Set([...registered, ...Object.keys(claude?.projects ?? {})]);
  for (const folder of folders) {
    const projectFile = registered.has(folder) ? json(join(folder, '.mcp.json')) : null;
    const local = configurationsIn(folder, { projectFile, claude: { projects: claude?.projects } });
    entries.push(...local.map(entry => ({ ...entry, folder })));
  }
  return entries;
}
