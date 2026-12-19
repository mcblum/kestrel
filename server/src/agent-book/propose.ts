// `agent_propose` (docs/designs/factories.md sections 3 and 8): an agent proposes a new agent of the account's book, or
// a new version of one's instructions, optionally with the lessons it folded in, which go in the same write. It never
// writes: it raises an `agent-proposal` card that never blocks and shows the exact text and, for a new version, what
// changed from the one in use (a unified diff git makes; the page draws it with react-diff-view). The answers are
// "Save as version N" and "Not now": there is no "always", in either learning mode. The same for Claude, Codex and
// OpenCode: the tool has one definition (agents/claude/tools.ts) and this is its one implementation.
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Refused } from '@kestrel/agent-contract/refused';
import { AGENT_NAME_MAX, AGENT_PROPOSAL_KIND, instructionsProblem, localAgentProject, type AccountAgent, type AgentRunner } from '@kestrel/agent-contract/shared/account-agents';
import { notesPathOf, notesPathProblem } from '@kestrel/agent-contract/shared/agent-notes';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { roleNamed, type RoleDef } from '@kestrel/agent-contract/shared/roles';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { AgentScope } from './scope.ts';
import type { AgentsView } from './service.ts';

export { AGENT_PROPOSAL_KIND };

/** The diff shown on the card, at most this long; past it the card says the change is too long to show. */
export const PROPOSAL_DIFF_MAX = 60_000;

export interface AgentProposeArgs {
  /** An existing agent, by id or name: a new version of its instructions. Left out: a new agent. */
  agent?: string;
  instructions: string;
  /** For a new agent: its name, role and project ("all" for its whole factory, or a project by name), and its factory by id or name. */
  name?: string;
  role?: string;
  project?: string;
  factory?: string;
  notes?: string;
  /** For a new version: the keys of the lessons folded into these instructions, removed when it is saved. */
  folded_lessons?: string[];
  /** In a sentence, what changed and why (shown on the card). */
  why?: string;
}

/** A proposal checked and ready for its card: what is saved on "Save as version N". */
export interface AgentProposal {
  /** The agent it changes, or null for a new one. */
  agentId: string | null;
  name: string;
  role: string;
  roleName: string;
  scope: string;
  scopeName: string;
  runner: AgentRunner | null;
  /** For a new agent: the factory it goes in, by id; absent for the only factory of the user's. */
  factory?: string | null;
  notes?: string;
  notesPath?: string;
  notesExists?: boolean | null;
  text: string;
  folded: string[];
  /** The version in use when it was proposed (null for a new agent), and the one it will be saved as. */
  base: number | null;
  version: number;
  why: string;
}

const WHY_MAX = 500;

/** The agent an argument names (its id, or its name ignoring case), or null. */
export const agentNamed = (agents: readonly AccountAgent[], wanted: string): AccountAgent | null =>
  agents.find((a) => a.id === wanted.trim()) ?? agents.find((a) => a.def.name.toLowerCase() === wanted.trim().toLowerCase()) ?? null;

/** Where a new agent works: every project, or one project's repository, or why it cannot be. */
function scopeOf(project: string | undefined, scopes: readonly AgentScope[], projectOwned = false): { scope: string; scopeName: string } {
  const wanted = (project ?? '').trim();
  if (!wanted) throw new Refused('Say which project the agent is for in `project`: a project of its factory by name, or "all" for the whole factory.');
  if (!projectOwned && wanted.toLowerCase() === 'all') return { scope: 'all', scopeName: 'its whole factory' };
  const found = scopes.find((s) => s.projectId === wanted) ?? scopes.find((s) => s.name.toLowerCase() === wanted.toLowerCase());
  if (!found) throw new Refused(`There is no project "${wanted}". Name one of ${scopes.map((s) => `"${s.name}"`).join(', ') || 'the registered projects'}, or "all".`);
  const key = found.keys[0] ?? (projectOwned ? localAgentProject(found.projectId) : undefined);
  if (!key) throw new Refused(`${found.name} has no repository with a remote, and an agent is matched to a project by its repository. Make the agent for its whole factory ("all"), or add a remote to ${found.name} first.`);
  return { scope: key, scopeName: found.name };
}

/**
 * The proposal, checked: refused with the reason for text over its bound, a likely secret, an unknown role or project,
 * an agent that is not the account's, a name already taken, or a lesson that is not that agent's.
 */
export function checkProposal(args: AgentProposeArgs, view: Pick<AgentsView, 'agents' | 'roles'>, scopes: readonly AgentScope[], runnerFor: (role: RoleDef) => AgentRunner, projectOwned = false): AgentProposal {
  const text = typeof args.instructions === 'string' ? args.instructions.trim() : args.instructions;
  const problem = instructionsProblem(text);
  if (problem) throw new Refused(problem);
  if (!text) throw new Refused('Give the instructions in full: they replace the ones in use.');
  if (holdsKey(text as string)) throw new Refused('Those instructions look like they hold a secret (a key or a token). An agent\'s instructions never hold one: name where it is kept instead.');
  const why = (args.why ?? '').trim();
  if (why.length > WHY_MAX) throw new Refused(`Say why in at most ${WHY_MAX} characters.`);
  if (holdsKey(why)) throw new Refused('What you said changed looks like it holds a secret (a key or a token). Say it without the value.');
  if (args.agent !== undefined && args.agent.trim()) {
    const agent = agentNamed(view.agents, args.agent);
    if (!agent) throw new Refused(`"${args.agent}" is not one of the account's agents, so there is nothing to give a new version. agent_list names them; leave \`agent\` out to propose a new agent.`);
    if (agent.text.text === text) throw new Refused(`Those are ${agent.def.name}'s instructions as they are now (version ${agent.text.version}). Propose them once something has changed.`);
    const folded = [...new Set(args.folded_lessons ?? [])];
    const unknown = folded.filter((key) => !agent.lessons.some((l) => l.key === key));
    if (unknown.length > 0) throw new Refused(`${unknown.map((k) => `"${k}"`).join(', ')} ${unknown.length === 1 ? 'is not a lesson' : 'are not lessons'} of ${agent.def.name}. agent_read lists its lessons with their keys.`);
    const role = view.roles.find((r) => r.id === agent.def.role);
    return { agentId: agent.id, name: agent.def.name, role: agent.def.role, roleName: role?.name ?? agent.def.role, scope: agent.def.scope, scopeName: '', runner: null, text: text as string, folded, base: agent.text.version, version: agent.text.version + 1, why };
  }
  if ((args.folded_lessons ?? []).length > 0) throw new Refused('A new agent has no lessons to fold in. Leave `folded_lessons` out.');
  const name = (args.name ?? '').trim();
  if (!name) throw new Refused('Give the new agent a name in `name`.');
  if (name.length > AGENT_NAME_MAX) throw new Refused(`An agent's name can be at most ${AGENT_NAME_MAX} characters.`);
  if (holdsKey(name)) throw new Refused('That name looks like it holds a secret. Give the agent another name.');
  const twin = view.agents.find((a) => a.def.name.toLowerCase() === name.toLowerCase());
  if (twin) throw new Refused(`There is already an agent called "${twin.def.name}". Propose a new version of it with \`agent\`, or give this one another name.`);
  const role = roleNamed(args.role, view.roles);
  if (!role) throw new Refused(`${args.role ? `There is no role "${args.role}"` : 'Say which role the agent fills in `role`'}: one of ${view.roles.map((r) => r.name).join(', ')}.`);
  const notes = args.notes?.trim();
  const notesProblem = notes ? notesPathProblem(notes) : null;
  if (notesProblem) throw new Refused(notesProblem);
  return { ...(projectOwned ? { factory: null } : {}), ...(notes ? { notes } : {}), agentId: null, name, role: role.id, roleName: role.name, ...scopeOf(args.project, scopes, projectOwned), runner: runnerFor(role), text: text as string, folded: [], base: null, version: 1, why };
}

/** What changed between two versions of the instructions, as a unified diff git makes; '' when git cannot say. */
export async function instructionsDiff(before: string, after: string, from: number, to: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kestrel-proposal-'));
  try {
    const a = `version-${from}.md`;
    const b = `version-${to}.md`;
    await Promise.all([writeFile(join(dir, a), before.endsWith('\n') ? before : `${before}\n`), writeFile(join(dir, b), after.endsWith('\n') ? after : `${after}\n`)]);
    // Relative names in the folder, so the diff names the versions and never a path on this computer.
    const out = await new Promise<string>((resolve) => execFile('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', '--', a, b], { cwd: dir, maxBuffer: 4 * PROPOSAL_DIFF_MAX }, (error, stdout) => resolve(error && (error as { code?: unknown }).code !== 1 ? '' : stdout)));
    return out.length > PROPOSAL_DIFF_MAX ? '' : out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What the card does its work with: the agents' book (agent-book/service.ts). */
export interface ProposalKindDeps {
  view(): Promise<AgentsView>;
  /** A new version, with the folded lessons removed in the same write. */
  adopt(agentId: string, text: string, folded: readonly string[]): Promise<AccountAgent>;
  create(raw: Record<string, unknown>): Promise<{ id: string }>;
}

const BUTTON_SAVE = 'save';
const BUTTON_NOT_NOW = 'deny';

/** The card's title, as the user reads it. */
const titleOf = (p: AgentProposal): string => (p.agentId ? `New instructions for ${p.name}` : `A new agent: ${p.name}`);

/** The card's reason line: what it is, and why, in the agent's words. */
function reasonOf(p: AgentProposal): string {
  const what = p.agentId
    ? `Version ${p.version} of ${p.name}'s instructions${p.folded.length ? `, with ${p.folded.length} ${p.folded.length === 1 ? 'lesson' : 'lessons'} folded in (removed from its list when saved)` : ''}.`
    : `${p.roleName} role, for ${p.scopeName}.`;
  return [what, p.why].filter(Boolean).join(' ');
}

export function proposalKind(deps: ProposalKindDeps): SuggestionKind {
  return {
    kind: AGENT_PROPOSAL_KIND,
    kestrelOnly: true,
    dismiss: BUTTON_NOT_NOW,
    async propose(_ctx, payload): Promise<Proposal> {
      const p = payload.proposal as AgentProposal;
      return {
        type: 'show',
        draft: {
          title: titleOf(p),
          reason: reasonOf(p),
          detail: p.text,
          payload: { proposal: p, ...(typeof payload.diff === 'string' && payload.diff ? { diff: payload.diff } : {}) },
          buttons: [{ id: BUTTON_NOT_NOW, label: 'Not now' }, { id: BUTTON_SAVE, label: `Save as version ${p.version}`, primary: true }],
        },
      };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const p = suggestion.payload.proposal as AgentProposal;
      if (button === BUTTON_NOT_NOW) return { state: 'dismissed', line: p.agentId ? `Did not save new instructions for ${p.name}` : `Did not make the agent ${p.name}` };
      if (button !== BUTTON_SAVE) throw new Error(`An agent proposal has no button "${button}".`);
      if (p.agentId) {
        const agent = (await deps.view()).agents.find((a) => a.id === p.agentId);
        if (!agent) throw new Refused(`${p.name} is no longer in the account's book.`);
        const saved = await deps.adopt(p.agentId, p.text, p.folded.filter((key) => agent.lessons.some((l) => l.key === key)));
        const folded = p.folded.length ? `, and removed the ${p.folded.length} ${p.folded.length === 1 ? 'lesson' : 'lessons'} folded into it` : '';
        return { state: 'answered', line: `Saved ${p.name}'s instructions as version ${saved.text.version}${folded}` };
      }
      const { id } = await deps.create({ def: { name: p.name, role: p.role, ...(p.factory !== undefined ? { factory: p.factory } : {}), ...(p.notes ? { notes: p.notes } : {}), scope: p.scope, runner: p.runner, fallbacks: [], servers: [], done: '', run: null }, text: p.text });
      return { state: 'answered', line: `Made the agent ${p.name} (version 1)`, payload: { agentId: id } };
    },
  };
}

export interface AgentProposeDeps {
  view(): Promise<AgentsView>;
  scopes(): Promise<AgentScope[]>;
  projectId?(): Promise<string | undefined>;
  factoryAllowed?(): void;
  notesExist?(path: string): Promise<boolean | null>;
  /** Who runs a new agent of this role: the role's preset in Who does what, else the caller's own agent. */
  runnerFor(role: RoleDef): Promise<AgentRunner>;
  /** The factory a new agent names, by id or name: its id, or refused naming the factories there are. */
  factoryNamed?(given: string): Promise<string>;
  suggest(sessionId: string, args: Record<string, unknown>): Promise<ToolResult>;
}

/** The `agent_propose` tool for one session. Never throws: a refusal is a tool error with its reason. */
export function agentProposeTool(sessionId: string, deps: AgentProposeDeps): (args: AgentProposeArgs) => Promise<ToolResult> {
  return async (args) => {
    try {
      const view = await deps.view();
      const wantsNew = !(args.agent ?? '').trim();
      const role = wantsNew ? roleNamed(args.role, view.roles) : null;
      const runner = role ? await deps.runnerFor(role) : null;
      const projectId = wantsNew && !args.factory?.trim() ? await deps.projectId?.() : undefined;
      if (wantsNew && projectId === undefined) deps.factoryAllowed?.();
      const checked = checkProposal({ ...args, project: projectId ?? args.project }, view, wantsNew ? await deps.scopes() : [], () => runner!, projectId !== undefined);
      const factory = wantsNew && args.factory?.trim() && deps.factoryNamed ? await deps.factoryNamed(args.factory) : undefined;
      const notesPath = wantsNew ? notesPathOf(checked, checked.roleName) : undefined;
      const notesExists = notesPath && projectId ? await deps.notesExist?.(notesPath) : undefined;
      const proposal = { ...checked, ...(factory ? { factory } : {}), ...(notesPath ? { notesPath, notesExists } : {}) };
      const current = proposal.agentId ? view.agents.find((a) => a.id === proposal.agentId)! : null;
      const diff = current ? await instructionsDiff(current.text.text, proposal.text, current.text.version, proposal.version) : '';
      const shown = await deps.suggest(sessionId, { kind: AGENT_PROPOSAL_KIND, proposal, ...(diff ? { diff } : {}) });
      if (shown.isError) return shown;
      return { text: shown.text === SHOWN_TEXT ? `Proposed ${proposal.agentId ? `version ${proposal.version} of ${proposal.name}'s instructions` : `the agent ${proposal.name}`}: the user saves it or not on a card. ${SHOWN_TEXT}` : shown.text };
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
  };
}
