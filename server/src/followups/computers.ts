// The computers a followup's workers may run on (Run list): this one, and each other computer of the account that takes
// starts, has an agent ready, and has the followup's project or can clone it. Asked live, each for a short time only.
import type { Agent } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import type { Machine } from '@kestrel/agent-contract/computers';
import { asStartChoices, cannotStartOn, cloneOn, projectOn } from '@kestrel/agent-contract/delegation';
import type { FollowupRow } from '@kestrel/factories';
import type { HeldFunnel } from '@kestrel/held';
import type { Workspace } from '../workspace.ts';

/** How long one computer is given to say what it offers. */
const CHOICES_MS = 2500;

/** `id` null: the computer that runs the orchestrator. */
export interface RunComputer {
  id: string | null;
  name: string;
  agent?: Agent;
}

export interface RunComputersDeps {
  workspace: Pick<Workspace, 'view'>;
  held: Pick<HeldFunnel, 'perform'>;
  /** The account's other computers; none with no account. */
  others: () => readonly Machine[];
  keptOff: () => readonly string[];
}

export async function runComputers(deps: RunComputersDeps, row: Pick<FollowupRow, 'projectId'>, here: string): Promise<RunComputer[]> {
  const local: RunComputer = { id: null, name: here };
  if (!row.projectId) return [local];
  const project = (await deps.workspace.view()).projects.find((entry) => entry.id === row.projectId);
  if (!project) return [];
  const offered = async (machine: Machine): Promise<RunComputer | null> => {
    const result = await deps.held.perform('session.startChoices', {}, { at: machine.id, timeoutMs: CHOICES_MS }).catch((error: unknown) => {
      // It refused or did not answer: it is not offered.
      if (error instanceof Refused) return null;
      throw error;
    });
    const choices = asStartChoices(result);
    if (!choices || (!choices.agents.length && !choices.providers.length) || cannotStartOn(machine.name, { state: 'ready', choices })) return null;
    if (projectOn(project, machine.id) === undefined && !cloneOn(project, choices)) return null;
    return { ...machine, agent: choices.providers[0]?.agent ?? choices.agents[0] ?? choices.start.agent };
  };
  const others = deps.keptOff().includes(project.id) ? [] : await Promise.all(deps.others().map(offered));
  return [...(project.away ? [] : [local]), ...others.flatMap((machine) => machine ?? [])];
}
