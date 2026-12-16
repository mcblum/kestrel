// Kestrel's per-process OpenCode configuration (config.ts, side-ask.ts: written in OpenCode 1's words) in
// OpenCode 2's (opencode 2.5.1). OpenCode 2 reads most of the old format itself, but not all of what
// Kestrel relies on, so every key Kestrel sets is translated here and nothing is left to its reading:
//
// - `permission` (an object, later keys winning) is `permissions`, a list of rules where the last match
//   wins; `bash` is `shell` and `task` is `subagent`. OpenCode 2 allows everything by default, so the
//   list's first rule (`*` asks) is what makes it ask at all.
// - `mcp` is `mcp.servers`. A server is switched off with `disabled`, and an entry replaces a server of
//   the same name in the user's files whole: OpenCode 2 drops an entry that only says "off", so a server
//   to switch off is given as a complete entry that is disabled.
// - An MCP server's tools are offered to the model only inside OpenCode 2's Code Mode unless the server
//   says `codemode: false`. Kestrel's own and the project's chosen servers say so: their calls then come
//   as tool calls of their own, which the cards, the edit rule and the conversation are built on.
// - `autoupdate: false` is `update: 'disable'`; `agent` is `agents`, an agent's `prompt` its `system`.
// Pure.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface Rule {
  action: string;
  resource: string;
  effect: 'allow' | 'deny' | 'ask';
}

const ACTIONS: Readonly<Record<string, string>> = { bash: 'shell', task: 'subagent', write: 'edit', patch: 'edit', apply_patch: 'edit' };
/** OpenCode 1's name for a permission in OpenCode 2's. */
export const v2Action = (permission: string): string => ACTIONS[permission] ?? permission;
const isEffect = (v: unknown): v is Rule['effect'] => v === 'allow' || v === 'deny' || v === 'ask';

/** A 1.x `permission` value (one word for everything, or an object of words and patterns) as rules, in order. */
export function v2Rules(permission: unknown): Rule[] {
  if (isEffect(permission)) return [{ action: '*', resource: '*', effect: permission }];
  if (!isObj(permission)) return [];
  return Object.entries(permission).flatMap(([key, value]): Rule[] => {
    if (isEffect(value)) return [{ action: v2Action(key), resource: '*', effect: value }];
    if (!isObj(value)) return [];
    return Object.entries(value).flatMap(([resource, effect]) => (isEffect(effect) ? [{ action: v2Action(key), resource, effect }] : []));
  });
}

/** A session's own 1.x rules (`{permission, pattern, action}`) as OpenCode 2's. */
export function v2SessionRules(rules: unknown): Rule[] {
  return (Array.isArray(rules) ? rules : []).filter(isObj).flatMap((r) => (typeof r.permission === 'string' && isEffect(r.action) ? [{ action: v2Action(r.permission), resource: typeof r.pattern === 'string' ? r.pattern : '*', effect: r.action }] : []));
}

/** A complete entry that is switched off: it replaces the user's server of that name for this process. */
const OFF: Obj = { type: 'local', command: ['true'], disabled: true };

function v2Server(entry: unknown): Obj | null {
  if (!isObj(entry)) return null;
  if (entry.enabled === false && typeof entry.type !== 'string') return OFF;
  if (entry.type !== 'local' && entry.type !== 'remote') return null;
  const { enabled, timeout, ...rest } = entry;
  const limit = typeof timeout === 'number' && timeout > 0 ? { timeout: { execution: Math.round(timeout) } } : isObj(timeout) ? { timeout } : {};
  return { ...rest, ...limit, ...(enabled === false ? { disabled: true } : {}), codemode: false };
}

function v2Agent(agent: unknown): Obj | null {
  if (!isObj(agent)) return null;
  const { prompt, permission, ...rest } = agent;
  const rules = v2Rules(permission);
  return { ...rest, ...(typeof prompt === 'string' ? { system: prompt } : {}), ...(rules.length ? { permissions: rules } : {}) };
}

const mapped = (value: unknown, each: (entry: unknown) => Obj | null): Obj => Object.fromEntries(Object.entries(isObj(value) ? value : {}).flatMap(([name, entry]) => { const out = each(entry); return out ? [[name, out]] : []; }));

/** Kestrel's own server speaks the MCP revisions before 2026-07-28: said outright, so OpenCode 2 does not probe for the newer one first. */
const withLegacyKestrel = (servers: Obj): Obj => (isObj(servers.kestrel) && servers.kestrel.type === 'remote' ? { ...servers, kestrel: { ...servers.kestrel, protocol: 'legacy' } } : servers);

/** The whole document. Keys Kestrel does not set pass through as they are. */
export function v2Config(config: Record<string, unknown>): Record<string, unknown> {
  const { autoupdate, permission, mcp, agent, ...rest } = config;
  const rules = v2Rules(permission);
  return {
    ...rest,
    ...(autoupdate === false ? { update: 'disable' } : {}),
    ...(permission === undefined ? {} : { permissions: rules }),
    ...(mcp === undefined ? {} : { mcp: { servers: withLegacyKestrel(mapped(mcp, v2Server)) } }),
    ...(agent === undefined ? {} : { agents: mapped(agent, v2Agent) }),
  };
}
