// An agent's definition as its page edits it: what the fields hold while the user types, and the definition saved from
// them. The MCP servers are typed as one line of names; everything else is the definition's own value.
import { notesPathProblem } from '@kestrel/agent-contract/shared/agent-notes';
import type { AccountAgent, AgentDefinition, AgentDraft, AgentRun, AgentRunner } from '@kestrel/agent-contract/shared/account-agents';

export interface AgentForm {
  name: string;
  role: string;
  scope: string;
  runner: AgentRunner;
  fallbacks: AgentRunner[];
  servers: string;
  done: string;
  run: AgentRun | null;
  /** The factory it is in; none for a new one, which goes into the only factory of the user's. */
  factory?: string | null;
  /** Its notes path in each repository, as typed; empty for its role's default. */
  notes: string;
}

const NO_RUN: AgentRun = { command: '', ready: '', url: '' };

export const formOf = (def: AgentDefinition): AgentForm => ({ name: def.name, role: def.role, scope: def.scope, runner: def.runner, fallbacks: def.fallbacks, servers: def.servers.join(', '), done: def.done, run: def.run, factory: def.factory, notes: def.notes ?? '' });

/** The MCP servers a line names: split at commas, blanks and repeats left out. */
export const serversOf = (line: string): string[] => [...new Set(line.split(',').map((s) => s.trim()).filter(Boolean))];

/** The definition the form saves; `verify`: whether its role is of the verify kind, which is given how it is run. */
export const definitionOf = (form: AgentForm, verify: boolean): AgentDraft => ({
  name: form.name.trim(), role: form.role, scope: form.scope, runner: form.runner, fallbacks: form.fallbacks, servers: serversOf(form.servers), done: form.done,
  run: verify ? (form.run ?? NO_RUN) : form.run,
  ...(form.factory !== undefined ? { factory: form.factory } : {}),
  ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
});

/** Why the typed notes path cannot be saved; null when it can (empty is the role's default). */
export const notesProblem = (form: Pick<AgentForm, 'notes'>): string | null => (form.notes.trim() ? notesPathProblem(form.notes) : null);

/** Whether the form says something other than what is saved. */
export const formChanged = (form: AgentForm, agent: AccountAgent, verify: boolean): boolean => JSON.stringify(definitionOf(form, verify)) !== JSON.stringify(definitionOf(formOf(agent.def), verify));
