// What every window holds of the agent book (the store's `agents` slice) and what `agent_list` reads.
import type { AccountAgent, LearningMode } from '@kestrel/agent-contract/factories';
import type { AgentNotesRow } from '@kestrel/agent-contract/sessions';
import type { NotifyChannel } from '@kestrel/agent-contract/factories';
import type { RoleDef } from '@kestrel/agent-contract/core';
import type { Scorecard } from './agent-parts.ts';

/** What every window holds of the book (the store's `agents` slice) and what `agent_list` reads: the agents, newest first, and every role. */
export interface AgentsView {
  agents: AccountAgent[];
  roles: RoleDef[];
  /** The account's learning mode (Settings → Factories). */
  learning: LearningMode;
  /** "Try it before it is called done" (Settings → Factories): a Build part's work is tried by a verify part first. */
  tryFirst: boolean;
  /** The notify channels set up for the account (shared/notify-channels.ts): names only, never a secret. */
  channels: NotifyChannel[];
  /** "Enable factories" (Settings → Experimental; shared/factories-switch.ts): off unless switched on. */
  factories: boolean;
  /** Each agent's scorecard, by its id (shared/agent-parts.ts `scorecardOf`), from the parts held. */
  scorecards: Record<string, Scorecard>;
  /**
   * For each agent, by its id, the projects it serves and whether each has its notes file (shared/agent-notes.ts), as
   * this computer or another that has the project answered; `unknown` where no computer that answered has it.
   */
  notes: Record<string, AgentNotesRow[]>;
}
