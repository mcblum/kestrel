import type { importableConfigs } from '../claude-config.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { listNameOf } from '@kestrel/agent-contract/shared/mcp-servers';
import { looksLikeKey, splitArgs, splitUrl } from '@kestrel/agent-contract/shared/setup-record';
import { publicInfo, type McpImportChoice } from '@kestrel/agent-contract/shared/setup';

type Entry = ReturnType<typeof importableConfigs>[number];

export function importChoice({ server, folder }: Entry): McpImportChoice {
  return { ...publicInfo(server), folder, nameInKestrel: listNameOf(server.name) };
}

/** Provider-only settings must not silently disappear when a user moves a definition. */
export function importInput({ server, raw }: Entry, name: unknown) {
  const { config, scope, kind } = server;
  const local = kind === 'stdio';
  if (scope === 'opencode' && local && (!Array.isArray(raw.command) || typeof raw.command[0] !== 'string' || !raw.command[0])) {
    throw new Refused('The local server needs a command as its first argument.');
  }
  const fields = scope === 'codex'
    ? ['enabled', ...(local ? ['command', 'args', 'env'] : ['url', 'http_headers'])]
    : scope === 'opencode'
      ? ['enabled', 'type', ...(local ? ['command', 'environment'] : ['url', 'headers'])]
      : ['type', ...(local ? ['command', 'args', 'env'] : ['url', 'headers'])];
  const extra = Object.keys(raw).filter(key => !fields.includes(key));
  if (extra.length) throw new Refused(`Kestrel cannot import these settings for ${server.name}: ${extra.join(', ')}.`);
  if (/\$\{|\{(?:env|file):/.test(JSON.stringify(raw))) throw new Refused('This definition uses provider-specific substitutions. Add the server in Kestrel with its resolved settings.');
  const sourceArgs = scope === 'opencode' && Array.isArray(raw.command) ? raw.command.slice(1) : raw.args;
  if (sourceArgs !== undefined && (!Array.isArray(sourceArgs) || !sourceArgs.every(arg => typeof arg === 'string' && arg.length > 0))) {
    throw new Refused('Kestrel needs each command argument to be nonempty text.');
  }
  const sensitive = local
    ? looksLikeKey(String(config.command)) || splitArgs(sourceArgs ?? []).blanks.length > 0
    : splitUrl(String(config.url)).blanks.length > 0;
  if (sensitive) {
    throw new Refused('This definition appears to contain credentials in its command, arguments or address. Move them to environment variables or headers before importing.');
  }
  const slots = (value: unknown) => {
    if (value === undefined) return [];
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Refused('Environment variables and headers must contain named text values.');
    return Object.entries(value).map(([key, value]) => ({ key, value, secret: true }));
  };
  return { name, kind, projectId: null, command: config.command, args: config.args, url: config.url, env: slots(config.env), headers: slots(config.headers) };
}
