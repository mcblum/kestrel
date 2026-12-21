// What a computer's New session box offers another device (`session.startChoices`, and what "/" offers there,
// `agent.slashCommands`; one account, one view): asked of the computer picked (`by: AT`), carried by the funnel
// (@kestrel/held), answered by its Connect dispatcher's offers and its agents' own commands.
import { Refused } from '@kestrel/agent-contract/refused';
import type { HeldFunnel } from '@kestrel/held';
import type { Agent } from '@kestrel/agent-contract/model';
import type { SlashCommand } from '@kestrel/agent-contract/shared/slash-commands';
import { LocalWorkRequired, stashLocalWork } from '../start-base/local-work.ts';
import { chosenFolder } from '../runtime/projects.ts';
import type { Workspace } from '../workspace.ts';
import type { StartReceiver } from './receive.ts';

export interface RemoteStartOpsDeps {
  here(): string;
  /** What this computer offers (the dispatcher's, kept-off projects left out); null before Kestrel Connect is up. */
  startChoices(): (() => Promise<unknown>) | null;
  /** What "/" offers in this computer's own New session box (SessionRuntime.draftSlashCommands). */
  slashCommands(agent: Agent, projectId: string | null, folderId: string | null): Promise<SlashCommand[]>;
  /** Projects kept off Kestrel Connect here: nothing of theirs is read from another device. */
  keptOff(): readonly string[];
}

export function registerRemoteStartOps(held: HeldFunnel, deps: RemoteStartOpsDeps): void {
  held.handle('session.startChoices', () => {
    const choices = deps.startChoices();
    if (!choices) throw new Refused(`${deps.here()} cannot say what it offers yet: Kestrel Connect is still starting there. Try again in a moment.`);
    return choices();
  });
  held.handle('agent.slashCommands', async ({ agent, projectId, folderId }) => {
    if (projectId && deps.keptOff().includes(projectId)) throw new Refused('That project is kept off Kestrel Connect on this computer, so its commands are not offered to another device.');
    return { commands: await deps.slashCommands(agent, projectId ?? null, folderId ?? null) };
  });
}

// A start another device asks of this computer (`session.start`, asked of it by name) from a phone, another desktop's
// New session box or a session that delegates or spawns there, reaches only `StartReceiver` (receive.ts), with the
// device that asked.

/** `receiver`: what takes a start here, once Kestrel Connect runs (null before). */
export function registerStartOps(held: HeldFunnel, receiver: () => StartReceiver | null, workspace: Pick<Workspace, 'state'>): void {
  held.handle('project.stash', async ({ projectId, folderId, revision }, from) => {
    if (from) {
      const r = receiver();
      if (!r) throw new Refused('Kestrel Connect is not running on this computer.');
      await r.checkStash(projectId);
    }
    const project = (await workspace.state()).projects.find(p => p.id === projectId && !p.away);
    const folder = project && chosenFolder(project, folderId);
    if (!folder?.isGit) throw new Refused('Choose a Git checkout.');
    return stashLocalWork(folder.path, revision);
  });
  held.handle('session.start', (args, from) => {
    const r = receiver();
    if (!r) throw new Refused('Kestrel Connect is not running on this computer, so it takes no starts from another device.');
    if (!from) throw new Refused('A start on this computer is made with the New session box; this one names another computer.');
    return r.receive(from, args).catch((error: unknown) => {
      if (error instanceof LocalWorkRequired) return { localWork: error.question };
      throw error;
    });
  });
}
