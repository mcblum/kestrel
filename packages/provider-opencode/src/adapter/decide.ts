// What Kestrel answers to one OpenCode permission ask (`permission.asked`, opencode 1.14.25): at
// once ("once" or "reject" with a message the agent reads), or by a card the user answers. Pure;
// the edit rule (an async check) has already run on an edit by the time this is asked (handle.ts).
// The levels are described in policy.ts.
import { isAbsolute, resolve } from 'node:path';
import { clip, type ElementLookup } from '@kestrel/agent-host/agents/describe-tool';
import { confinementDenial } from '@kestrel/agent-host/agents/confine';
import { sandboxBounds } from '@kestrel/agent-host/agents/sandbox-bounds';
import { commandInBounds, type Bounds } from '@kestrel/agent-contract/sandbox-allow/match';
import { offerOptions } from '@kestrel/agent-host/sandbox-allow/offer';
import type { SandboxOffer } from '@kestrel/agent-contract/shared/sandbox-allow';
import { ALWAYS_CHILDREN, ALWAYS_CHILDREN_LABEL } from '@kestrel/agent-host/shared/sandbox-inherit';
import type { InputAnswer, InputOption, InputRequest, StartOptions } from '@kestrel/agent-contract';
import { ACTING_KESTREL_TOOLS } from './config.ts';
import type { ToolCall } from './map.ts';
import type { OpencodePolicy } from './policy.ts';
import { outsideCommandPaths } from './outside-command.ts';
import { describeCall, editedPaths } from './tools.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const MAX_DETAIL = 4000;

/** A `permission.asked` request, as Kestrel reads it. */
export interface Ask {
  id: string;
  sessionID: string;
  permission: string;
  patterns: string[];
  metadata: Obj;
  callID: string | null;
}

export function readAsk(p: Obj): Ask | null {
  if (!str(p.id) || !str(p.permission)) return null;
  const tool = isObj(p.tool) ? p.tool : {};
  return {
    id: str(p.id),
    sessionID: str(p.sessionID),
    permission: str(p.permission),
    patterns: Array.isArray(p.patterns) ? p.patterns.filter((x): x is string => typeof x === 'string') : [],
    metadata: isObj(p.metadata) ? p.metadata : {},
    callID: str(tool.callID) || null,
  };
}

export type Reply = { reply: 'once' } | { reply: 'reject'; message: string };

/** `outside`: the card is about a command reaching outside the folder; once allowed, the other ask OpenCode may raise
 *  for the same call (`external_directory` and `bash` both) needs no second card. */
export type Decision = { kind: 'reply'; answer: Reply } | { kind: 'card'; request: Omit<InputRequest, 'id'>; reply(answer: InputAnswer): Reply; outside?: true };

export interface DecideContext {
  policy: OpencodePolicy;
  directory: string;
  /** Where OpenCode's relative ask patterns start: the project root it reports. */
  root: string;
  /** A session another session started: held to its folder by path. */
  confined: boolean;
  /**
   * Such a session whose commands may reach outside its folder without asking: the user's switch is on and its starter
   * would not be asked (shared/sandbox-inherit.ts; issue 74). Its edits stay held to its folder.
   */
  inherits?: boolean;
  /** Its card for a command reaching outside the folder may offer to turn that switch on (`offersInherit`). */
  offersChildren?: boolean;
  /** The user already allowed this call to reach outside the folder, on the card for its other ask. */
  approvedOutside?: boolean;
  /** Where a command may reach without a card (the session's folders, the temporary ones, the list's read-and-write
   *  folders); `sandboxBounds` of the session when not given. */
  bounds?: Bounds;
  readable: readonly string[];
  sandboxAllow?: StartOptions['sandboxAllow'];
  element?: ElementLookup;
}

const ALLOW: InputOption[] = [
  { id: 'allow', label: 'Allow', role: 'allow' },
  { id: 'deny', label: 'Deny', role: 'deny' },
];
const READ_TOOLS = new Set(['read', 'glob', 'grep', 'list', 'lsp']);
const EDIT_TOOLS = new Set(['edit', 'write', 'apply_patch']);
const WEB_TOOLS = new Set(['webfetch', 'websearch', 'codesearch']);

export const CHANGES_NOTHING = 'This session is in Plan or Read only, so it does not change files or run commands. Write what you would do instead.';
export const DECLINED = 'The user declined this.';
/** Without a message OpenCode ends the whole turn on a reject; with one the agent reads it and carries on. */
const declineFor = (answer: InputAnswer): Reply => ({ reply: 'reject', message: answer.text?.trim() ? `The user declined this: ${answer.text.trim()}` : DECLINED });
const once: Decision = { kind: 'reply', answer: { reply: 'once' } };
const reject = (message: string): Decision => ({ kind: 'reply', answer: { reply: 'reject', message } });

const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/** The files an edit ask is about, absolute: what OpenCode names, else the call's own input. */
export function askedPaths(ask: Ask, call: ToolCall | undefined, directory: string, root: string): string[] {
  const named = str(ask.metadata.filepath);
  if (named) return [resolve(directory, named)];
  const fromCall = call ? editedPaths(call.tool, call.input, directory) : [];
  if (fromCall.length) return fromCall;
  return ask.patterns.filter((p) => p !== '*').map((p) => (isAbsolute(p) ? p : resolve(root, p)));
}

/** The folders an `external_directory` ask names (its patterns are `folder/*`). */
const askedFolders = (ask: Ask): string[] => ask.patterns.map((p) => p.replace(/\/\*$/, '')).filter((p) => p && p !== '*');

function card(ask: Ask, call: ToolCall | undefined, ctx: DecideContext, fallback: { title: string; detail: string }, extra: Partial<InputRequest> = {}): Decision {
  const shown = call ? describeCall(call.tool, call.input, ctx.directory, ctx.element) : fallback;
  const diff = str(ask.metadata.diff);
  const detail = clip([shown.detail, diff && !shown.detail.includes(diff) ? diff : ''].filter(Boolean).join('\n\n') || fallback.detail, MAX_DETAIL);
  return {
    kind: 'card',
    request: { kind: 'approval', tool: call ? call.tool : ask.permission, title: shown.title || fallback.title, detail, options: ALLOW, ...extra },
    reply: (answer) => (answer.optionId === 'allow' || answer.optionId?.startsWith('always-') ? { reply: 'once' } : declineFor(answer)),
  };
}

function edit(ask: Ask, call: ToolCall | undefined, ctx: DecideContext): Decision {
  if (ctx.policy.readOnly || ctx.policy.plan) return reject(CHANGES_NOTHING);
  const paths = askedPaths(ask, call, ctx.directory, ctx.root);
  const outside = paths.length === 0 || paths.some((p) => !within(p, ctx.directory));
  const fallback = { title: paths.length === 1 ? `Edit ${paths[0]}` : 'Change files', detail: paths.join('\n') };
  if (ctx.confined && outside && !ctx.policy.acceptOutside) return card(ask, call, ctx, fallback);
  if (ctx.policy.acceptEdits === 'anywhere' || (ctx.policy.acceptEdits === 'folder' && !outside)) return once;
  return card(ask, call, ctx, fallback);
}

/** The command line an ask is about: the call's, else what OpenCode names in the ask. */
export const commandOf = (ask: Ask, call: ToolCall | undefined): string => str(call?.input.command) || ask.patterns.filter((p) => p !== '*').join('\n');

const boundsOf = (ctx: DecideContext): Bounds => ctx.bounds ?? sandboxBounds({ directory: ctx.directory, permission: 'auto', confineShell: true, sandboxAllow: ctx.sandboxAllow });

/** A command in Auto, in a session another session started, may run without a card only inside its folder. */
const heldToFolder = (ctx: DecideContext): boolean => ctx.confined && ctx.inherits !== true && !ctx.policy.acceptOutside && ctx.approvedOutside !== true;

function command(ask: Ask, call: ToolCall | undefined, ctx: DecideContext, offer: SandboxOffer | null): Decision {
  if (ctx.policy.readOnly) return reject(CHANGES_NOTHING);
  if (!ctx.policy.acceptCommands) return card(ask, call, ctx, { title: 'Run a command', detail: ask.patterns.join('\n') });
  if (!heldToFolder(ctx)) return once;
  // OpenCode's own check misses some (outside-command.ts): Kestrel reads the line itself.
  const line = commandOf(ask, call);
  const outside = outsideCommandPaths(line, boundsOf(ctx));
  if (outside.length === 0 || listed(line, ctx)) return once;
  return outsideCommandCard(ask, call, ctx, offer, outside);
}

/** A command reaching outside the folder that the always-allowed list covers. */
function listed(command: string, ctx: DecideContext): boolean {
  const entries = ctx.sandboxAllow?.entries() ?? [];
  if (!command || entries.length === 0) return false;
  return commandInBounds(command, entries, boundsOf(ctx)).allowed;
}

/** The card for a command reaching `folders` outside the session's folder, with what it may put on the lists. */
function outsideCommandCard(ask: Ask, call: ToolCall | undefined, ctx: DecideContext, offer: SandboxOffer | null, folders: readonly string[]): Decision {
  const fallback = { title: 'Reach outside the session folder', detail: `OpenCode asks to work in:\n${folders.map((f) => `- ${f}`).join('\n')}` };
  const always = offer ? offerOptions(offer) : [];
  const children: InputOption[] = ctx.offersChildren ? [{ id: ALWAYS_CHILDREN, label: ALWAYS_CHILDREN_LABEL, role: 'allow' }] : [];
  const extra = [...always, ...children];
  const shown = card(ask, call, ctx, fallback, extra.length ? { options: [ALLOW[0]!, ...extra, ALLOW[1]!], ...(always.length ? { sandboxOffer: offer! } : {}) } : {});
  return shown.kind === 'card' ? { ...shown, outside: true, request: { ...shown.request, title: `Run outside the session folder: ${shown.request.title}` } } : shown;
}

function outsideFolder(ask: Ask, call: ToolCall | undefined, ctx: DecideContext, offer: SandboxOffer | null): Decision {
  const tool = call?.tool ?? '';
  const folders = askedFolders(ask);
  if (READ_TOOLS.has(tool) || (!tool && str(ask.metadata.filepath))) {
    if (!ctx.policy.readOnly) return once;
    const denial = [...folders, str(ask.metadata.filepath)].filter(Boolean).map((f) => confinementDenial('Read', { file_path: f }, { directory: ctx.directory, readOnly: true, readable: ctx.readable })).find(Boolean);
    return denial ? reject(denial) : once;
  }
  if (ctx.policy.readOnly) return reject(CHANGES_NOTHING);
  // The edit ask that follows decides an edit, with the file's full path.
  if (EDIT_TOOLS.has(tool)) return once;
  const fallback = { title: 'Reach outside the session folder', detail: `OpenCode asks to work in:\n${folders.map((f) => `- ${f}`).join('\n')}` };
  if (ctx.policy.acceptOutside) return once;
  if (tool === 'bash') {
    // Auto in a session the user started does not ask (Matt, 2026-11-23); one another session started does, unless the
    // user let such sessions through while their starter would not be asked (issue 74).
    if (ctx.policy.acceptCommands && (!ctx.confined || ctx.inherits === true)) return once;
    if (ctx.approvedOutside === true) return once;
    if (listed(str(call?.input.command), ctx)) return once;
    return outsideCommandCard(ask, call, ctx, offer, folders);
  }
  if (ctx.policy.acceptOther && !ctx.confined) return once;
  return card(ask, call, ctx, fallback);
}

function other(ask: Ask, call: ToolCall | undefined, ctx: DecideContext): Decision {
  const web = WEB_TOOLS.has(ask.permission);
  const acting = ACTING_KESTREL_TOOLS.includes(ask.permission);
  if (ctx.policy.readOnly) return web ? once : reject(CHANGES_NOTHING);
  if (ctx.policy.acceptOther || (web && ctx.policy.acceptOutside)) return once;
  const fallback = acting ? { title: ask.permission, detail: '' } : { title: `Use ${ask.permission}`, detail: ask.patterns.filter((p) => p !== '*').join('\n') || `OpenCode asks to use ${ask.permission}.` };
  return card(ask, call, ctx, fallback);
}

/**
 * The answer to one ask. `offer`: what the card for a command reaching outside the folder may
 * offer to put on the always-allowed list (asked by the caller, which can await it).
 */
export function decide(ask: Ask, call: ToolCall | undefined, ctx: DecideContext, offer: SandboxOffer | null = null): Decision {
  switch (ask.permission) {
    case 'edit':
      return edit(ask, call, ctx);
    case 'bash':
      return command(ask, call, ctx, offer);
    case 'external_directory':
      return outsideFolder(ask, call, ctx, offer);
    case 'doom_loop':
      return ctx.policy.acceptOutside ? once : card(ask, call, ctx, { title: 'OpenCode repeated the same call', detail: 'It made the same tool call three times in a row. Allow it to go on?' });
    default:
      return other(ask, call, ctx);
  }
}
